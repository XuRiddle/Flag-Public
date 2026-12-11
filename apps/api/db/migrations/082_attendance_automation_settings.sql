CREATE TABLE attendance_automation_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  close_after_hours INTEGER NOT NULL DEFAULT 72 CHECK (close_after_hours >= 0),
  seal_after_hours INTEGER NOT NULL DEFAULT 168 CHECK (seal_after_hours >= 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);

INSERT INTO attendance_automation_settings DEFAULT VALUES;
