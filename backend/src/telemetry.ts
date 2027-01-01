import { formatUtcIsoSeconds, LICENSE_ID_REGEX } from './contract.ts';
import type { ClientInstallationRecord, Env } from './types.ts';

const SAFE_APP_ID_REGEX = /^[A-Za-z0-9._-]{2,128}$/;
const DVX_DEVICE_ID_REGEX = /^DVXCLM-[A-Z0-9-]+$/;
const SAFE_DEVICE_ID_REGEX = /^[A-Za-z0-9._-]{3,64}$/;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 60;
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

export interface TelemetryHeartbeatBody {
  appId?: unknown;
  appVersion?: unknown;
  deviceId?: unknown;
  shopName?: unknown;
  licenseId?: unknown;
  plan?: unknown;
  status?: unknown;
  activatedAt?: unknown;
  expiryDate?: unknown;
  event?: unknown;
  os?: unknown;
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

function cleanOptionalString(val: unknown, maxLen = 160): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function isRateLimited(key: string, nowMs = Date.now()): boolean {
  if (rateLimitBuckets.size > 2000) {
    for (const [k, v] of rateLimitBuckets.entries()) {
      if (v.resetAt <= nowMs) {
        rateLimitBuckets.delete(k);
      }
    }
  }

  const existing = rateLimitBuckets.get(key);
  if (!existing || existing.resetAt <= nowMs) {
    rateLimitBuckets.set(key, { count: 1, resetAt: nowMs + RATE_LIMIT_WINDOW_MS });
    return false;
  }

  if (existing.count >= RATE_LIMIT_MAX_REQUESTS) {
    return true;
  }
  existing.count += 1;
  return false;
}

export async function handleTelemetryHeartbeat(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  let body: TelemetryHeartbeatBody;
  try {
    body = (await request.json()) as TelemetryHeartbeatBody;
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400, corsHeaders);
  }

  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'Invalid telemetry payload.' }, 400, corsHeaders);
  }

  const appId = typeof body.appId === 'string' ? body.appId.trim() : '';
  if (!appId || !SAFE_APP_ID_REGEX.test(appId)) {
    return jsonResponse(
      { error: 'Invalid or missing appId.' },
      400,
      corsHeaders,
    );
  }

  const rawDeviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
  const upperDeviceId = rawDeviceId.toUpperCase();
  const isDvxFormat = DVX_DEVICE_ID_REGEX.test(upperDeviceId);
  const isSafeFallback = SAFE_DEVICE_ID_REGEX.test(rawDeviceId);

  if (!rawDeviceId || (!isDvxFormat && !isSafeFallback)) {
    return jsonResponse(
      { error: 'Invalid or missing deviceId.' },
      400,
      corsHeaders,
    );
  }

  const deviceId = isDvxFormat ? upperDeviceId : rawDeviceId;

  const clientIp = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (isRateLimited(`${appId}:${deviceId}:${clientIp}`)) {
    return jsonResponse({ error: 'Too many telemetry requests.' }, 429, corsHeaders);
  }

  const shopName = cleanOptionalString(body.shopName, 160);
  const appVersion = cleanOptionalString(body.appVersion, 40);
  const licenseId = cleanOptionalString(body.licenseId, 64)?.toUpperCase() ?? null;
  const plan = cleanOptionalString(body.plan, 40)?.toUpperCase() ?? null;
  const status = cleanOptionalString(body.status, 40)?.toUpperCase() ?? null;
  const activatedAt = cleanOptionalString(body.activatedAt, 40);
  const expiryDate = cleanOptionalString(body.expiryDate, 40);
  const lastEvent = cleanOptionalString(body.event, 80)?.toUpperCase() ?? null;
  const os = cleanOptionalString(body.os, 80);

  const nowIso = formatUtcIsoSeconds(new Date());

  try {
    let authoritativeStatus = status;
    let isRevokedInDb = false;
    let revokeReason: string | null = null;
    let dbLicenseStatus: string | null = null;
    let dbExp: string | null = null;
    let dbPlan: string | null = null;

    if (licenseId) {
      if (!LICENSE_ID_REGEX.test(licenseId)) {
        await env.DB.prepare(
          `DELETE FROM client_installations WHERE license_id = ?`,
        )
          .bind(licenseId)
          .run();

        return jsonResponse(
          {
            ok: true,
            valid: false,
            revoked: true,
            licenseStatus: 'REVOKED',
            revokeReason: 'Legacy or invalid license format. Only DVX-ONE-CODE is supported.',
          },
          200,
          corsHeaders,
        );
      }

      const licRow = await env.DB.prepare(
        `SELECT status, revoke_reason, exp, plan FROM licenses WHERE lid = ? LIMIT 1`,
      )
        .bind(licenseId)
        .first<{
          status: string;
          revoke_reason: string | null;
          exp: string;
          plan: string;
        }>();

      if (!licRow) {
        // Unknown or deleted license key: remove any stale installation entry and instruct client to deactivate
        await env.DB.prepare(
          `DELETE FROM client_installations WHERE license_id = ?`,
        )
          .bind(licenseId)
          .run();

        return jsonResponse(
          {
            ok: true,
            valid: false,
            revoked: true,
            licenseStatus: 'REVOKED',
            revokeReason: 'License not found or removed by administrator',
          },
          200,
          corsHeaders,
        );
      }

      dbLicenseStatus = licRow.status.toUpperCase();
        dbExp = licRow.exp;
        dbPlan = licRow.plan;
        if (dbLicenseStatus === 'REVOKED') {
          isRevokedInDb = true;
          authoritativeStatus = 'REVOKED';
          revokeReason = licRow.revoke_reason ?? 'Revoked by administrator';
        } else if (Date.parse(licRow.exp) < Date.now()) {
          dbLicenseStatus = 'EXPIRED';
          authoritativeStatus = 'EXPIRED';
        }
    }

    const isUnactivatedHeartbeat = !licenseId && authoritativeStatus === 'UNACTIVATED';

    if (isUnactivatedHeartbeat) {
      const existingActive = await env.DB.prepare(
        `SELECT id FROM client_installations
         WHERE device_id = ? AND app_id != ? AND UPPER(COALESCE(status, '')) = 'ACTIVE'
         LIMIT 1`,
      )
        .bind(deviceId, appId)
        .first<{ id: number }>();

      if (existingActive) {
        await env.DB.prepare(
          `UPDATE client_installations SET last_seen_at = ? WHERE id = ?`,
        )
          .bind(nowIso, existingActive.id)
          .run();
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
    }

    await env.DB.prepare(
      `INSERT INTO client_installations (
        app_id, device_id, shop_name, app_version, license_id, plan, status,
        activated_at, expiry_date, last_event, os, last_seen_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(app_id, device_id) DO UPDATE SET
        shop_name = COALESCE(excluded.shop_name, client_installations.shop_name),
        app_version = COALESCE(excluded.app_version, client_installations.app_version),
        license_id = COALESCE(excluded.license_id, client_installations.license_id),
        plan = COALESCE(excluded.plan, client_installations.plan),
        status = COALESCE(excluded.status, client_installations.status),
        activated_at = COALESCE(excluded.activated_at, client_installations.activated_at),
        expiry_date = COALESCE(excluded.expiry_date, client_installations.expiry_date),
        last_event = COALESCE(excluded.last_event, client_installations.last_event),
        os = COALESCE(excluded.os, client_installations.os),
        last_seen_at = excluded.last_seen_at`,
    )
      .bind(
        appId,
        deviceId,
        shopName,
        appVersion,
        licenseId,
        plan,
        authoritativeStatus,
        activatedAt,
        expiryDate,
        lastEvent,
        os,
        nowIso,
        nowIso,
      )
      .run();

    if (authoritativeStatus === 'ACTIVE' || Boolean(licenseId)) {
      await env.DB.prepare(
        `DELETE FROM client_installations
         WHERE device_id = ? AND app_id != ?`,
      )
        .bind(deviceId, appId)
        .run();
    }

    if (isRevokedInDb) {
      return jsonResponse(
        {
          ok: true,
          valid: false,
          revoked: true,
          licenseStatus: 'REVOKED',
          revokeReason,
        },
        200,
        corsHeaders,
      );
    }

    if (dbLicenseStatus === 'ACTIVE') {
      return jsonResponse(
        {
          ok: true,
          valid: true,
          revoked: false,
          licenseStatus: 'ACTIVE',
          exp: dbExp,
          plan: dbPlan,
        },
        200,
        corsHeaders,
      );
    }

    if (dbLicenseStatus === 'EXPIRED') {
      return jsonResponse(
        {
          ok: true,
          valid: false,
          revoked: false,
          expired: true,
          licenseStatus: 'EXPIRED',
          exp: dbExp,
          plan: dbPlan,
        },
        200,
        corsHeaders,
      );
    }

    return jsonResponse(
      {
        ok: true,
        valid: authoritativeStatus === 'ACTIVE',
        revoked: false,
        licenseStatus: authoritativeStatus ?? 'UNACTIVATED',
      },
      200,
      corsHeaders,
    );
  } catch (err) {
    console.error('Telemetry heartbeat DB error:', err);
    return jsonResponse({ error: 'Unable to record telemetry.' }, 500, corsHeaders);
  }
}

