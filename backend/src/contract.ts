import type { LicenseBundle, LicensePayloadObject, LicensePlan } from './types.js';

export const PLAN_DAYS: Record<string, number> = {
  TRIAL_7D: 7,
  TRIAL_14D: 14,
  SHORT_30D: 30,
  ANNUAL_1Y: 365,
  BIENNIAL_2Y: 730,
  LONG_3Y: 1095,
};

export const SUPPORTED_PLANS = Object.keys(PLAN_DAYS);
export const PLAN_ID_REGEX = /^[A-Z0-9][A-Z0-9_]{1,31}$/;

export const DEVICE_ID_REGEX = /^DVXCLM-[A-Z0-9]{3}-[A-Z0-9]{4}$/;
export const LICENSE_ID_REGEX = /^(?:DVX-ONE-CODE-)?LIC-\d{4}-\d{4,}(?:-[A-Z0-9]{4,8})?$/;
export const APP_ID_REGEX = /^[a-z0-9][a-z0-9._-]{1,63}$/;

export function isValidPlan(plan: string): plan is LicensePlan {
  return Object.prototype.hasOwnProperty.call(PLAN_DAYS, plan);
}

export function normalizeAndValidateDeviceId(
  rawDev: string,
  allowWildcard: boolean,
): { valid: true; dev: string } | { valid: false; error: string } {
  const dev = rawDev.trim().toUpperCase();
  if (!dev || dev === 'AUTO_BIND') {
    return { valid: true, dev: 'AUTO_BIND' };
  }
  if (dev === '*') {
    if (!allowWildcard) {
      return {
        valid: false,
        error:
          'Wildcard device "*" is disabled. Provide a valid Device ID (DVXCLM-XXX-XXXX) or explicitly enable wildcard.',
      };
    }
    return { valid: true, dev: '*' };
  }
  if (!DEVICE_ID_REGEX.test(dev)) {
    return {
      valid: false,
      error:
        'Invalid Device ID format. Expected DVXCLM-XXX-XXXX (e.g. DVXCLM-A1B-2C3D).',
    };
  }
  return { valid: true, dev };
}

/**
 * Formats a Date as ISO-8601 UTC without milliseconds: YYYY-MM-DDTHH:mm:ssZ
 */
export function formatUtcIsoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function computeExpiryDateFromDays(baseDate: Date, days: number): Date {
  const ms = baseDate.getTime() + days * 24 * 60 * 60 * 1000;
  return new Date(ms);
}

export function computeExpiryDate(baseDate: Date, plan: LicensePlan): Date {
  const days = PLAN_DAYS[plan] ?? 365;
  return computeExpiryDateFromDays(baseDate, days);
}

/**
 * Serializes the license payload into a minified JSON string with exact key order:
 * lid, app, dev, plan, exp, cust, iat
 */
export function serializeLicensePayload(obj: LicensePayloadObject): string {
  return JSON.stringify({
    lid: obj.lid,
    app: obj.app,
    dev: obj.dev,
    plan: obj.plan,
    exp: obj.exp,
    cust: obj.cust,
    iat: obj.iat,
  });
}

export function buildCombinedBundle(payload: string, sig: string): LicenseBundle {
  return { payload, sig };
}
