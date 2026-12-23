-- Only controls browser checks while the service overview is visible.
CREATE TABLE developer_monitor_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  interval_seconds INTEGER NOT NULL DEFAULT 60 CHECK (interval_seconds IN (0, 30, 60, 300, 900)),
  slow_ms INTEGER NOT NULL DEFAULT 1500 CHECK (slow_ms BETWEEN 100 AND 10000),
  timeout_ms INTEGER NOT NULL DEFAULT 8000 CHECK (timeout_ms IN (3000, 5000, 8000, 10000, 15000)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  CHECK (slow_ms < timeout_ms)
);

INSERT INTO developer_monitor_settings DEFAULT VALUES;