export async function handleListInstallations(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const url = new URL(request.url);
  const appIdFilter = url.searchParams.get('appId')?.trim() ?? '';
  const statusFilter = url.searchParams.get('status')?.trim().toUpperCase() ?? '';
  const q = url.searchParams.get('q')?.trim() ?? '';
  const limit = Math.min(
    Math.max(Number.parseInt(url.searchParams.get('limit') ?? '100', 10) || 100, 1),
    200,
  );
  const offset = Math.max(
    Number.parseInt(url.searchParams.get('offset') ?? '0', 10) || 0,
    0,
  );

  const where: string[] = [];
  const bindings: unknown[] = [];

  if (appIdFilter) {
    where.push(`app_id = ?`);
    bindings.push(appIdFilter);
  }
  if (
    statusFilter === 'ACTIVE' ||
    statusFilter === 'EXPIRED' ||
    statusFilter === 'UNACTIVATED' ||
    statusFilter === 'REVOKED'
  ) {
    where.push(`UPPER(COALESCE(status, 'UNACTIVATED')) = ?`);
    bindings.push(statusFilter);
  }
  if (q) {
    where.push(
      `(COALESCE(shop_name, '') LIKE ? OR device_id LIKE ? OR COALESCE(license_id, '') LIKE ? OR app_id LIKE ? OR COALESCE(plan, '') LIKE ? OR COALESCE(app_version, '') LIKE ? OR COALESCE(os, '') LIKE ?)`,
    );
    const like = `%${q}%`;
    bindings.push(like, like, like, like, like, like, like);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const rows = await env.DB.prepare(
    `SELECT * FROM client_installations ${whereSql} ORDER BY last_seen_at DESC LIMIT ? OFFSET ?`,
  )
    .bind(...bindings, limit, offset)
    .all<ClientInstallationRecord>();

  const totalRow = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM client_installations ${whereSql}`,
  )
    .bind(...bindings)
    .first<{ total: number }>();

  const last24hIso = formatUtcIsoSeconds(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const summaryRow = await env.DB.prepare(
    `SELECT
      COUNT(*) AS totalDevices,
      COALESCE(SUM(CASE WHEN UPPER(COALESCE(status, '')) = 'ACTIVE' THEN 1 ELSE 0 END), 0) AS activeLicenses,
      COALESCE(SUM(CASE WHEN UPPER(COALESCE(plan, '')) = 'TRIAL_14D' THEN 1 ELSE 0 END), 0) AS trials,
      COALESCE(SUM(CASE WHEN UPPER(COALESCE(status, 'UNACTIVATED')) IN ('EXPIRED', 'UNACTIVATED', 'REVOKED') THEN 1 ELSE 0 END), 0) AS expiredOrUnactivated,
      COALESCE(SUM(CASE WHEN last_seen_at >= ? THEN 1 ELSE 0 END), 0) AS activeLast24h
    FROM client_installations`,
  )
    .bind(last24hIso)
    .first<{
      totalDevices: number;
      activeLicenses: number;
      trials: number;
      expiredOrUnactivated: number;
      activeLast24h: number;
    }>();

  return jsonResponse(
    {
      items: rows.results ?? [],
      total: totalRow?.total ?? 0,
      limit,
      offset,
      summary: {
        totalDevices: summaryRow?.totalDevices ?? 0,
        activeLicenses: summaryRow?.activeLicenses ?? 0,
        trials: summaryRow?.trials ?? 0,
        expiredOrUnactivated: summaryRow?.expiredOrUnactivated ?? 0,
        activeLast24h: summaryRow?.activeLast24h ?? 0,
      },
    },
    200,
    corsHeaders,
  );
}
