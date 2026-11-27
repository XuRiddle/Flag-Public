-- Temporary, semester-scoped permission for all active members or one member.
CREATE TABLE asset_borrow_special_access (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  subject VARCHAR(10) NOT NULL CHECK (subject IN ('ALL', 'USER')),
  user_id UUID REFERENCES users(id),
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_by UUID REFERENCES users(id),
  revoked_at TIMESTAMPTZ,
  CONSTRAINT asset_borrow_special_access_scope_check CHECK (
    (subject = 'ALL' AND user_id IS NULL) OR (subject = 'USER' AND user_id IS NOT NULL)
  ),
  CONSTRAINT asset_borrow_special_access_dates_check CHECK (ends_on >= starts_on)
);

CREATE INDEX asset_borrow_special_access_active_idx
  ON asset_borrow_special_access(semester_id, user_id, starts_on, ends_on)
  WHERE revoked_at IS NULL;
