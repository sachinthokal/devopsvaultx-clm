import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import worker from '../src/index.ts';
import type { Env, LicenseRecord, PlanRecord } from '../src/types.ts';

function createPlansDb() {
  const plans = new Map<string, PlanRecord>();
  const licenses = new Map<string, LicenseRecord>();
  let nextPlanId = 1;
  let nextLicId = 1;

  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes('SELECT days FROM plans')) {
                const planId = String(args[0] ?? '');
                const p = plans.get(planId);
                return (p && p.is_active === 1 ? { days: p.days } : null) as T | null;
              }
              if (sql.includes('SELECT * FROM plans WHERE plan_id = ?')) {
                const planId = String(args[0] ?? '');
                return (plans.get(planId) as T | undefined) ?? null;
              }
              if (sql.includes('SELECT lid FROM licenses WHERE lid LIKE ?')) {
                return null;
              }
              if (sql.includes('SELECT * FROM licenses WHERE lid = ?')) {
                const lid = String(args[0] ?? '');
                return (licenses.get(lid) as T | undefined) ?? null;
              }
              return null;
            },
            async all<T>() {
              if (sql.includes('FROM plans')) {
                return { results: Array.from(plans.values()) as T[] };
              }
              return { results: [] as T[] };
            },
            async run() {
              if (sql.startsWith('INSERT INTO plans')) {
                const [
                  planId,
                  label,
                  days,
                  priceInr,
                  discountPercent,
                  offerTag,
                  accentColor,
                  note,
                  isPopular,
                  sortOrder,
                  createdAt,
                  updatedAt,
                ] = args as [
                  string,
                  string,
                  number,
                  number,
                  number,
                  string | null,
                  PlanRecord['accent_color'],
                  string | null,
                  number,
                  number,
                  string,
                  string,
                ];
                if (plans.has(planId)) {
                  throw new Error('UNIQUE constraint failed: plans.plan_id');
                }
                plans.set(planId, {
                  id: nextPlanId++,
                  plan_id: planId,
                  label,
                  days,
                  price_inr: priceInr,
                  discount_percent: discountPercent,
                  offer_tag: offerTag,
                  accent_color: accentColor,
                  note,
                  is_popular: isPopular,
                  is_active: 1,
                  sort_order: sortOrder,
                  created_at: createdAt,
                  updated_at: updatedAt,
                });
                return { success: true };
              }
              if (sql.startsWith('UPDATE plans')) {
                const [
                  nextPlanId,
                  label,
                  days,
                  priceInr,
                  discountPercent,
                  offerTag,
                  accentColor,
                  note,
                  isPopular,
                  sortOrder,
                  updatedAt,
                  planId,
                ] = args as [
                  string,
                  string,
                  number,
                  number,
                  number,
                  string | null,
                  PlanRecord['accent_color'],
                  string | null,
                  number,
                  number,
                  string,
                  string,
                ];
                const existing = plans.get(planId);
                if (existing) {
                  plans.delete(planId);
                  plans.set(nextPlanId, {
                    ...existing,
                    plan_id: nextPlanId,
                    label,
                    days,
                    price_inr: priceInr,
                    discount_percent: discountPercent,
                    offer_tag: offerTag,
                    accent_color: accentColor,
                    note,
                    is_popular: isPopular,
                    sort_order: sortOrder,
                    updated_at: updatedAt,
                  });
                }
                return { success: true };
              }
              if (sql.startsWith('DELETE FROM plans')) {
                plans.delete(String(args[0] ?? ''));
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
                  string,
                  string,
                  string | null,
                  string | null,
                  string,
                  string,
                  string,
                  string,
                  string,
                  string,
                ];
                licenses.set(lid, {
                  id: nextLicId++,
                  lid,
                  app,
                  dev,
                  plan,
                  cust,
                  email,
                  notes,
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
    DB: createPlansDb(),
    ED25519_PRIVATE_KEY: pkcs8B64,
    ADMIN_TOKEN: 'plans-test-token',
    GITHUB_PAT: 'ghp_test',
    ALLOWED_ORIGIN: 'https://clm.devopsvaultx.com',
  };
}

test('Admin can create, update, issue license with, and delete a custom offer plan', async () => {
  const env = createEnv();
  const authHeaders = {
    Authorization: `Bearer ${env.ADMIN_TOKEN}`,
    'Content-Type': 'application/json',
  };

  // 1. Unauthorized create -> 401
  const unauthRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/plans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'FESTIVAL_1Y', label: 'Fest', days: 180 }),
    }),
    env,
  );
  assert.equal(unauthRes.status, 401);

  // 2. Create custom festival plan
  const createRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/plans', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        planId: 'FESTIVAL_DIWALI',
        label: 'Diwali Special 6M',
        days: 180,
        priceInr: 6000,
        discountPercent: 25,
        offerTag: 'FESTIVAL OFFER',
        accentColor: 'amber',
        note: 'Festive discount',
        isPopular: true,
      }),
    }),
    env,
  );
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { plan: PlanRecord };
  assert.equal(created.plan.plan_id, 'FESTIVAL_DIWALI');
  assert.equal(created.plan.discount_percent, 25);

  // 3. Update discount to 30%
  const updateRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/plans/FESTIVAL_DIWALI', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ discountPercent: 30, offerTag: 'DIWALI SALE' }),
    }),
    env,
  );
  assert.equal(updateRes.status, 200);
  const updated = (await updateRes.json()) as { plan: PlanRecord };
  assert.equal(updated.plan.discount_percent, 30);
  assert.equal(updated.plan.offer_tag, 'DIWALI SALE');

  // 4. Issue license using custom plan (180 days)
  const issueRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/licenses', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        app: 'retail-pos',
        dev: 'DVXCLM-A1B-2C3D',
        plan: 'FESTIVAL_DIWALI',
        cust: 'Festive Shop',
      }),
    }),
    env,
  );
  assert.equal(issueRes.status, 201);
  const issued = (await issueRes.json()) as { license: LicenseRecord };
  assert.equal(issued.license.plan, 'FESTIVAL_DIWALI');
  const diffDays = Math.round(
    (Date.parse(issued.license.exp) - Date.parse(issued.license.iat)) /
      (24 * 60 * 60 * 1000),
  );
  assert.equal(diffDays, 180);

  // 5. Delete custom plan
  const delRes = await worker.fetch(
    new Request('https://clm-api.devopsvaultx.com/api/plans/FESTIVAL_DIWALI', {
      method: 'DELETE',
      headers: authHeaders,
    }),
    env,
  );
  assert.equal(delRes.status, 200);
});
