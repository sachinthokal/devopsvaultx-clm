-- DVX-CLM Dynamic Plans & Offers Schema

CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  days INTEGER NOT NULL CHECK (days > 0),
  price_inr INTEGER NOT NULL DEFAULT 0 CHECK (price_inr >= 0),
  discount_percent INTEGER NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 95),
  offer_tag TEXT,
  accent_color TEXT NOT NULL DEFAULT 'indigo',
  note TEXT,
  is_popular INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO plans (
  plan_id, label, days, price_inr, discount_percent, offer_tag, accent_color, note, is_popular, is_active, sort_order, created_at, updated_at
) VALUES
  ('TRIAL_14D', '14 Days Trial', 14, 2500, 0, NULL, 'cyan', 'Onboarding & live shop trial', 0, 1, 10, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
  ('SHORT_30D', '30 Days', 30, 5000, 0, NULL, 'emerald', 'Monthly single-terminal access', 0, 1, 20, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
  ('ANNUAL_1Y', '1 Year', 365, 10000, 0, 'POPULAR', 'indigo', 'Best value standard annual plan', 1, 1, 30, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
  ('BIENNIAL_2Y', '2 Years', 730, 20000, 0, NULL, 'amber', 'Extended 24-month license', 0, 1, 40, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
  ('LONG_3Y', '3 Years', 1095, 30000, 0, NULL, 'rose', 'Long-term 36-month enterprise', 0, 1, 50, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
