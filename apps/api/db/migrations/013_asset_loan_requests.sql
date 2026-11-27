CREATE TABLE IF NOT EXISTS asset_loan_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  requester_id UUID NOT NULL REFERENCES users(id),
  approver_id UUID REFERENCES users(id),
  purpose VARCHAR(200) NOT NULL,
  due_at TIMESTAMPTZ,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN (
    'PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'
  )),
  review_note VARCHAR(500),
  reviewed_by UUID REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  loan_id UUID REFERENCES asset_loans(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS asset_loan_request_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES asset_loan_requests(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES asset_variants(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  UNIQUE (request_id, variant_id)
);

CREATE INDEX IF NOT EXISTS asset_loan_requests_requester_idx
  ON asset_loan_requests(requester_id, created_at DESC);

CREATE INDEX IF NOT EXISTS asset_loan_requests_approver_idx
  ON asset_loan_requests(approver_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS asset_loan_requests_status_idx
  ON asset_loan_requests(status, created_at DESC);
