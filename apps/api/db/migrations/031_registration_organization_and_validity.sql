-- Additive upgrade: preserve accounts, credentials, raw applications and closed semester records.
ALTER TABLE users ADD COLUMN account_permanent BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE semester_memberships DROP CONSTRAINT semester_memberships_duty_group_check;
ALTER TABLE semester_memberships ADD CONSTRAINT semester_memberships_duty_group_check
  CHECK (duty_group IS NULL OR duty_group IN ('TRAINING','LOGISTICS','PUBLICITY','PRESIDIUM'));
ALTER TABLE registration_applications DROP CONSTRAINT registration_applications_duty_group_check;
ALTER TABLE registration_applications ADD CONSTRAINT registration_applications_duty_group_check
  CHECK (duty_group IS NULL OR duty_group IN ('TRAINING','LOGISTICS','PUBLICITY','PRESIDIUM'));
DO $$ DECLARE constraint_name text; BEGIN
  FOR constraint_name IN SELECT conname FROM pg_constraint
    WHERE conrelid='registration_applications'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%position_codes%'
  LOOP EXECUTE format('ALTER TABLE registration_applications DROP CONSTRAINT %I', constraint_name); END LOOP;
END $$;
ALTER TABLE registration_applications ADD CONSTRAINT registration_applications_positions_check
  CHECK (position_codes <@ ARRAY['SQUAD_CAPTAIN','SABER_BEARER','LOGISTICS_LEAD','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR']::varchar[]);

INSERT INTO organization_positions(code,name,description,sort_order) VALUES
 ('SQUAD_CAPTAIN','分队长','训练组正式役职务；可先任命职务，之后分配管理的分队',5),
 ('SECRETARY_GENERAL','秘书长','主席团职务；主管后勤组，具有全队管理员权限',50),
 ('POLITICAL_COMMISSAR','政委','主席团职务；主管活动宣教组，具有全队管理员权限',60)
ON CONFLICT (code) DO NOTHING;
UPDATE organization_positions SET description='主席团职务；主管训练组，具有全队管理员权限' WHERE code='COACH';

-- Only confirmed registration appointments prove squad-captain qualification.
-- A legacy squad association alone must never grant a new position.
INSERT INTO member_position_assignments(semester_id,user_id,position_code,assigned_by)
 SELECT DISTINCT sm.semester_id,r.approved_user_id,'SQUAD_CAPTAIN',r.reviewed_by
 FROM registration_applications r
 JOIN semester_memberships sm ON sm.user_id=r.approved_user_id
 JOIN semesters s ON s.id=sm.semester_id AND s.is_active=TRUE
 WHERE r.status='APPROVED' AND r.approved_profile->'positionCodes' ? 'SQUAD_CAPTAIN'
   AND sm.member_type='formal' AND sm.duty_group='TRAINING' AND sm.is_active=TRUE
ON CONFLICT DO NOTHING;
UPDATE semester_memberships sm SET duty_group='PRESIDIUM'
 FROM semesters s WHERE s.id=sm.semester_id AND s.is_active=TRUE AND sm.org_unit='主席团';

