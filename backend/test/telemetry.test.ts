import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import worker from '../src/index.ts';
import type { ClientInstallationRecord, Env } from '../src/types.ts';

function createTelemetryDb() {
  const rows = new Map<string, ClientInstallationRecord>();
  let nextId = 1;

  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes('SELECT COUNT(*) AS total FROM client_installations')) {
                return { total: rows.size } as T;
              }
              if (sql.includes('AS totalDevices')) {
                const last24hIso = String(args[0] ?? '');
                const all = Array.from(rows.values());
                return {
                  totalDevices: all.length,
                  activeLicenses: all.filter(
                    (r) => (r.status ?? '').toUpperCase() === 'ACTIVE',
                  ).length,
                  trials: all.filter(
                    (r) => (r.plan ?? '').toUpperCase() === 'TRIAL_14D',
                  ).length,
                  expiredOrUnactivated: all.filter((r) =>
                    ['EXPIRED', 'UNACTIVATED'].includes(
                      (r.status ?? 'UNACTIVATED').toUpperCase(),
                    ),
                  ).length,
                  activeLast24h: all.filter((r) => r.last_seen_at >= last24hIso)
                    .length,
                } as T;
              }
              return null;
            },
            async all<T>() {
              if (sql.includes('FROM client_installations')) {
                let items = Array.from(rows.values());
                let idx = 0;
                if (sql.includes('app_id = ?')) {
                  const appId = String(args[idx++]);
                  items = items.filter((r) => r.app_id === appId);
                }
                if (sql.includes("UPPER(COALESCE(status, 'UNACTIVATED')) = ?")) {
                  const status = String(args[idx++]);
                  items = items.filter(
                    (r) => (r.status ?? 'UNACTIVATED').toUpperCase() === status,
                  );
                }
                if (sql.includes('COALESCE(shop_name')) {
                  const q = String(args[idx++]).replace(/%/g, '').toLowerCase();
                  idx += 2;
                  items = items.filter(
                    (r) =>
                      (r.shop_name ?? '').toLowerCase().includes(q) ||
                      r.device_id.toLowerCase().includes(q) ||
                      (r.license_id ?? '').toLowerCase().includes(q),
                  );
                }
                items.sort((a, b) =>
                  b.last_seen_at.localeCompare(a.last_seen_at),
                );
                return { results: items as T[] };
              }
              return { results: [] as T[] };
            },
            async run() {
              if (sql.startsWith('INSERT INTO client_installations')) {
                const [
                  appId,
                  deviceId,
                  shopName,
                  appVersion,
                  licenseId,
                  plan,
                  status,
                  activatedAt,
                  expiryDate,
                  lastEvent,
                  os,
                  lastSeenAt,
                  createdAt,
                ] = args as [
                  string,
                  string,
                  string | null,
                  string | null,
                  string | null,
                  string | null,
                  string | null,
                  string | null,
                  string | null,
                  string | null,
                  string | null,
                  string,
                  string,
                ];
                const key = `${appId}::${deviceId}`;
                const existing = rows.get(key);
                if (existing) {
                  rows.set(key, {
                    ...existing,
                    shop_name: shopName ?? existing.shop_name,
                    app_version: appVersion ?? existing.app_version,
                    license_id: licenseId ?? existing.license_id,
                    plan: plan ?? existing.plan,
                    status: status ?? existing.status,
                    activated_at: activatedAt ?? existing.activated_at,
                    expiry_date: expiryDate ?? existing.expiry_date,
                    last_event: lastEvent ?? existing.last_event,
                    os: os ?? existing.os,
                    last_seen_at: lastSeenAt,
                  });
                } else {
                  rows.set(key, {
                    id: nextId++,
                    app_id: appId,
                    device_id: deviceId,
                    shop_name: shopName,
                    app_version: appVersion,
                    license_id: licenseId,
                    plan,
                    status,
                    activated_at: activatedAt,
                    expiry_date: expiryDate,
                    last_event: lastEvent,
                    os,
                    last_seen_at: lastSeenAt,
                    created_at: createdAt,
                  });
                }
                return { success: true };
              }
              return { success: true };
            },
          };
        },
      };
    },
  };

  return db as unknown as D1Database;
}

