-- DVX-CLM Client Installations & Live Telemetry Schema

CREATE TABLE IF NOT EXISTS client_installations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  shop_name TEXT,
  app_version TEXT,
  license_id TEXT,
  plan TEXT,
  status TEXT,
  activated_at TEXT,
  expiry_date TEXT,
  last_event TEXT,
  os TEXT,
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(app_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_client_installations_app_id ON client_installations(app_id);
CREATE INDEX IF NOT EXISTS idx_client_installations_status ON client_installations(status);
CREATE INDEX IF NOT EXISTS idx_client_installations_last_seen ON client_installations(last_seen_at);
