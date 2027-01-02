import { formatUtcIsoSeconds, PLAN_DAYS, PLAN_ID_REGEX } from './contract.ts';
import type { Env, PlanAccentColor, PlanRecord } from './types.ts';

const VALID_ACCENTS = new Set<PlanAccentColor>([
  'indigo',
  'emerald',
  'amber',
  'cyan',
  'rose',
]);

export interface PlanInputBody {
  planId?: unknown;
  label?: unknown;
  days?: unknown;
  priceInr?: unknown;
  discountPercent?: unknown;
  offerTag?: unknown;
  accentColor?: unknown;
  note?: unknown;
  isPopular?: unknown;
  sortOrder?: unknown;
}

function jsonResponse(
  data: unknown,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders,
    },
  });
}

function defaultSeedPlans(): PlanRecord[] {
  const defaults: Array<{
    plan_id: string;
    label: string;
    days: number;
    price_inr: number;
    offer_tag: string | null;
    accent_color: PlanAccentColor;
    note: string;
    is_popular: number;
    sort_order: number;
  }> = [
    {
      plan_id: 'TRIAL_7D',
      label: '7 Days Trial',
      days: 7,
      price_inr: 1500,
      offer_tag: 'QUICK TRIAL',
      accent_color: 'cyan',
      note: '7-day quick shop evaluation',
      is_popular: 0,
      sort_order: 5,
    },
    {
      plan_id: 'TRIAL_14D',
      label: '14 Days Trial',
      days: 14,
      price_inr: 2500,
      offer_tag: null,
      accent_color: 'cyan',
      note: 'Onboarding & live shop trial',
      is_popular: 0,
      sort_order: 10,
    },
    {
      plan_id: 'SHORT_30D',
      label: '30 Days',
      days: 30,
      price_inr: 5000,
      offer_tag: null,
      accent_color: 'emerald',
      note: 'Monthly single-terminal access',
      is_popular: 0,
      sort_order: 20,
    },
    {
      plan_id: 'ANNUAL_1Y',
      label: '1 Year',
      days: 365,
      price_inr: 10000,
      offer_tag: 'POPULAR',
      accent_color: 'indigo',
      note: 'Best value standard annual plan',
      is_popular: 1,
      sort_order: 30,
    },
    {
      plan_id: 'BIENNIAL_2Y',
      label: '2 Years',
      days: 730,
      price_inr: 20000,
      offer_tag: null,
      accent_color: 'amber',
      note: 'Extended 24-month license',
      is_popular: 0,
      sort_order: 40,
    },
    {
      plan_id: 'LONG_3Y',
      label: '3 Years',
      days: 1095,
      price_inr: 30000,
      offer_tag: null,
      accent_color: 'rose',
      note: 'Long-term 36-month enterprise',
      is_popular: 0,
      sort_order: 50,
    },
  ];
  return defaults.map((d, i) => ({
    id: i + 1,
    ...d,
    discount_percent: 0,
    is_active: 1,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }));
}

export async function resolvePlanDays(
  db: D1Database,
  planId: string,
): Promise<number | null> {
  try {
    const row = await db
      .prepare(`SELECT days FROM plans WHERE plan_id = ? AND is_active = 1 LIMIT 1`)
      .bind(planId)
      .first<{ days: number }>();
    if (row && Number.isFinite(row.days) && row.days > 0) {
      return row.days;
    }
  } catch {
    // Fallback to built-in PLAN_DAYS if plans table is not yet migrated in tests
  }
  return PLAN_DAYS[planId] ?? null;
}

export async function handleListPlans(
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  try {
    const rows = await env.DB.prepare(
      `SELECT * FROM plans WHERE is_active = 1 ORDER BY sort_order ASC, id ASC`,
    ).all<PlanRecord>();
    const items =
      rows.results && rows.results.length > 0 ? rows.results : defaultSeedPlans();
    return jsonResponse({ items }, 200, corsHeaders);
  } catch {
    return jsonResponse({ items: defaultSeedPlans() }, 200, corsHeaders);
  }
}

function validatePlanFields(body: PlanInputBody) {
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (label.length < 2 || label.length > 60) {
    return { error: 'Plan label must be between 2 and 60 characters.' };
  }

  const days = Number(body.days);
  if (!Number.isInteger(days) || days < 1 || days > 36500) {
    return { error: 'Days must be an integer between 1 and 36500.' };
  }

  const priceInr = Number(body.priceInr ?? 0);
  if (!Number.isFinite(priceInr) || priceInr < 0 || priceInr > 10_000_000) {
    return { error: 'Price must be a valid non-negative number.' };
  }

  const discountPercent = Number(body.discountPercent ?? 0);
  if (
    !Number.isInteger(discountPercent) ||
    discountPercent < 0 ||
    discountPercent > 100
  ) {
    return { error: 'Discount percent must be an integer between 0 and 100.' };
  }

  const offerTag =
    typeof body.offerTag === 'string' && body.offerTag.trim()
      ? body.offerTag.trim().toUpperCase().slice(0, 32)
      : null;

  const rawAccent =
    typeof body.accentColor === 'string'
      ? (body.accentColor.trim().toLowerCase() as PlanAccentColor)
      : 'indigo';
  const accentColor: PlanAccentColor = VALID_ACCENTS.has(rawAccent)
    ? rawAccent
    : 'indigo';

  const note =
    typeof body.note === 'string' && body.note.trim()
      ? body.note.trim().slice(0, 160)
      : null;

  const isPopular = body.isPopular ? 1 : 0;
  const sortOrder = Number.isInteger(Number(body.sortOrder))
    ? Number(body.sortOrder)
    : 100;

  return {
    data: {
      label,
      days,
      priceInr: Math.round(priceInr),
      discountPercent,
      offerTag,
      accentColor,
      note,
      isPopular,
      sortOrder,
    },
  };
}

