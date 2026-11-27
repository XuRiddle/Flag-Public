-- A date-only legacy leave must have one owner before moving its deduction.
-- Refuse ambiguous data rather than copy one deduction onto several sessions.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM leave_requests lr JOIN semesters s ON s.id = lr.semester_id
    WHERE s.status IN ('ACTIVE', 'REVIEW') AND lr.status = 'APPROVED' AND lr.training_session_id IS NULL
      AND (SELECT COUNT(*) FROM training_sessions ts WHERE ts.semester_id = lr.semester_id
        AND ts.session_date = lr.training_date AND ts.session_type = 'TRAINING' AND ts.status <> 'CANCELLED') > 1
  ) THEN
    RAISE EXCEPTION '存在同日多场、归属不明确的旧版已批准请假；请先明确 training_session_id 后重试迁移';
  END IF;
END $$;

ALTER TABLE training_sessions ADD COLUMN finalized_at TIMESTAMPTZ;
ALTER TABLE training_sessions ADD COLUMN finalized_by UUID REFERENCES users(id);
ALTER TABLE training_sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_finalized_check
  CHECK (finalized_at IS NULL OR status = 'CLOSED');

ALTER TABLE attendance_records ADD COLUMN score_points NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (score_points <= 0);
ALTER TABLE attendance_records ADD COLUMN policy_version VARCHAR(40) NOT NULL DEFAULT '2025-10-30';
ALTER TABLE attendance_records ADD COLUMN notified_at TIMESTAMPTZ;
ALTER TABLE attendance_records DROP CONSTRAINT attendance_records_status_check;
ALTER TABLE attendance_records ADD CONSTRAINT attendance_records_status_check CHECK (status IN (
  'PRESENT', 'LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK', 'EXPLAINED_LATE',
  'UNEXCUSED_LATE', 'ABSENT', 'EARLY_LEAVE', 'TASK_LATE', 'TASK_MISSED_DUE_TO_LATE'
));
ALTER TABLE leave_cancellation_requests DROP CONSTRAINT leave_cancellation_requests_status_check;
ALTER TABLE leave_cancellation_requests ADD CONSTRAINT leave_cancellation_requests_status_check
  CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'));

-- Archived semesters keep their original financial snapshots. Only editable
-- semesters move from immediate posting to pending session deductions.
UPDATE training_sessions ts SET finalized_at = COALESCE(s.closed_at, ts.updated_at), status = 'CLOSED'
FROM semesters s WHERE s.id = ts.semester_id AND s.status = 'CLOSED' AND ts.status <> 'CANCELLED';

UPDATE attendance_records ar SET score_points = COALESCE((
  SELECT SUM(e.points) FROM score_events e WHERE e.points < 0
    AND NOT EXISTS (SELECT 1 FROM score_events r WHERE r.reversed_event_id = e.id)
    AND ((e.source_type = 'attendance_record' AND e.source_id = ar.id) OR
      (e.source_type = 'leave_request' AND EXISTS (SELECT 1 FROM leave_requests lr
        WHERE lr.id = e.source_id AND lr.user_id = ar.user_id AND
        (lr.training_session_id = ts.id OR (lr.training_session_id IS NULL AND lr.semester_id = ts.semester_id
          AND lr.training_date = ts.session_date AND ts.session_type = 'TRAINING')))))
), 0)
FROM training_sessions ts WHERE ts.id = ar.session_id AND ts.finalized_at IS NOT NULL;

INSERT INTO attendance_records(session_id, user_id, status, notes, recorded_by)
SELECT ts.id, lr.user_id, 'LEAVE_APPROVED', '请假审批自动同步', COALESCE(lr.reviewed_by, ts.created_by, lr.user_id)
FROM leave_requests lr JOIN training_sessions ts ON ts.semester_id = lr.semester_id
  AND ts.session_type = 'TRAINING' AND ts.status <> 'CANCELLED'
  AND (lr.training_session_id = ts.id OR (lr.training_session_id IS NULL AND lr.training_date = ts.session_date))
