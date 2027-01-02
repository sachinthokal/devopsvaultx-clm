import assert from 'node:assert/strict';
import test from 'node:test';
import { serializeLicensePayload } from '../src/contract.ts';
import worker from '../src/index.ts';
import type { Env, LicenseEventRecord, LicenseRecord } from '../src/types.ts';

function createInMemoryDb() {
  const licenses = new Map<string, LicenseRecord>();
  const events: LicenseEventRecord[] = [];
  let nextLicId = 1;
  let nextEventId = 1;

  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes('SELECT * FROM licenses WHERE lid = ?')) {
                const lid = String(args[0]);
                return (licenses.get(lid) as T | undefined) ?? null;
              }
              if (sql.includes('SELECT lid FROM licenses WHERE lid LIKE ?')) {
                const prefix = String(args[0]).replace(/%$/, '');
                const matching = Array.from(licenses.keys())
                  .filter((k) => k.startsWith(prefix))
                  .sort()
                  .reverse();
                return (matching[0] ? { lid: matching[0] } : null) as T | null;
              }
              if (sql.includes('SELECT COUNT(*) AS total FROM licenses')) {
                return { total: licenses.size } as T;
              }
              return null;
            },
            async all<T>() {
              if (sql.includes('FROM license_events WHERE lid = ?')) {
                const lid = String(args[0]);
                return {
                  results: events.filter((e) => e.lid === lid).reverse() as T[],
                };
              }
              if (sql.includes('FROM licenses')) {
                return { results: Array.from(licenses.values()) as T[] };
              }
              return { results: [] as T[] };
            },
            async run() {
              if (sql.startsWith('UPDATE licenses SET dev = ?')) {
                const [dev, updatedAt, lid] = args as [string, string, string];
                const rec = licenses.get(lid);
                if (rec) {
                  rec.dev = dev;
                  rec.updated_at = updatedAt;
                }
                return { success: true };
              }
              if (sql.startsWith('INSERT INTO licenses')) {
                const [
                  lid,
                  app,
                  dev,
                  plan,
                  cust,
                  email,
                  notes,
                  labels,
                  iat,
                  exp,
                  payload,
                  sig,
                  createdAt,
                  updatedAt,
                ] = args as [
                  string,
                  string,
                  string,
                  LicenseRecord['plan'],
                  string,
                  string | null,
                  string | null,
                  string | null,
                  string,
                  string,
                  string,
                  string,
                  string,
                  string,
                ];
                if (licenses.has(lid)) {
                  throw new Error('UNIQUE constraint failed: licenses.lid');
                }
                licenses.set(lid, {
                  id: nextLicId++,
                  lid,
                  app,
                  dev,
                  plan,
                  cust,
                  email,
                  notes,
                  labels,
                  iat,
                  exp,
                  status: 'ACTIVE',
                  payload,
                  sig,
                  revoked_at: null,
                  revoke_reason: null,
                  created_at: createdAt,
                  updated_at: updatedAt,
                });
                return { success: true };
              }
              if (sql.startsWith('INSERT INTO license_events')) {
                const [lid, eventType, details, createdAt] = args as [
                  string,
                  LicenseEventRecord['event_type'],
                  string,
                  string,
                ];
                events.push({
                  id: nextEventId++,
                  lid,
                  event_type: eventType,
                  details,
                  created_at: createdAt,
                });
                return { success: true };
              }
              if (sql.startsWith('UPDATE licenses SET labels = ?')) {
                const [labels, updatedAt, lid] = args as [string | null, string, string];
                const rec = licenses.get(lid);
                if (rec) {
                  rec.labels = labels;
                  rec.updated_at = updatedAt;
                }
                return { success: true };
              }
              if (sql.includes("SET status = 'REVOKED'")) {
                const [revokedAt, reason, updatedAt, lid] = args as [
                  string,
                  string,
                  string,
                  string,
                ];
                const rec = licenses.get(lid);
                if (rec) {
                  rec.status = 'REVOKED';
                  rec.revoked_at = revokedAt;
                  rec.revoke_reason = reason;
                  rec.updated_at = updatedAt;
                }
                return { success: true };
              }
              if (sql.startsWith('DELETE FROM license_events')) {
                const lid = String(args[0]);
                for (let i = events.length - 1; i >= 0; i--) {
                  if (events[i]?.lid === lid) events.splice(i, 1);
                }
                return { success: true };
              }
              if (sql.startsWith('DELETE FROM licenses')) {
                licenses.delete(String(args[0]));
                return { success: true };
              }
              return { success: true };
            },
          };
        },
      };
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      for (const stmt of statements) {
        await stmt.run();
      }
      return [];
    },
  };

  return db as unknown as D1Database;
}

function createEnv(): Env {
  return {
    DB: createInMemoryDb(),
    ADMIN_TOKEN: 'super-secret-admin-token',
    GITHUB_PAT: 'ghp_test',
    ALLOWED_ORIGIN: 'https://clm.devopsvaultx.com',
  };
}

test('GET /health returns expected metadata', async () => {
  const env = createEnv();

  const healthRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/health'),
    env,
  );
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as { ok: boolean; service: string };
  assert.equal(health.ok, true);
  assert.equal(health.service, 'dvx-clm');
});

