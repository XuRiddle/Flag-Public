ALTER TABLE asset_loans
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS asset_loan_due_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id UUID NOT NULL REFERENCES asset_loans(id) ON DELETE CASCADE,
  previous_due_at TIMESTAMPTZ,
  new_due_at TIMESTAMPTZ NOT NULL,
  reason VARCHAR(300) NOT NULL,
  changed_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS asset_loan_due_changes_loan_idx
  ON asset_loan_due_changes(loan_id, created_at DESC);
