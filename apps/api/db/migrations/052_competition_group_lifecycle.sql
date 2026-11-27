ALTER TABLE competition_groups
  DROP CONSTRAINT competition_groups_status_check,
  ADD CONSTRAINT competition_groups_status_check
    CHECK (status IN ('ACTIVE', 'ARCHIVED', 'SEALED', 'DELETED'));

-- Keep the group identity for published training and its frozen roster/history.
-- Deleted groups leave the directory and release their name for reuse.
ALTER TABLE competition_groups DROP CONSTRAINT competition_groups_semester_id_name_key;
CREATE UNIQUE INDEX competition_groups_live_name_key
  ON competition_groups(semester_id, name) WHERE status <> 'DELETED';