function createEnv(): Env {
  const { privateKey } = generateKeyPairSync('ed25519');
  const pkcs8B64 = Buffer.from(
    privateKey.export({ format: 'der', type: 'pkcs8' }),
  ).toString('base64');

  return {
    DB: createTelemetryDb(),
    ED25519_PRIVATE_KEY: pkcs8B64,
    ADMIN_TOKEN: 'telemetry-test-admin-token',
    GITHUB_PAT: 'ghp_test',
    ALLOWED_ORIGIN: 'https://clm.devopsvaultx.com',
  };
}

test('POST /api/telemetry/heartbeat validates input and upserts without auth, then GET /api/admin/installations lists & filters', async () => {
  const env = createEnv();

  // 1. Invalid payload -> 400
  const badRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: '', deviceId: 'bad id with spaces' }),
    }),
    env,
  );
  assert.equal(badRes.status, 400);

  // 2. Public heartbeat -> 200 { ok: true }
  const hb1 = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'com.devopsvaultx.retail',
        appVersion: '1.0.0',
        deviceId: 'DVXCLM-A1B-2C3D',
        shopName: 'Om Sai Mens Wear',
        licenseId: 'LIC-2026-0001',
        plan: 'ANNUAL_1Y',
        status: 'ACTIVE',
        activatedAt: '2027-01-01T04:00:00Z',
        expiryDate: '2028-01-01T04:00:00Z',
        event: 'LICENSE_ACTIVATED',
        os: 'Windows 11 10.0',
      }),
    }),
    env,
  );
  assert.equal(hb1.status, 200);
  assert.deepEqual(await hb1.json(), { ok: true });

  // 3. Upsert same (appId, deviceId) with updated version & event
  const hb2 = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'com.devopsvaultx.retail',
        appVersion: '1.0.1',
        deviceId: 'dvxclm-a1b-2c3d',
        event: 'APP_LAUNCHED',
      }),
    }),
    env,
  );
  assert.equal(hb2.status, 200);

  // 4. Add second trial device
  await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'com.devopsvaultx.retail',
        appVersion: '1.0.1',
        deviceId: 'DVXCLM-ZZZ-9999',
        shopName: 'Swamiksha Store',
        plan: 'TRIAL_14D',
        status: 'EXPIRED',
        event: 'HEARTBEAT',
        os: 'Windows 10',
      }),
    }),
    env,
  );

  // 5. Admin endpoint requires auth
  const unauthRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/admin/installations'),
    env,
  );
  assert.equal(unauthRes.status, 401);

  // 6. Admin list returns both devices and summary KPIs
  const listRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/admin/installations', {
      headers: { Authorization: `Bearer ${env.ADMIN_TOKEN}` },
    }),
    env,
  );
  assert.equal(listRes.status, 200);
  const body = (await listRes.json()) as {
    items: ClientInstallationRecord[];
    total: number;
    summary: {
      totalDevices: number;
      activeLicenses: number;
      trials: number;
      expiredOrUnactivated: number;
      activeLast24h: number;
    };
  };

  assert.equal(body.total, 2);
  assert.equal(body.summary.totalDevices, 2);
  assert.equal(body.summary.activeLicenses, 1);
  assert.equal(body.summary.trials, 1);
  assert.equal(body.summary.expiredOrUnactivated, 1);
  assert.equal(body.summary.activeLast24h, 2);

  // Verify upsert preserved shop_name and updated app_version/last_event
  const omSai = body.items.find((i) => i.device_id === 'DVXCLM-A1B-2C3D');
  assert.equal(omSai?.shop_name, 'Om Sai Mens Wear');
  assert.equal(omSai?.app_version, '1.0.1');
  assert.equal(omSai?.last_event, 'APP_LAUNCHED');

  // 7. Filter by status=ACTIVE & q=Om Sai
  const filteredRes = await worker.fetch(
    new Request(
      'https://clm-api.devopsvaultx.com/api/admin/installations?appId=com.devopsvaultx.retail&status=ACTIVE&q=Om%20Sai',
      {
        headers: { Authorization: `Bearer ${env.ADMIN_TOKEN}` },
      },
    ),
    env,
  );
  assert.equal(filteredRes.status, 200);
  const filtered = (await filteredRes.json()) as {
    items: ClientInstallationRecord[];
  };
  assert.equal(filtered.items.length, 1);
  assert.equal(filtered.items[0]?.device_id, 'DVXCLM-A1B-2C3D');
});
