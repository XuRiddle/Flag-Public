-- 请假审批改为由当学期组织关系驱动，同时保留旧版指定审批负责人作为过渡兜底。

ALTER TABLE leave_requests
  ADD COLUMN routing_type VARCHAR(40) NOT NULL DEFAULT 'LEGACY_RELATION'
  CHECK (routing_type IN (
    'SQUAD_CAPTAINS',
    'SABER_BEARERS',
    'SABER_PEERS_OR_COMMAND',
    'LEGACY_RELATION'
  ));

ALTER TABLE leave_requests
  ADD COLUMN reviewed_by UUID REFERENCES users(id);

-- 已处理的旧记录没有单独保存实际审批人，使用原 approver_id 完成兼容回填。
UPDATE leave_requests
SET reviewed_by = approver_id
WHERE status IN ('APPROVED', 'REJECTED') AND approver_id IS NOT NULL;

CREATE TABLE leave_request_approvers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  leave_request_id UUID NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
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
  UNIQUE (leave_request_id, approver_id)
);

CREATE INDEX leave_request_approvers_approver_idx
  ON leave_request_approvers(approver_id, leave_request_id);

-- 让升级前的请假单继续由原负责人审批，并保留原始记录。
INSERT INTO leave_request_approvers(leave_request_id, approver_id, approver_type)
SELECT id, approver_id, 'LEGACY_RELATION'
FROM leave_requests
WHERE approver_id IS NOT NULL
ON CONFLICT (leave_request_id, approver_id) DO NOTHING;

