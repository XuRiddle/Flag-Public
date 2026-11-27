-- Competition groups are independent of permanent squadrons and reserve squads.
CREATE TABLE competition_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  name VARCHAR(100) NOT NULL,
  description VARCHAR(300) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  revision INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (semester_id, name),
  UNIQUE (id, semester_id)
);

CREATE TABLE competition_group_members (
  group_id UUID NOT NULL REFERENCES competition_groups(id),
  user_id UUID NOT NULL REFERENCES users(id),
  added_by UUID REFERENCES users(id),
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX competition_group_members_user_idx ON competition_group_members(user_id, group_id);

ALTER TABLE training_sessions
  ADD COLUMN target_group_id UUID,
  ADD COLUMN target_group_name VARCHAR(100),
  ADD CONSTRAINT training_sessions_competition_group_fk
    FOREIGN KEY (target_group_id, semester_id) REFERENCES competition_groups(id, semester_id),
  ADD CONSTRAINT training_sessions_competition_group_scope
    CHECK (target_group_id IS NULL OR (session_type = 'TRAINING' AND training_period = 'SPECIAL'
      AND target_squadron_id IS NULL AND target_group_name IS NOT NULL));

-- A published roster remains independent of subsequent edits to group membership.
CREATE TABLE training_session_participants (
  session_id UUID NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id),
  PRIMARY KEY (session_id, user_id)
);
CREATE INDEX training_session_participants_user_idx ON training_session_participants(user_id, session_id);
CREATE UNIQUE INDEX training_sessions_group_time_unique
  ON training_sessions(target_group_id, scheduled_at)
  WHERE target_group_id IS NOT NULL AND status <> 'CANCELLED';