test('Admin license lifecycle: issue -> activate -> revoke -> delete', async () => {
  const env = createEnv();
  const authHeader = {
    Authorization: `Bearer ${env.ADMIN_TOKEN}`,
    'Content-Type': 'application/json',
  };

  // Unauthorized check
  const unauthRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/auth/check'),
    env,
  );
  assert.equal(unauthRes.status, 401);

  // Issue license
  const issueRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/licenses', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        app: 'retail-pos',
        dev: 'DVXCLM-A1B-2C3D',
        plan: 'ANNUAL_1Y',
        cust: 'Om Sai Brand Home',
      }),
    }),
    env,
  );
  assert.equal(issueRes.status, 201);
  const issued = (await issueRes.json()) as {
    license: LicenseRecord;
    payload: string;
    sig: string;
  };
  assert.match(
    issued.license.lid,
    /^DVX-ONE-CODE-LIC-\d{4}-0001-[A-Z0-9]{4}$/,
  );

  // Activate issued license on bound device
  const actRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/licenses/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseId: issued.license.lid,
        deviceId: 'DVXCLM-A1B-2C3D',
      }),
    }),
    env,
  );
  assert.equal(actRes.status, 200);
  const activated = (await actRes.json()) as { valid: boolean };
  assert.equal(activated.valid, true);

  // Revoke license
  const revokeRes = await worker.fetch(
    new Request(
      `https://clm-api.devopsvaultx.com/api/licenses/${issued.license.lid}/revoke`,
      {
        method: 'POST',
        headers: authHeader,
        body: JSON.stringify({ reason: 'Test revoke' }),
      },
    ),
    env,
  );
  assert.equal(revokeRes.status, 200);

  // Delete revoked license
  const delRes = await worker.fetch(
    new Request(
      `https://clm-api.devopsvaultx.com/api/licenses/${issued.license.lid}`,
      {
        method: 'DELETE',
        headers: authHeader,
      },
    ),
    env,
  );
  assert.equal(delRes.status, 200);
});

test('CORS omits Access-Control-Allow-Origin for untrusted origins', async () => {
  const env = createEnv();
  const res = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/health', {
      headers: { Origin: 'https://evil.example.com' },
    }),
    env,
  );
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
});

test('POST /api/licenses/activate auto-binds first device and rejects second device', async () => {
  const env = createEnv();
  const authHeader = {
    Authorization: `Bearer ${env.ADMIN_TOKEN}`,
    'Content-Type': 'application/json',
  };

  // Issue license without device ID (AUTO_BIND)
  const issueRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/licenses', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        app: 'retail-pos',
        plan: 'ANNUAL_1Y',
        cust: 'Auto Bind Shop',
      }),
    }),
    env,
  );
  assert.equal(issueRes.status, 201);
  const issued = (await issueRes.json()) as { license: LicenseRecord };
  assert.equal(issued.license.dev, 'AUTO_BIND');

  // 1st PC activates -> binds to DVXCLM-111-2222
  const act1 = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/licenses/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseId: issued.license.lid,
        deviceId: 'DVXCLM-111-2222',
      }),
    }),
    env,
  );
  assert.equal(act1.status, 200);
  const act1Body = (await act1.json()) as {
    valid: boolean;
    license: { dev: string };
  };
  assert.equal(act1Body.valid, true);
  assert.equal(act1Body.license.dev, 'DVXCLM-111-2222');

  // 2nd PC tries same key -> 403 rejected
  const act2 = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/licenses/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseId: issued.license.lid,
        deviceId: 'DVXCLM-999-8888',
      }),
    }),
    env,
  );
  assert.equal(act2.status, 403);
});

test('POST /api/licenses/:lid/labels updates and clears custom labels', async () => {
  const env = createEnv();
  const authHeaders = {
    Authorization: `Bearer ${env.ADMIN_TOKEN}`,
    'Content-Type': 'application/json',
  };

  const issueRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/licenses', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        app: 'retail-pos',
        dev: 'DVXCLM-A1B-2C3D',
        plan: 'ANNUAL_1Y',
        cust: 'Label Shop',
      }),
    }),
    env,
  );
  assert.equal(issueRes.status, 201);
  const issued = (await issueRes.json()) as { license: { lid: string } };

  const setRes = await worker.fetch(
    new Request(
      `https://clm-api.devopsvaultx.com/api/licenses/${issued.license.lid}/labels`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ labels: ['VIP', 'Retail', 'vip'] }),
      },
    ),
    env,
  );
  assert.equal(setRes.status, 200);
  const setBody = (await setRes.json()) as { license: { labels: string | null } };
  assert.equal(setBody.license.labels, 'VIP,Retail');

  const clearRes = await worker.fetch(
    new Request(
      `https://clm-api.devopsvaultx.com/api/licenses/${issued.license.lid}/labels`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ labels: [] }),
      },
    ),
    env,
  );
  assert.equal(clearRes.status, 200);
  const clearBody = (await clearRes.json()) as { license: { labels: string | null } };
  assert.equal(clearBody.license.labels, null);
});
