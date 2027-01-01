import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import worker from '../src/index.ts';
import type { ClientInstallationRecord, Env } from '../src/types.ts';

function createTelemetryDb(
  licensesMap: Record<
    string,
    { status: string; revoke_reason: string | null; exp?: string; plan?: string }
  > = {},
) {
  const rows = new Map<string, ClientInstallationRecord>();
  let nextId = 1;

  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes('FROM licenses WHERE lid = ?')) {
                const lid = String(args[0] ?? '');
                return (licensesMap[lid] as T | undefined) ?? null;
              }
              if (sql.includes('SELECT id FROM client_installations')) {
                const deviceId = String(args[0] ?? '');
                const appId = String(args[1] ?? '');
                const match = Array.from(rows.values()).find(
                  (r) =>
                    r.device_id === deviceId &&
                    r.app_id !== appId &&
                    (r.status ?? '').toUpperCase() === 'ACTIVE',
                );
                return (match ? { id: match.id } : null) as T | null;
              }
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
              if (sql.startsWith('UPDATE client_installations SET last_seen_at')) {
                const [lastSeenAt, id] = args as [string, number];
                for (const [k, v] of rows.entries()) {
                  if (v.id === id) {
                    rows.set(k, { ...v, last_seen_at: lastSeenAt });
                  }
                }
                return { success: true };
              }
              if (sql.startsWith('DELETE FROM client_installations WHERE license_id = ?')) {
                const [licenseId] = args as [string];
                for (const [k, v] of rows.entries()) {
                  if (v.license_id === licenseId) {
                    rows.delete(k);
                  }
                }
                return { success: true };
              }
              if (sql.startsWith('DELETE FROM client_installations')) {
                const [deviceId, appId] = args as [string, string];
                for (const [k, v] of rows.entries()) {
                  if (v.device_id === deviceId && v.app_id !== appId) {
                    rows.delete(k);
                  }
                }
                return { success: true };
              }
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

function createEnv(
  licensesMap: Record<
    string,
    { status: string; revoke_reason: string | null; exp?: string; plan?: string }
  > = {},
): Env {
  const { privateKey } = generateKeyPairSync('ed25519');
  const pkcs8B64 = Buffer.from(
    privateKey.export({ format: 'der', type: 'pkcs8' }),
  ).toString('base64');

  return {
    DB: createTelemetryDb(licensesMap),
    ED25519_PRIVATE_KEY: pkcs8B64,
    ADMIN_TOKEN: 'telemetry-test-admin-token',
    GITHUB_PAT: 'ghp_test',
    ALLOWED_ORIGIN: 'https://clm.devopsvaultx.com',
  };
}

test('POST /api/telemetry/heartbeat validates input and upserts without auth, then GET /api/admin/installations lists & filters', async () => {
  const env = createEnv({
    'DVX-ONE-CODE-LIC-2026-0001-A1B2': {
      status: 'ACTIVE',
      revoke_reason: null,
      exp: '2028-01-01T04:00:00Z',
      plan: 'ANNUAL_1Y',
    },
  });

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
        licenseId: 'DVX-ONE-CODE-LIC-2026-0001-A1B2',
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
  assert.equal(((await hb1.json()) as { ok: boolean }).ok, true);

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

test('Telemetry deduplicates UNACTIVATED default-appId rows when device activates with custom appId', async () => {
  const env = createEnv({
    'DVX-ONE-CODE-LIC-2027-0001-C3D4': {
      status: 'ACTIVE',
      revoke_reason: null,
      exp: '2027-01-15T00:00:00Z',
      plan: 'TRIAL_14D',
    },
  });

  // 1. Pre-activation heartbeat with default appId
  const preRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'retail-pos',
        appVersion: '1.0.7',
        deviceId: 'DVXCLM-C79-E234',
        status: 'UNACTIVATED',
        event: 'APP_HEARTBEAT',
        os: 'Windows 10',
      }),
    }),
    env,
  );
  assert.equal(preRes.status, 200);

  // 2. Post-activation heartbeat with licensed shop appId
  const actRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'swami-pp',
        appVersion: '1.0.7',
        deviceId: 'DVXCLM-C79-E234',
        shopName: 'Swami',
        licenseId: 'DVX-ONE-CODE-LIC-2027-0001-C3D4',
        plan: 'TRIAL_14D',
        status: 'ACTIVE',
        activatedAt: '2027-01-01T00:00:00Z',
        expiryDate: '2027-01-15T00:00:00Z',
        event: 'LICENSE_ACTIVATED',
        os: 'Windows 10',
      }),
    }),
    env,
  );
  assert.equal(actRes.status, 200);

  // 3. Stale UNACTIVATED heartbeat for same device should not recreate duplicate
  const staleRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'retail-pos',
        appVersion: '1.0.7',
        deviceId: 'DVXCLM-C79-E234',
        status: 'UNACTIVATED',
        event: 'APP_HEARTBEAT',
      }),
    }),
    env,
  );
  assert.equal(staleRes.status, 200);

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
  };
  assert.equal(body.total, 1);
  assert.equal(body.items[0]?.app_id, 'swami-pp');
  assert.equal(body.items[0]?.status, 'ACTIVE');
});

