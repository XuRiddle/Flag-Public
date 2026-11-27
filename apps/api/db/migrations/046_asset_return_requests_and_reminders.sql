CREATE TABLE asset_loan_return_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id UUID NOT NULL REFERENCES asset_loans(id),
  requester_id UUID NOT NULL REFERENCES users(id),
  note VARCHAR(500),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN
    ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED', 'SUPERSEDED')),
  review_note VARCHAR(500),
  reviewed_by UUID REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  completed_by UUID REFERENCES users(id),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE asset_loan_return_request_items (
  request_id UUID NOT NULL REFERENCES asset_loan_return_requests(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES asset_variants(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (request_id, variant_id)
);

CREATE UNIQUE INDEX asset_loan_one_active_return_request
  ON asset_loan_return_requests(loan_id)
  WHERE status IN ('PENDING', 'APPROVED');
CREATE INDEX asset_loan_return_requests_status_idx
  ON asset_loan_return_requests(status, created_at DESC);

CREATE TABLE asset_loan_reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id UUID NOT NULL REFERENCES asset_loans(id),
  borrower_id UUID NOT NULL REFERENCES users(id),
  sent_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX asset_loan_reminders_borrower_idx
  ON asset_loan_reminders(borrower_id, created_at DESC);
