-- Add 7 Days Trial plan

INSERT OR IGNORE INTO plans (
  plan_id, label, days, price_inr, discount_percent, offer_tag, accent_color, note, is_popular, is_active, sort_order, created_at, updated_at
) VALUES (
  'TRIAL_7D', '7 Days Trial', 7, 1500, 0, 'QUICK TRIAL', 'cyan', '7-day quick shop evaluation', 0, 1, 5, '2027-01-02T00:00:00Z', '2027-01-02T00:00:00Z'
);