test('POST /api/telemetry/heartbeat reports REVOKED status and prevents client from overwriting REVOKED', async () => {
  const env = createEnv({
    'DVX-ONE-CODE-LIC-2027-0001-C3D4': { status: 'REVOKED', revoke_reason: 'Payment overdue' },
  });

  const hbRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'swami-pp',
        appVersion: '1.0.7',
        deviceId: 'DVXCLM-C79-E234',
        shopName: 'Swami',
        licenseId: 'DVX-ONE-CODE-LIC-2027-0001-C3D4',
        plan: 'TRIAL_14D',
        status: 'ACTIVE',
        event: 'APP_HEARTBEAT',
      }),
    }),
    env,
  );
  assert.equal(hbRes.status, 200);
  assert.deepEqual(await hbRes.json(), {
    ok: true,
    valid: false,
    revoked: true,
    licenseStatus: 'REVOKED',
    revokeReason: 'Payment overdue',
  });

  const listRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/admin/installations?status=REVOKED', {
      headers: { Authorization: `Bearer ${env.ADMIN_TOKEN}` },
    }),
    env,
  );
  assert.equal(listRes.status, 200);
  const body = (await listRes.json()) as {
    items: ClientInstallationRecord[];
    total: number;
  };
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0]?.status, 'REVOKED');
});

test('POST /api/telemetry/heartbeat rejects unknown or removed licenseId as REVOKED without creating installation row', async () => {
  const env = createEnv();

  const hbRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'swamiksha-home-st',
        appVersion: '1.1.0',
        deviceId: 'DVXCLM-A67-EB27',
        shopName: 'Swamiksha Home',
        licenseId: 'DVX-ONE-CODE-LIC-2026-0001-A1B2',
        plan: 'TRIAL_14D',
        status: 'ACTIVE',
        event: 'APP_HEARTBEAT',
      }),
    }),
    env,
  );
  assert.equal(hbRes.status, 200);
  assert.deepEqual(await hbRes.json(), {
    ok: true,
    valid: false,
    revoked: true,
    licenseStatus: 'REVOKED',
    revokeReason: 'License not found or removed by administrator',
  });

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
  };
  assert.equal(body.items.length, 0);
});

test('POST /api/telemetry/heartbeat strictly rejects legacy non-DVX-ONE-CODE licenseId', async () => {
  const env = createEnv();

  const hbRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/telemetry/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'swamiksha-home-st',
        appVersion: '1.1.0',
        deviceId: 'DVXCLM-A67-EB27',
        shopName: 'Swamiksha Home',
        licenseId: 'LIC-2026-0001',
        plan: 'TRIAL_14D',
        status: 'ACTIVE',
        event: 'APP_HEARTBEAT',
      }),
    }),
    env,
  );
  assert.equal(hbRes.status, 200);
  assert.deepEqual(await hbRes.json(), {
    ok: true,
    valid: false,
    revoked: true,
    licenseStatus: 'REVOKED',
    revokeReason: 'Legacy or invalid license format. Only DVX-ONE-CODE is supported.',
  });
});
