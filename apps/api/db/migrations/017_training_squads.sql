-- 分队基础结构：一个分队可有多名地位相等的分队长。
-- 预备役成员关系表在本阶段先建立约束，邀请、申请、退出流程将在下一阶段启用。

CREATE TABLE training_squads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  trainee_squadron_id UUID NOT NULL REFERENCES squadrons(id),
  name VARCHAR(100) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (semester_id, name),
  UNIQUE (id, semester_id)
);

CREATE INDEX training_squads_semester_idx
  ON training_squads(semester_id, status);

CREATE TABLE training_squad_captains (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  squad_id UUID NOT NULL REFERENCES training_squads(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by UUID REFERENCES users(id),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  ended_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT training_squad_captain_dates_valid CHECK (ended_at IS NULL OR ended_at >= assigned_at)
);

CREATE UNIQUE INDEX one_active_captain_assignment
  ON training_squad_captains(squad_id, user_id)
  WHERE ended_at IS NULL;

CREATE INDEX training_squad_captains_user_idx
  ON training_squad_captains(user_id, ended_at);

CREATE TABLE training_squad_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  squad_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source VARCHAR(20) NOT NULL DEFAULT 'ADMIN'
    CHECK (source IN ('ADMIN', 'INVITATION', 'APPLICATION')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  ended_by UUID REFERENCES users(id),
  end_reason VARCHAR(300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT training_squad_membership_squad_fk
    FOREIGN KEY (squad_id, semester_id) REFERENCES training_squads(id, semester_id),
  CONSTRAINT training_squad_membership_dates_valid CHECK (ended_at IS NULL OR ended_at >= joined_at)
);

-- 核心业务限制：同一名预备役在同一学期只能存在一个有效分队归属。
CREATE UNIQUE INDEX one_active_training_squad_per_semester
  ON training_squad_memberships(semester_id, user_id)
  WHERE ended_at IS NULL;

CREATE INDEX training_squad_memberships_squad_idx
  ON training_squad_memberships(squad_id, ended_at);

