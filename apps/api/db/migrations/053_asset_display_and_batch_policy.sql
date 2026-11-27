-- Display preferences belong to accounts; the warehouse's catalog order is unchanged.
CREATE TABLE asset_display_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sort_mode VARCHAR(12) NOT NULL DEFAULT 'INITIAL' CHECK (sort_mode IN ('INITIAL', 'CREATED', 'CUSTOM')),
  custom_category_ids UUID[] NOT NULL DEFAULT '{}',
  personal_pinned_keys TEXT[] NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE asset_display_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  global_pinned_keys TEXT[] NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 0,
  updated_by UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO asset_display_settings(id) VALUES (1);

-- Remember a paused override's origin so resuming it does not widen its scope.
ALTER TABLE asset_borrow_policies ADD COLUMN resume_mode VARCHAR(12);
UPDATE asset_borrow_policies policy SET resume_mode = CASE
  WHEN mode <> 'PAUSED' THEN mode
  WHEN cardinality(allowed_member_types) > 0 OR cardinality(allowed_duty_groups) > 0
    OR cardinality(allowed_position_codes) > 0
    OR EXISTS (SELECT 1 FROM asset_borrow_policy_exceptions exception
      WHERE exception.policy_id = policy.id AND exception.effect = 'ALLOW') THEN 'RESTRICTED'
  -- Older paused variants did not remember whether they overrode their category.
  -- Without any independent scope or exceptions, restore inheritance conservatively.
  WHEN variant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM asset_borrow_policy_exceptions exception
    WHERE exception.policy_id = policy.id) THEN 'INHERIT'
  ELSE 'OPEN' END;
ALTER TABLE asset_borrow_policies ALTER COLUMN resume_mode SET NOT NULL;
ALTER TABLE asset_borrow_policies ALTER COLUMN resume_mode SET DEFAULT 'OPEN';
ALTER TABLE asset_borrow_policies ADD CONSTRAINT asset_policy_resume_mode
  CHECK (resume_mode IN ('OPEN', 'RESTRICTED', 'INHERIT'));