JOIN semesters s ON s.id = ts.semester_id AND s.status IN ('ACTIVE', 'REVIEW')
WHERE lr.status = 'APPROVED'
ON CONFLICT (session_id, user_id) DO NOTHING;

-- Old manual use of LEAVE_APPROVED had no corresponding leave application.
UPDATE attendance_records ar SET status = 'LEAVE_PERSONAL'
FROM training_sessions ts JOIN semesters s ON s.id = ts.semester_id
WHERE ar.session_id = ts.id AND ts.session_type = 'TRAINING' AND ts.status <> 'CANCELLED'
  AND s.status IN ('ACTIVE', 'REVIEW') AND ar.status = 'LEAVE_APPROVED'
  AND NOT EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.user_id = ar.user_id AND lr.status = 'APPROVED'
    AND (lr.training_session_id = ts.id OR (lr.training_session_id IS NULL AND lr.semester_id = ts.semester_id AND lr.training_date = ts.session_date)));

WITH values_to_migrate AS (
  SELECT ar.id, ar.status, e.points AS original_points, e.policy_version AS original_version,
    COALESCE(lr.leave_rule_snapshot, ts.leave_rule_snapshot) AS rule,
    lr.leave_type, ts.training_period, COALESCE(sm.member_type, u.member_type) LIKE 'reserve_%' AS reserve,
    p.config, p.version
  FROM attendance_records ar JOIN training_sessions ts ON ts.id = ar.session_id
  JOIN semesters s ON s.id = ts.semester_id AND s.status IN ('ACTIVE', 'REVIEW')
  JOIN users u ON u.id = ar.user_id
  LEFT JOIN semester_memberships sm ON sm.semester_id = s.id AND sm.user_id = ar.user_id
  LEFT JOIN LATERAL (SELECT lr.* FROM leave_requests lr WHERE lr.user_id = ar.user_id AND lr.status = 'APPROVED'
    AND (lr.training_session_id = ts.id OR (lr.training_session_id IS NULL AND lr.semester_id = ts.semester_id AND lr.training_date = ts.session_date))
    ORDER BY lr.updated_at DESC LIMIT 1) lr ON ts.session_type = 'TRAINING'
  LEFT JOIN LATERAL (SELECT e.* FROM score_events e WHERE
    ((e.source_type = 'attendance_record' AND e.source_id = ar.id)
      OR (e.source_type = 'leave_request' AND e.source_id = lr.id))
    AND e.reversed_event_id IS NULL AND NOT EXISTS (SELECT 1 FROM score_events r WHERE r.reversed_event_id = e.id)
    ORDER BY e.created_at DESC LIMIT 1) e ON TRUE
  LEFT JOIN LATERAL (SELECT config, version FROM semester_scoring_policies WHERE semester_id = s.id ORDER BY created_at DESC, id DESC LIMIT 1) p ON TRUE
  WHERE ts.status <> 'CANCELLED'
), amounts AS (
  SELECT *, CASE WHEN reserve THEN 'reserve' ELSE 'other' END AS identity_key,
    CASE WHEN status = 'LEAVE_SICK' OR (status = 'LEAVE_APPROVED' AND leave_type = 'SICK') THEN 'SICK_LEAVE'
      WHEN status IN ('LEAVE_APPROVED','LEAVE_PERSONAL') THEN CASE WHEN training_period = 'WEEKEND' THEN 'WEEKEND_LEAVE' ELSE 'WEEKDAY_LEAVE' END
      ELSE status END AS penalty_key
  FROM values_to_migrate
)
UPDATE attendance_records ar SET score_points = COALESCE(a.original_points,
  CASE WHEN a.status = 'PRESENT' THEN 0 ELSE -COALESCE(
    CASE WHEN a.status IN ('LEAVE_APPROVED','LEAVE_PERSONAL','LEAVE_SICK')
      THEN (a.rule -> CASE WHEN a.penalty_key = 'SICK_LEAVE' THEN 'sickPenalty' ELSE 'penalty' END ->> a.identity_key)::numeric END,
    (a.config -> 'penalties' -> a.penalty_key ->> a.identity_key)::numeric,
    CASE a.penalty_key WHEN 'WEEKDAY_LEAVE' THEN CASE WHEN a.reserve THEN 4 ELSE 3 END
      WHEN 'WEEKEND_LEAVE' THEN CASE WHEN a.reserve THEN 6 ELSE 3 END
      WHEN 'EXPLAINED_LATE' THEN CASE WHEN a.reserve THEN 2 ELSE 1.5 END
      WHEN 'UNEXCUSED_LATE' THEN CASE WHEN a.reserve THEN 6 ELSE 3 END
      WHEN 'ABSENT' THEN CASE WHEN a.reserve THEN 10 ELSE 6 END
      WHEN 'TASK_LATE' THEN CASE WHEN a.reserve THEN 4 ELSE 3 END
      WHEN 'TASK_MISSED_DUE_TO_LATE' THEN CASE WHEN a.reserve THEN 10 ELSE 6 END ELSE 0 END) END),
  policy_version = COALESCE(a.original_version, a.rule->>'version', a.version, '2025-10-30'),
  notified_at = CASE WHEN a.status <> 'PRESENT' THEN NOW() ELSE NULL END
