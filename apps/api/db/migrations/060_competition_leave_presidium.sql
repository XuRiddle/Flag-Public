-- Route pending competition-training leave and cancellation requests at read time.
-- Keep completed approvals and the original assignment records intact.
ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_routing_type_check;
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_routing_type_check
  CHECK (routing_type IN ('SQUAD_CAPTAINS','SABER_BEARERS','SABER_PEERS_OR_COMMAND','LEGACY_RELATION','COMPETITION_PRESIDIUM'));
ALTER TABLE leave_request_approvers DROP CONSTRAINT leave_request_approvers_approver_type_check;
ALTER TABLE leave_request_approvers ADD CONSTRAINT leave_request_approvers_approver_type_check
  CHECK (approver_type IN ('SQUAD_CAPTAIN','SABER_BEARER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR','LEGACY_RELATION','PRESIDIUM'));
ALTER TABLE leave_cancellation_request_approvers DROP CONSTRAINT leave_cancellation_request_approvers_approver_type_check;
ALTER TABLE leave_cancellation_request_approvers ADD CONSTRAINT leave_cancellation_request_approvers_approver_type_check
  CHECK (approver_type IN ('SQUAD_CAPTAIN','SABER_BEARER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR','LEGACY_RELATION','PRESIDIUM'));

CREATE VIEW eligible_presidium_leave_reviewers AS
  SELECT sm.semester_id,u.id AS approver_id,u.display_name
  FROM semester_memberships sm
  JOIN users u ON u.id=sm.user_id AND u.is_active=TRUE AND u.role='admin'
  WHERE sm.is_active=TRUE
    AND (u.account_permanent OR u.left_on IS NULL OR u.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date);

-- A published training can be changed between full-team and competition scope.
-- Resolve the current scope without rewriting pending requests or their snapshots.
CREATE VIEW leave_request_routing_contexts AS
 SELECT lr.id AS leave_request_id,
   CASE WHEN training.target_group_id IS NOT NULL THEN 'COMPETITION_PRESIDIUM'
     WHEN lr.routing_type='COMPETITION_PRESIDIUM' THEN CASE
       WHEN COALESCE(sm.member_type,u.member_type) IN ('reserve_first','reserve_second') THEN 'SQUAD_CAPTAINS'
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
   JOIN training_squads ts ON ts.id=m.squad_id AND ts.status='ACTIVE'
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
     AND ((routing.routing_type IN ('SABER_BEARERS','SABER_PEERS_OR_COMMAND') AND p.position_code='SABER_BEARER'
           AND sm.member_type='formal' AND sm.duty_group='TRAINING')
       OR (routing.routing_type='SABER_PEERS_OR_COMMAND' AND u.role='admin'
           AND p.position_code IN ('CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR')))
  UNION ALL
  SELECT lr.id,reviewer.approver_id,'PRESIDIUM'::varchar FROM leave_requests lr
   JOIN training_sessions training ON training.id=lr.training_session_id AND training.target_group_id IS NOT NULL
   JOIN eligible_presidium_leave_reviewers reviewer ON reviewer.semester_id=lr.semester_id AND reviewer.approver_id<>lr.user_id
 ) candidates ORDER BY leave_request_id,approver_id,approver_type;

CREATE OR REPLACE VIEW eligible_leave_request_approvers AS
 SELECT a.leave_request_id,a.approver_id,a.approver_type FROM leave_request_approvers a
 JOIN leave_requests lr ON lr.id=a.leave_request_id JOIN semesters s ON s.id=lr.semester_id
 JOIN leave_request_routing_contexts routing ON routing.leave_request_id=lr.id
 WHERE lr.status<>'PENDING' OR s.status='CLOSED' OR routing.routing_type='LEGACY_RELATION'
 UNION
 SELECT live.* FROM live_organization_leave_approvers live
 JOIN leave_requests lr ON lr.id=live.leave_request_id JOIN semesters s ON s.id=lr.semester_id
 WHERE lr.status='PENDING' AND s.status<>'CLOSED';

CREATE OR REPLACE VIEW eligible_leave_cancellation_request_approvers AS
 SELECT a.cancellation_request_id,a.approver_id,a.approver_type FROM leave_cancellation_request_approvers a
 JOIN leave_cancellation_requests c ON c.id=a.cancellation_request_id
 JOIN leave_requests lr ON lr.id=c.leave_request_id JOIN semesters s ON s.id=lr.semester_id
 JOIN leave_request_routing_contexts routing ON routing.leave_request_id=lr.id
 WHERE c.status<>'PENDING' OR s.status='CLOSED' OR routing.routing_type='LEGACY_RELATION'
 UNION
 SELECT c.id,live.approver_id,live.approver_type FROM leave_cancellation_requests c
 JOIN live_organization_leave_approvers live ON live.leave_request_id=c.leave_request_id
 JOIN leave_requests lr ON lr.id=c.leave_request_id JOIN semesters s ON s.id=lr.semester_id
 WHERE c.status='PENDING' AND s.status<>'CLOSED';
