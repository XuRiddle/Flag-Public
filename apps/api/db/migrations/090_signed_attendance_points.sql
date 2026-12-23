-- A signed preset can award an exception or deduct for a presence. Existing
-- attendance values and published rule snapshots must remain untouched.
ALTER TABLE attendance_records DROP CONSTRAINT attendance_records_score_points_check;
