-- Seed once from this site's current training schedule. Each editor has its own revision.
ALTER TABLE attendance_automation_settings
  ADD COLUMN task_close_after_hours INTEGER NOT NULL DEFAULT 72 CHECK (task_close_after_hours >= 0),
  ADD COLUMN task_seal_after_hours INTEGER NOT NULL DEFAULT 168 CHECK (task_seal_after_hours >= 0),
  ADD COLUMN task_revision INTEGER NOT NULL DEFAULT 1 CHECK (task_revision > 0);

UPDATE attendance_automation_settings
SET task_close_after_hours = close_after_hours, task_seal_after_hours = seal_after_hours;
