-- Borrowing eligibility is separate from approval, dispatch and inventory access.
CREATE TABLE asset_borrow_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL REFERENCES asset_categories(id),
  variant_id UUID REFERENCES asset_variants(id),
  mode VARCHAR(20) NOT NULL CHECK (mode IN ('OPEN', 'RESTRICTED', 'PAUSED')),
  allowed_member_types VARCHAR(30)[] NOT NULL DEFAULT '{}',
  allowed_duty_groups VARCHAR(30)[] NOT NULL DEFAULT '{}',
  updated_by UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX asset_borrow_category_policy_unique
  ON asset_borrow_policies(category_id) WHERE variant_id IS NULL;
CREATE UNIQUE INDEX asset_borrow_variant_policy_unique
  ON asset_borrow_policies(variant_id) WHERE variant_id IS NOT NULL;

CREATE TABLE asset_borrow_policy_exceptions (
  policy_id UUID NOT NULL REFERENCES asset_borrow_policies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  effect VARCHAR(10) NOT NULL CHECK (effect IN ('ALLOW', 'DENY')),
  expires_at TIMESTAMPTZ,
  PRIMARY KEY (policy_id, user_id)
);
CREATE INDEX asset_borrow_policy_exceptions_user_idx
  ON asset_borrow_policy_exceptions(user_id, semester_id);

-- Preserve the current ability to borrow existing categories after migration.
INSERT INTO asset_borrow_policies(category_id, mode)
SELECT id, 'OPEN' FROM asset_categories;
