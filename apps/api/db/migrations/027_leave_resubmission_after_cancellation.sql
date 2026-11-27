-- 撤销后的请假保留历史，但不再占用“同一队员同一训练日”的有效申请名额。

ALTER TABLE leave_requests
  DROP CONSTRAINT IF EXISTS leave_requests_user_id_training_date_key;

CREATE UNIQUE INDEX IF NOT EXISTS one_active_leave_per_user_training_date
  ON leave_requests(user_id, training_date)
  WHERE status <> 'CANCELLED';