-- Read-time eligibility is shared by every squad permission and routing query.
CREATE VIEW eligible_training_squad_captains AS
 SELECT tsc.* FROM training_squad_captains tsc
 JOIN training_squads ts ON ts.id=tsc.squad_id
 JOIN users u ON u.id=tsc.user_id AND u.is_active=TRUE
 JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=ts.semester_id AND sm.is_active=TRUE
 WHERE sm.member_type='formal' AND sm.duty_group='TRAINING'
   AND (u.account_permanent OR u.left_on IS NULL OR u.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
   AND EXISTS (SELECT 1 FROM member_position_assignments p
     JOIN organization_positions op ON op.code=p.position_code AND op.is_active=TRUE
     WHERE p.user_id=u.id AND p.semester_id=sm.semester_id AND p.ended_at IS NULL
       AND p.position_code IN ('SQUAD_CAPTAIN','SABER_BEARER'));


ALTER TABLE leave_request_approvers DROP CONSTRAINT leave_request_approvers_approver_type_check;
ALTER TABLE leave_request_approvers ADD CONSTRAINT leave_request_approvers_approver_type_check
 CHECK (approver_type IN ('SQUAD_CAPTAIN','SABER_BEARER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR','LEGACY_RELATION'));
ALTER TABLE leave_cancellation_request_approvers DROP CONSTRAINT leave_cancellation_request_approvers_approver_type_check;
ALTER TABLE leave_cancellation_request_approvers ADD CONSTRAINT leave_cancellation_request_approvers_approver_type_check
 CHECK (approver_type IN ('SQUAD_CAPTAIN','SABER_BEARER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR','LEGACY_RELATION'));

-- Pending work follows current appointments. Finished records retain their original approvers.
CREATE VIEW live_organization_leave_approvers AS
 SELECT DISTINCT ON (leave_request_id,approver_id) leave_request_id,approver_id,approver_type FROM (
  SELECT lr.id AS leave_request_id,c.user_id AS approver_id,'SQUAD_CAPTAIN'::varchar AS approver_type
   FROM leave_requests lr
   JOIN training_squad_memberships m ON m.user_id=lr.user_id AND m.semester_id=lr.semester_id AND m.ended_at IS NULL
   JOIN training_squads ts ON ts.id=m.squad_id AND ts.status='ACTIVE'
   JOIN eligible_training_squad_captains c ON c.squad_id=ts.id AND c.ended_at IS NULL AND c.user_id<>lr.user_id
   WHERE lr.routing_type='SQUAD_CAPTAINS'
  UNION ALL
  SELECT lr.id,p.user_id,p.position_code FROM leave_requests lr
   JOIN member_position_assignments p ON p.semester_id=lr.semester_id AND p.ended_at IS NULL AND p.user_id<>lr.user_id
   JOIN organization_positions op ON op.code=p.position_code AND op.is_active=TRUE
   JOIN users u ON u.id=p.user_id AND u.is_active=TRUE
   JOIN semester_memberships sm ON sm.semester_id=p.semester_id AND sm.user_id=p.user_id AND sm.is_active=TRUE
   WHERE (u.account_permanent OR u.left_on IS NULL OR u.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
     AND ((lr.routing_type IN ('SABER_BEARERS','SABER_PEERS_OR_COMMAND') AND p.position_code='SABER_BEARER'
           AND sm.member_type='formal' AND sm.duty_group='TRAINING')
       OR (lr.routing_type='SABER_PEERS_OR_COMMAND' AND u.role='admin'
           AND p.position_code IN ('CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR')))
 ) candidates ORDER BY leave_request_id,approver_id,approver_type;

CREATE VIEW eligible_leave_request_approvers AS
 SELECT a.leave_request_id,a.approver_id,a.approver_type FROM leave_request_approvers a
 JOIN leave_requests lr ON lr.id=a.leave_request_id JOIN semesters s ON s.id=lr.semester_id
 WHERE lr.status<>'PENDING' OR s.status='CLOSED' OR lr.routing_type='LEGACY_RELATION'
 UNION
 SELECT live.* FROM live_organization_leave_approvers live
 JOIN leave_requests lr ON lr.id=live.leave_request_id JOIN semesters s ON s.id=lr.semester_id
 WHERE lr.status='PENDING' AND s.status<>'CLOSED';

CREATE VIEW eligible_leave_cancellation_request_approvers AS
 SELECT a.cancellation_request_id,a.approver_id,a.approver_type FROM leave_cancellation_request_approvers a
 JOIN leave_cancellation_requests c ON c.id=a.cancellation_request_id
 JOIN leave_requests lr ON lr.id=c.leave_request_id JOIN semesters s ON s.id=lr.semester_id
 WHERE c.status<>'PENDING' OR s.status='CLOSED' OR lr.routing_type='LEGACY_RELATION'
 UNION
 SELECT c.id,live.approver_id,live.approver_type FROM leave_cancellation_requests c
 JOIN live_organization_leave_approvers live ON live.leave_request_id=c.leave_request_id
 JOIN leave_requests lr ON lr.id=c.leave_request_id JOIN semesters s ON s.id=lr.semester_id
 WHERE c.status='PENDING' AND s.status<>'CLOSED';