export async function handleCreatePlan(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  let body: PlanInputBody;
  try {
    body = (await request.json()) as PlanInputBody;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400, corsHeaders);
  }

  const planId =
    typeof body.planId === 'string' ? body.planId.trim().toUpperCase() : '';
  if (!PLAN_ID_REGEX.test(planId)) {
    return jsonResponse(
      {
        error:
          'Plan ID must be 2–32 uppercase characters (A-Z, 0-9, _), e.g. FESTIVAL_DIWALI.',
      },
      400,
      corsHeaders,
    );
  }

  const validated = validatePlanFields(body);
  if ('error' in validated) {
    return jsonResponse({ error: validated.error }, 400, corsHeaders);
  }

  const nowIso = formatUtcIsoSeconds(new Date());
  const {
    label,
    days,
    priceInr,
    discountPercent,
    offerTag,
    accentColor,
    note,
    isPopular,
    sortOrder,
  } = validated.data;

  try {
    await env.DB.prepare(
      `INSERT INTO plans (
        plan_id, label, days, price_inr, discount_percent, offer_tag, accent_color,
        note, is_popular, is_active, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
      .bind(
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
        nowIso,
        nowIso,
      )
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      return jsonResponse(
        { error: `Plan ID "${planId}" already exists.` },
        409,
        corsHeaders,
      );
    }
    throw err;
  }

  const created = await env.DB.prepare(
    `SELECT * FROM plans WHERE plan_id = ? LIMIT 1`,
  )
    .bind(planId)
    .first<PlanRecord>();

  return jsonResponse({ plan: created }, 201, corsHeaders);
}

export async function handleUpdatePlan(
  planId: string,
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const existing = await env.DB.prepare(
    `SELECT * FROM plans WHERE plan_id = ? LIMIT 1`,
  )
    .bind(planId)
    .first<PlanRecord>();

  if (!existing) {
    return jsonResponse({ error: `Plan "${planId}" not found.` }, 404, corsHeaders);
  }

  let body: PlanInputBody;
  try {
    body = (await request.json()) as PlanInputBody;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400, corsHeaders);
  }

  const nextPlanId =
    typeof body.planId === 'string' && body.planId.trim()
      ? body.planId.trim().toUpperCase()
      : existing.plan_id;

  if (!PLAN_ID_REGEX.test(nextPlanId)) {
    return jsonResponse(
      {
        error:
          'Plan ID must be 2–32 uppercase characters (A-Z, 0-9, _), e.g. FESTIVAL_DIWALI.',
      },
      400,
      corsHeaders,
    );
  }

  const validated = validatePlanFields({
    label: body.label ?? existing.label,
    days: body.days ?? existing.days,
    priceInr: body.priceInr ?? existing.price_inr,
    discountPercent: body.discountPercent ?? existing.discount_percent,
    offerTag: body.offerTag !== undefined ? body.offerTag : existing.offer_tag,
    accentColor: body.accentColor ?? existing.accent_color,
    note: body.note !== undefined ? body.note : existing.note,
    isPopular:
      body.isPopular !== undefined ? body.isPopular : Boolean(existing.is_popular),
    sortOrder: body.sortOrder ?? existing.sort_order,
  });

  if ('error' in validated) {
    return jsonResponse({ error: validated.error }, 400, corsHeaders);
  }

  const nowIso = formatUtcIsoSeconds(new Date());
  const {
    label,
    days,
    priceInr,
    discountPercent,
    offerTag,
    accentColor,
    note,
    isPopular,
    sortOrder,
  } = validated.data;

  try {
    await env.DB.prepare(
      `UPDATE plans
       SET plan_id = ?, label = ?, days = ?, price_inr = ?, discount_percent = ?, offer_tag = ?,
           accent_color = ?, note = ?, is_popular = ?, sort_order = ?, updated_at = ?
       WHERE plan_id = ?`,
    )
      .bind(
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
        nowIso,
        planId,
      )
      .run();

    if (nextPlanId !== planId) {
      await env.DB.prepare(`UPDATE licenses SET plan = ? WHERE plan = ?`)
        .bind(nextPlanId, planId)
        .run();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      return jsonResponse(
        { error: `Plan ID "${nextPlanId}" already exists.` },
        409,
        corsHeaders,
      );
    }
    throw err;
  }

  const updated = await env.DB.prepare(
    `SELECT * FROM plans WHERE plan_id = ? LIMIT 1`,
  )
    .bind(nextPlanId)
    .first<PlanRecord>();

  return jsonResponse({ plan: updated }, 200, corsHeaders);
}

export async function handleDeletePlan(
  planId: string,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const existing = await env.DB.prepare(
    `SELECT * FROM plans WHERE plan_id = ? LIMIT 1`,
  )
    .bind(planId)
    .first<PlanRecord>();

  if (!existing) {
    return jsonResponse({ error: `Plan "${planId}" not found.` }, 404, corsHeaders);
  }

  await env.DB.prepare(`DELETE FROM plans WHERE plan_id = ?`).bind(planId).run();
  return jsonResponse({ deleted: true, planId }, 200, corsHeaders);
}
