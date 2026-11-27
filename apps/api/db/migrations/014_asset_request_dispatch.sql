ALTER TABLE asset_loan_requests
  ADD COLUMN IF NOT EXISTS dispatched_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;

ALTER TABLE asset_loan_requests
  DROP CONSTRAINT IF EXISTS asset_loan_requests_status_check;

ALTER TABLE asset_loan_requests
  ADD CONSTRAINT asset_loan_requests_status_check CHECK (status IN (
    'PENDING', 'APPROVED', 'DISPATCHED', 'REJECTED', 'CANCELLED'
  ));

-- 旧版本中“批准”会直接生成借用单；升级后将这类记录标记为已经出库。
UPDATE asset_loan_requests
SET status = 'DISPATCHED',
    dispatched_by = COALESCE(dispatched_by, reviewed_by),
    dispatched_at = COALESCE(dispatched_at, reviewed_at, updated_at)
WHERE status = 'APPROVED' AND loan_id IS NOT NULL;

-- 历史未填写期限且尚未结束的申请，统一补为提交七天后归还。
UPDATE asset_loan_requests
SET due_at = created_at + INTERVAL '7 days'
WHERE due_at IS NULL AND status IN ('PENDING', 'APPROVED');
