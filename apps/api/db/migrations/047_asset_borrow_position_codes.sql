-- Existing policies keep their eligibility; position rules are opt-in.
ALTER TABLE asset_borrow_policies
  ADD COLUMN allowed_position_codes VARCHAR(40)[] NOT NULL DEFAULT '{}';
