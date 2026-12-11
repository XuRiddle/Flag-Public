CREATE TABLE login_appearance_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  crimson_style VARCHAR(32) NOT NULL DEFAULT 'ribbon-orbit'
    CHECK (crimson_style IN ('trio-reveal', 'ribbon-orbit')),
  dawn_style VARCHAR(32) NOT NULL DEFAULT 'group-static'
    CHECK (dawn_style = 'group-static'),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO login_appearance_settings DEFAULT VALUES;
