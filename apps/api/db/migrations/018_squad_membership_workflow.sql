-- 第4步：预备役加入、退出分队的可追溯工作流。
-- 加入关系本身继续写入 training_squad_memberships，申请记录永久保留。
CREATE TABLE training_squad_join_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  squad_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_type VARCHAR(20) NOT NULL
    CHECK (request_type IN ('INVITATION', 'APPLICATION')),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED')),
  note VARCHAR(300),
  created_by UUID NOT NULL REFERENCES users(id),
  reviewed_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  CONSTRAINT training_squad_join_request_squad_fk
    FOREIGN KEY (squad_id, semester_id) REFERENCES training_squads(id, semester_id),
  CONSTRAINT training_squad_join_request_review_valid CHECK (
    (status = 'PENDING' AND reviewed_at IS NULL AND reviewed_by IS NULL)
    OR (status <> 'PENDING' AND reviewed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX one_pending_join_request_per_type
  ON training_squad_join_requests(semester_id, squad_id, user_id, request_type)
  WHERE status = 'PENDING';

CREATE INDEX training_squad_join_requests_squad_idx
  ON training_squad_join_requests(squad_id, status, created_at);

CREATE INDEX training_squad_join_requests_user_idx
  ON training_squad_join_requests(user_id, semester_id, status, created_at);

CREATE TABLE training_squad_exit_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id UUID NOT NULL REFERENCES training_squad_memberships(id),
  reason VARCHAR(300) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  created_by UUID NOT NULL REFERENCES users(id),
  reviewed_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  CONSTRAINT training_squad_exit_request_review_valid CHECK (
    (status = 'PENDING' AND reviewed_at IS NULL AND reviewed_by IS NULL)
    OR (status <> 'PENDING' AND reviewed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX one_pending_exit_request_per_membership
  ON training_squad_exit_requests(membership_id)
  WHERE status = 'PENDING';

CREATE INDEX training_squad_exit_requests_status_idx
  ON training_squad_exit_requests(status, created_at);
