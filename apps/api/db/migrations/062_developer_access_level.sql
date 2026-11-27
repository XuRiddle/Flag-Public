ALTER TABLE users ADD COLUMN system_access_level VARCHAR(20) NOT NULL DEFAULT 'TEAM'
  CHECK (system_access_level IN ('TEAM', 'DEVELOPER'));
