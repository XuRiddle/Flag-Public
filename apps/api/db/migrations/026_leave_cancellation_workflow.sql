-- 已批准请假不再由申请人直接撤销；改为提交销假申请并由当前直属审批人处理。

CREATE TABLE IF NOT EXISTS leave_cancellation_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  leave_request_id UUID NOT NULL REFERENCES leave_requests(id),
  requester_id UUID NOT NULL REFERENCES users(id),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  review_note VARCHAR(500),
  reviewed_by UUID REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS leave_cancellation_one_pending_idx
  ON leave_cancellation_requests(leave_request_id)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS leave_cancellation_requester_idx
  ON leave_cancellation_requests(requester_id, created_at DESC);

CREATE TABLE IF NOT EXISTS leave_cancellation_request_approvers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cancellation_request_id UUID NOT NULL
    REFERENCES leave_cancellation_requests(id) ON DELETE CASCADE,
  approver_id UUID NOT NULL REFERENCES users(id),
  approver_type VARCHAR(30) NOT NULL
    CHECK (approver_type IN (
      'SQUAD_CAPTAIN',
      'SABER_BEARER',
      'CAPTAIN',
      'COACH',
      'LEGACY_RELATION'
    )),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cancellation_request_id, approver_id)
);

CREATE INDEX IF NOT EXISTS leave_cancellation_approver_idx
  ON leave_cancellation_request_approvers(approver_id, cancellation_request_id);
