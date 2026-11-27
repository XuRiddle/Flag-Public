DROP INDEX training_sessions_active_identity_unique;
CREATE UNIQUE INDEX training_sessions_active_identity_unique
  ON training_sessions(semester_id, name, session_date)
  WHERE status <> 'CANCELLED' AND training_period <> 'SPECIAL';

-- Preserve legacy records and bind only dates with an unambiguous owner.
UPDATE leave_requests lr SET training_session_id = candidate.id
FROM (SELECT lr.id AS leave_id, MIN(ts.id::text)::uuid AS id
  FROM leave_requests lr JOIN training_sessions ts ON ts.semester_id = lr.semester_id
    AND ts.session_date = lr.training_date AND ts.session_type = 'TRAINING' AND ts.status <> 'CANCELLED'
  WHERE lr.training_session_id IS NULL
  GROUP BY lr.id HAVING COUNT(*) = 1) candidate
WHERE lr.id = candidate.leave_id;

DROP INDEX one_active_leave_per_user_training_date;
CREATE UNIQUE INDEX one_active_leave_per_user_session ON leave_requests(user_id, training_session_id)
  WHERE status <> 'CANCELLED' AND training_session_id IS NOT NULL;
CREATE UNIQUE INDEX one_active_legacy_leave_per_user_date ON leave_requests(user_id, semester_id, training_date)
  WHERE status <> 'CANCELLED' AND training_session_id IS NULL;
