export type LicensePlan = string;

export type PlanAccentColor = 'indigo' | 'emerald' | 'amber' | 'cyan' | 'rose';

export interface PlanRecord {
  id: number;
  plan_id: string;
  label: string;
  days: number;
  price_inr: number;
  discount_percent: number;
  offer_tag: string | null;
  accent_color: PlanAccentColor;
  note: string | null;
  is_popular: number;
  is_active: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export type LicenseStatus = 'ACTIVE' | 'REVOKED';

export type LicenseEventType = 'ISSUED' | 'RENEWED' | 'REVOKED' | 'REACTIVATED';

export interface LicensePayloadObject {
  lid: string;
  app: string;
  dev: string;
  plan: LicensePlan;
  exp: string;
  cust: string;
  iat: string;
}

export interface LicenseBundle {
  payload: string;
  sig: string;
}

export interface LicenseRecord {
  id: number;
  lid: string;
  app: string;
  dev: string;
  plan: LicensePlan;
  cust: string;
  email: string | null;
  notes: string | null;
  iat: string;
  exp: string;
  status: LicenseStatus;
  payload: string;
  sig: string;
  revoked_at: string | null;
  revoke_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface LicenseEventRecord {
  id: number;
  lid: string;
  event_type: LicenseEventType;
  details: string | null;
  created_at: string;
}

export interface ClientInstallationRecord {
  id: number;
  app_id: string;
  device_id: string;
  shop_name: string | null;
  app_version: string | null;
  license_id: string | null;
  plan: string | null;
  status: string | null;
  activated_at: string | null;
  expiry_date: string | null;
  last_event: string | null;
  os: string | null;
  last_seen_at: string;
  created_at: string;
}

export interface Env {
  DB: D1Database;
  ED25519_PRIVATE_KEY: string;
  ADMIN_TOKEN: string;
  GITHUB_PAT: string;
  UPDATE_TOKEN_SECRET?: string;
  ALLOWED_ORIGIN?: string;
}
