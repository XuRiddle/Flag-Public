-- Keep legacy audiences unchanged until an explicit publication displaces a member.
ALTER TABLE training_sessions ADD COLUMN roster_frozen BOOLEAN NOT NULL DEFAULT FALSE;

-- Pending requests follow the destination's current authority after a transfer.
CREATE OR REPLACE VIEW leave_request_routing_contexts AS
 SELECT lr.id AS leave_request_id,
   CASE WHEN training.target_group_id IS NOT NULL OR training.session_type='TASK' THEN 'COMPETITION_PRESIDIUM'
     WHEN COALESCE(sm.member_type,u.member_type) IN ('reserve_first','reserve_second') THEN CASE WHEN EXISTS (
       SELECT 1 FROM training_squad_memberships membership
       JOIN training_squads squad ON squad.id=membership.squad_id AND squad.semester_id=membership.semester_id AND squad.status='ACTIVE'
       WHERE membership.semester_id=lr.semester_id AND membership.user_id=lr.user_id AND membership.ended_at IS NULL
     ) THEN 'SQUAD_CAPTAINS' ELSE 'UNASSIGNED_RESERVE_SABERS' END
     WHEN lr.routing_type IN ('COMPETITION_PRESIDIUM','UNASSIGNED_RESERVE_SABERS') THEN CASE
       WHEN COALESCE(sm.member_type,u.member_type)='formal' THEN CASE WHEN EXISTS (
         SELECT 1 FROM member_position_assignments p WHERE p.semester_id=lr.semester_id AND p.user_id=lr.user_id
           AND p.position_code='SABER_BEARER' AND p.ended_at IS NULL
       ) THEN 'SABER_PEERS_OR_COMMAND' ELSE 'SABER_BEARERS' END
       ELSE 'LEGACY_RELATION' END
     ELSE lr.routing_type END AS routing_type
 FROM leave_requests lr JOIN users u ON u.id=lr.user_id
 LEFT JOIN training_sessions training ON training.id=lr.training_session_id
 LEFT JOIN semester_memberships sm ON sm.semester_id=lr.semester_id AND sm.user_id=lr.user_id;

CREATE OR REPLACE VIEW live_organization_leave_approvers AS
 SELECT DISTINCT ON (leave_request_id,approver_id) leave_request_id,approver_id,approver_type FROM (
  SELECT lr.id AS leave_request_id,c.user_id AS approver_id,'SQUAD_CAPTAIN'::varchar AS approver_type
   FROM leave_requests lr
   JOIN leave_request_routing_contexts routing ON routing.leave_request_id=lr.id
   JOIN training_squad_memberships m ON m.user_id=lr.user_id AND m.semester_id=lr.semester_id AND m.ended_at IS NULL
   JOIN training_squads ts ON ts.id=m.squad_id AND ts.semester_id=m.semester_id AND ts.status='ACTIVE'
   JOIN eligible_training_squad_captains c ON c.squad_id=ts.id AND c.ended_at IS NULL AND c.user_id<>lr.user_id
   WHERE routing.routing_type='SQUAD_CAPTAINS'
  UNION ALL
  SELECT lr.id,p.user_id,p.position_code FROM leave_requests lr
   JOIN leave_request_routing_contexts routing ON routing.leave_request_id=lr.id
   JOIN member_position_assignments p ON p.semester_id=lr.semester_id AND p.ended_at IS NULL AND p.user_id<>lr.user_id
   JOIN organization_positions op ON op.code=p.position_code AND op.is_active=TRUE
   JOIN users u ON u.id=p.user_id AND u.is_active=TRUE
   JOIN semester_memberships sm ON sm.semester_id=p.semester_id AND sm.user_id=p.user_id AND sm.is_active=TRUE
   WHERE (u.account_permanent OR u.left_on IS NULL OR u.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
     AND ((routing.routing_type IN ('SABER_BEARERS','SABER_PEERS_OR_COMMAND','UNASSIGNED_RESERVE_SABERS') AND p.position_code='SABER_BEARER'
           AND sm.member_type='formal' AND sm.duty_group='TRAINING')
       OR (routing.routing_type='SABER_PEERS_OR_COMMAND' AND u.role='admin'
           AND p.position_code IN ('CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR')))
  UNION ALL
  SELECT lr.id,reviewer.approver_id,'PRESIDIUM'::varchar FROM leave_requests lr
   JOIN training_sessions training ON training.id=lr.training_session_id
     AND (training.target_group_id IS NOT NULL OR training.session_type='TASK')
   JOIN eligible_presidium_leave_reviewers reviewer ON reviewer.semester_id=lr.semester_id AND reviewer.approver_id<>lr.user_id
 ) candidates ORDER BY leave_request_id,approver_id,approver_type;

-- A moved leave changes both rosters, including tasks that now own a request.
CREATE OR REPLACE FUNCTION bump_leave_session_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE training_sessions SET revision = revision + 1
    WHERE id IN (OLD.training_session_id, NEW.training_session_id)
      OR (session_type='TRAINING'
        AND COALESCE(NEW.training_session_id, OLD.training_session_id) IS NULL
        AND semester_id=COALESCE(NEW.semester_id, OLD.semester_id)
        AND session_date=COALESCE(NEW.training_date, OLD.training_date));
  RETURN NULL;
END $$;
