-- Keep raw applications and approved JSON unchanged. New submissions carry the
-- selected department by stable id; old fixed groups are projected into it.
ALTER TABLE registration_applications
  ADD COLUMN department_id UUID REFERENCES organization_departments(id);
UPDATE registration_applications application SET department_id=department.id
FROM organization_departments department
WHERE department.legacy_duty_group=application.duty_group AND application.department_id IS NULL;
ALTER TABLE registration_applications
  DROP CONSTRAINT IF EXISTS registration_applications_positions_check;
ALTER TABLE registration_applications
  ADD CONSTRAINT registration_applications_position_count_check CHECK(cardinality(position_codes)<=100);
-- Only directory validation may accept new codes; no old array or application
-- snapshot is rewritten during this additive migration.