FROM amounts a WHERE ar.id = a.id;

INSERT INTO score_events(user_id, semester_id, source_type, source_id, event_type, points,
  description, policy_version, occurred_on, created_by, reversed_event_id)
SELECT e.user_id, e.semester_id, 'settlement_migration', e.source_id, 'SETTLEMENT_REVERSAL', -e.points,
  '切换为场次封账计分：原扣分转为预扣分', e.policy_version, e.occurred_on, e.created_by, e.id
FROM score_events e JOIN semesters s ON s.id = e.semester_id AND s.status IN ('ACTIVE','REVIEW')
WHERE e.points < 0 AND e.reversed_event_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM score_events r WHERE r.reversed_event_id = e.id)
  AND EXISTS (SELECT 1 FROM attendance_records ar JOIN training_sessions ts ON ts.id = ar.session_id
    WHERE ts.status <> 'CANCELLED' AND ts.semester_id = e.semester_id AND ar.user_id = e.user_id
    AND ((e.source_type = 'attendance_record' AND e.source_id = ar.id)
      OR (e.source_type = 'leave_request' AND EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.id = e.source_id
        AND (lr.training_session_id = ts.id OR (lr.training_session_id IS NULL AND lr.training_date = ts.session_date AND ts.session_type = 'TRAINING'))))));
UPDATE attendance_records ar SET score_event_id = NULL FROM training_sessions ts
JOIN semesters s ON s.id = ts.semester_id AND s.status IN ('ACTIVE','REVIEW')
WHERE ts.id = ar.session_id AND ts.status <> 'CANCELLED';

-- A revision changes on every dependent write, including leave decisions in a
-- different browser. Sealing a stale attendance page must fail rather than overwrite it.
CREATE FUNCTION bump_attendance_session_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE training_sessions SET revision = revision + 1 WHERE id = COALESCE(NEW.session_id, OLD.session_id);
  RETURN NULL;
END $$;
CREATE TRIGGER attendance_session_revision AFTER INSERT OR UPDATE OR DELETE ON attendance_records
  FOR EACH ROW EXECUTE FUNCTION bump_attendance_session_revision();
CREATE FUNCTION bump_leave_session_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE training_sessions SET revision = revision + 1 WHERE session_type = 'TRAINING'
    AND (id = COALESCE(NEW.training_session_id, OLD.training_session_id) OR
      (COALESCE(NEW.training_session_id, OLD.training_session_id) IS NULL
        AND semester_id = COALESCE(NEW.semester_id, OLD.semester_id)
        AND session_date = COALESCE(NEW.training_date, OLD.training_date)));
  RETURN NULL;
END $$;
CREATE TRIGGER leave_session_revision AFTER INSERT OR UPDATE OR DELETE ON leave_requests
  FOR EACH ROW EXECUTE FUNCTION bump_leave_session_revision();
