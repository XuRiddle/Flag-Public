-- 第 7 步：按正式役组别与职务拆分物资权限，并建立可审计的类别提议流程。

-- “负责人”旧角色不再天然拥有仓库管理权限；训练组、后勤组与活动宣教组
-- 通过当前学期的组织归属动态取得具体能力。基础的本人申请与本人查询权限保留。
DELETE FROM role_capabilities
WHERE role = 'leader'
  AND capability_code IN (
    'asset.loan.read.managed',
    'asset.loan.review.assigned',
    'asset.loan.dispatch.assigned',
    'asset.loan.return.manage',
    'asset.note.manage'
  );

ALTER TABLE asset_loan_requests
  ADD COLUMN routing_type VARCHAR(30) NOT NULL DEFAULT 'LEGACY_RELATION';

ALTER TABLE asset_loan_requests
  ADD CONSTRAINT asset_loan_requests_routing_type_check
  CHECK (routing_type IN ('LOGISTICS_GROUP', 'LEGACY_RELATION'));

CREATE TABLE asset_loan_request_approvers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES asset_loan_requests(id) ON DELETE CASCADE,
  approver_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (request_id, approver_id)
);

CREATE INDEX asset_loan_request_approvers_user_idx
  ON asset_loan_request_approvers(approver_id, request_id);

INSERT INTO asset_loan_request_approvers(request_id, approver_id)
SELECT id, approver_id
FROM asset_loan_requests
WHERE approver_id IS NOT NULL
ON CONFLICT DO NOTHING;

CREATE TABLE asset_category_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  proposed_by UUID NOT NULL REFERENCES users(id),
  name VARCHAR(80) NOT NULL,
  tracking_mode VARCHAR(30) NOT NULL CHECK (
    tracking_mode IN ('SIZE_QUANTITY', 'INDIVIDUAL', 'CONSUMABLE')
  ),
  allow_partial_return BOOLEAN NOT NULL DEFAULT TRUE,
  reason VARCHAR(500) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')
  ),
  reviewed_by UUID REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  review_note VARCHAR(500),
  category_id UUID REFERENCES asset_categories(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT asset_category_proposal_review_valid CHECK (
    (status IN ('PENDING', 'CANCELLED') AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status IN ('APPROVED', 'REJECTED') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX one_pending_asset_category_name
  ON asset_category_proposals(semester_id, LOWER(name))
  WHERE status = 'PENDING';

CREATE INDEX asset_category_proposals_status_idx
  ON asset_category_proposals(status, created_at DESC);

CREATE TABLE asset_consumptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID REFERENCES semesters(id),
  reason VARCHAR(500) NOT NULL,
  recorded_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE asset_consumption_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consumption_id UUID NOT NULL REFERENCES asset_consumptions(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES asset_variants(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  UNIQUE (consumption_id, variant_id)
);

-- 消耗会同时核减账面总量与可用数量，并保留库存流水。
ALTER TABLE asset_stock_movements
  DROP CONSTRAINT IF EXISTS asset_stock_movements_movement_type_check;

ALTER TABLE asset_stock_movements
  ADD CONSTRAINT asset_stock_movements_movement_type_check CHECK (movement_type IN (
    'INITIAL', 'LOAN', 'RETURN_AVAILABLE', 'RETURN_DAMAGED', 'RETURN_LOST',
    'RESTOCK', 'MAINTENANCE_OUT', 'MAINTENANCE_IN',
    'WRITE_OFF_AVAILABLE', 'WRITE_OFF_UNAVAILABLE', 'CONSUME'
  ));
