-- Backfill the existing organization authorization when the API applies migrations.
-- Rehearse this migration on an isolated restore before applying it to production.
INSERT INTO capability_catalog(code,name,description) VALUES
 ('leave.review.unassigned_reserve','审批未入分队预备役请假','按职务范围审批尚未加入分队的预备役请假'),
 ('leave.review.competition','审批比赛训练与任务请假','按职务范围审批比赛训练或任务请假'),
 ('asset.non_uniform.return_issued','归还本人经办非礼服物资','仅登记由本人经办出借的非礼服物资归还') ON CONFLICT(code) DO NOTHING;
INSERT INTO role_capabilities(role,capability_code) VALUES ('admin','leave.review.competition') ON CONFLICT DO NOTHING;
INSERT INTO organization_positions(code,name,description,sort_order,department_id,is_builtin)
SELECT item.code,item.name,item.description,item.sort_order,department.id,TRUE
FROM (VALUES
 ('TEAM_ADMIN','队务管理员（原管理员）','旧管理员账号迁入的全队队务授权，可编辑、停用或结束任职',1,'TEAM'),
 ('LEGACY_LEADER','原审批负责人','旧版账号已有权限的兼容来源',2,'TEAM'),
 ('TRAINING_MEMBER','训练组组员','原训练组正式役的基础分队查看资格',7,'TRAINING')
) item(code,name,description,sort_order,department_code)
JOIN organization_departments department ON department.code=item.department_code ON CONFLICT(code) DO NOTHING;
INSERT INTO organization_position_grants(position_code,capability_code,scope_type)
SELECT position.code,permission.capability_code,'GLOBAL'
FROM organization_positions position JOIN role_capabilities permission ON permission.role='admin'
WHERE position.code IN ('TEAM_ADMIN','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR')
 AND permission.capability_code NOT IN ('audit.read','business.snapshot.export') ON CONFLICT DO NOTHING;
INSERT INTO organization_position_grants(position_code,capability_code,scope_type)
SELECT 'LEGACY_LEADER',capability_code,'GLOBAL' FROM role_capabilities WHERE role='leader'
 AND capability_code NOT IN ('audit.read','business.snapshot.export') ON CONFLICT DO NOTHING;
INSERT INTO organization_position_grants(position_code,capability_code,scope_type) VALUES
 ('TRAINING_MEMBER','organization.squad.read.managed','SELF'),
 ('SQUAD_CAPTAIN','organization.squad.read.managed','ASSIGNED_SQUADS'),
 ('SQUAD_CAPTAIN','organization.squad.manage','ASSIGNED_SQUADS'),
 ('SQUAD_CAPTAIN','leave.review.squad','ASSIGNED_SQUADS'),
 ('SQUAD_CAPTAIN','leave.read.managed','ASSIGNED_SQUADS'),
 ('SQUAD_CAPTAIN','score.workspace.read.squad','ASSIGNED_SQUADS'),
 ('SQUAD_CAPTAIN','score.deduct','ASSIGNED_SQUADS'),
 ('SABER_BEARER','organization.squad.read.managed','GLOBAL'),
 ('SABER_BEARER','organization.squad.manage','GLOBAL'),
 ('SABER_BEARER','organization.squad.configure.all','GLOBAL'),
 ('SABER_BEARER','leave.review.formal','GLOBAL'),
 ('SABER_BEARER','leave.review.squad','ASSIGNED_SQUADS'),
 ('SABER_BEARER','leave.review.unassigned_reserve','GLOBAL'),
 ('SABER_BEARER','leave.read.managed','GLOBAL'),
 ('SABER_BEARER','attendance.read.managed','GLOBAL'),
 ('SABER_BEARER','attendance.manage','GLOBAL'),
 ('SABER_BEARER','score.workspace.read','GLOBAL'),
 ('SABER_BEARER','score.deduct','DEPARTMENT'),
 ('SABER_BEARER','asset.uniform.self_dispatch','GLOBAL'),
 ('LOGISTICS_LEAD','asset.catalog.manage','GLOBAL'),
 ('LOGISTICS_LEAD','asset.stock.manage','GLOBAL'),
 ('LOGISTICS_LEAD','asset.uniform.dispatch','GLOBAL'),
 ('LOGISTICS_LEAD','asset.uniform.self_dispatch','GLOBAL'),
 ('LOGISTICS_LEAD','asset.loan.return.manage','GLOBAL'),
 ('LOGISTICS_LEAD','score.deduct','DEPARTMENT') ON CONFLICT DO NOTHING;
INSERT INTO organization_position_grants(position_code,capability_code,scope_type)
SELECT position.code,permission.code,'GLOBAL' FROM organization_positions position
CROSS JOIN (VALUES('asset.category.review'),('asset.uniform.review'),('asset.loan.read.managed'),
 ('asset.non_uniform.issue'),('asset.non_uniform.consume'),('asset.note.manage')) permission(code)
WHERE position.code IN ('LOGISTICS_LEAD','LOGISTICS_MEMBER') ON CONFLICT DO NOTHING;
INSERT INTO organization_position_grants(position_code,capability_code,scope_type)
SELECT position.code,permission.code,'GLOBAL' FROM organization_positions position
CROSS JOIN (VALUES('asset.non_uniform.issue'),('asset.non_uniform.consume'),('asset.non_uniform.return_issued')) permission(code)
WHERE position.code IN ('PUBLICITY_LEAD','PUBLICITY_MEMBER') ON CONFLICT DO NOTHING;
-- Existing malformed appointments must not turn into newly powerful grants.
-- Keep their identity/history; an authorized end-and-reappoint confirms authority.
ALTER TABLE member_position_assignments ADD COLUMN authority_confirmed BOOLEAN NOT NULL DEFAULT TRUE;
UPDATE member_position_assignments assignment SET authority_confirmed=FALSE
FROM users account WHERE account.id=assignment.user_id AND assignment.ended_at IS NULL
 AND (assignment.semester_id IS NULL OR EXISTS(SELECT 1 FROM semesters semester WHERE semester.id=assignment.semester_id AND semester.is_active))
 AND ((assignment.position_code IN ('CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR') AND account.role<>'admin')
  OR (assignment.position_code IN ('SQUAD_CAPTAIN','SABER_BEARER','LOGISTICS_LEAD','LOGISTICS_MEMBER','PUBLICITY_LEAD','PUBLICITY_MEMBER')
   AND NOT EXISTS(SELECT 1 FROM semester_memberships membership WHERE membership.user_id=assignment.user_id
    AND membership.semester_id=assignment.semester_id AND membership.is_active AND membership.member_type='formal'
    AND membership.duty_group=CASE WHEN assignment.position_code IN ('SQUAD_CAPTAIN','SABER_BEARER') THEN 'TRAINING'
      WHEN assignment.position_code IN ('LOGISTICS_LEAD','LOGISTICS_MEMBER') THEN 'LOGISTICS' ELSE 'PUBLICITY' END)));
-- Permanent compatibility appointments keep management available with no active semester.
INSERT INTO member_position_assignments(semester_id,user_id,position_code)
SELECT NULL,id,CASE role WHEN 'admin' THEN 'TEAM_ADMIN' ELSE 'LEGACY_LEADER' END
FROM users WHERE role IN ('admin','leader') ON CONFLICT DO NOTHING;
INSERT INTO member_position_assignments(semester_id,user_id,position_code)
SELECT membership.semester_id,membership.user_id,
 CASE membership.duty_group WHEN 'TRAINING' THEN 'TRAINING_MEMBER'
   WHEN 'LOGISTICS' THEN 'LOGISTICS_MEMBER' ELSE 'PUBLICITY_MEMBER' END
FROM semester_memberships membership JOIN semesters semester ON semester.id=membership.semester_id AND semester.is_active
JOIN users account ON account.id=membership.user_id AND account.role<>'observer'
WHERE membership.is_active AND membership.member_type='formal'
 AND membership.duty_group IN ('TRAINING','LOGISTICS','PUBLICITY')
 AND NOT EXISTS(SELECT 1 FROM member_position_assignments existing
   WHERE existing.user_id=membership.user_id AND existing.semester_id=membership.semester_id AND existing.ended_at IS NULL
    AND ((membership.duty_group='TRAINING' AND existing.position_code IN ('SQUAD_CAPTAIN','SABER_BEARER','TRAINING_MEMBER'))
      OR (membership.duty_group='LOGISTICS' AND existing.position_code IN ('LOGISTICS_LEAD','LOGISTICS_MEMBER'))
      OR (membership.duty_group='PUBLICITY' AND existing.position_code IN ('PUBLICITY_LEAD','PUBLICITY_MEMBER')))) ON CONFLICT DO NOTHING;
-- The old deduction policy also treated ungrouped training/reserve labels as
-- TRAINING. Preserve that existing scope with a secondary affiliation.
INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary,started_at)
SELECT membership.semester_id,membership.user_id,training.id,FALSE,membership.created_at
FROM semester_memberships membership
JOIN semesters semester ON semester.id=membership.semester_id AND semester.is_active
JOIN users account ON account.id=membership.user_id AND account.is_active AND account.role<>'observer'
JOIN member_department_memberships primary_department ON primary_department.semester_id=membership.semester_id
 AND primary_department.user_id=membership.user_id AND primary_department.is_primary AND primary_department.ended_at IS NULL
JOIN organization_departments root ON root.id=primary_department.department_id AND root.code='TEAM'
JOIN organization_departments training ON training.code='TRAINING'
WHERE membership.is_active AND membership.duty_group IS NULL AND membership.org_unit IN ('预备役','训练组')
ON CONFLICT (semester_id,user_id,department_id) WHERE ended_at IS NULL DO NOTHING;
CREATE FUNCTION organization_department_active(p_department UUID) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
 WITH RECURSIVE ancestors AS (
  SELECT id,parent_id,is_active,ARRAY[id] AS path FROM organization_departments WHERE id=p_department
  UNION ALL SELECT parent.id,parent.parent_id,parent.is_active,ancestors.path||parent.id
   FROM organization_departments parent JOIN ancestors ON ancestors.parent_id=parent.id WHERE NOT parent.id=ANY(ancestors.path)
 ) SELECT COALESCE(bool_and(is_active),FALSE) AND COALESCE(bool_or(parent_id IS NULL),FALSE) FROM ancestors;
$$;
CREATE FUNCTION organization_department_contains(p_parent UUID,p_child UUID) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
 WITH RECURSIVE descendants AS (
  SELECT id FROM organization_departments WHERE id=p_parent AND is_active
  UNION SELECT child.id FROM organization_departments child JOIN descendants parent ON child.parent_id=parent.id WHERE child.is_active
 ) SELECT EXISTS(SELECT 1 FROM descendants WHERE id=p_child);
$$;
CREATE VIEW effective_organization_position_assignments AS
 SELECT assignment.user_id,assignment.id AS assignment_id,assignment.semester_id,assignment.authority_confirmed,position.code AS position_code,
  position.name AS position_name,COALESCE(assignment.department_id,position.department_id) AS department_id,
  department.name AS department_name
 FROM member_position_assignments assignment
 JOIN organization_positions position ON position.code=assignment.position_code AND position.is_active
 JOIN organization_departments department ON department.id=COALESCE(assignment.department_id,position.department_id)
 JOIN users account ON account.id=assignment.user_id AND account.is_active AND account.role<>'observer'
 WHERE assignment.ended_at IS NULL AND assignment.started_at<=NOW()
  AND organization_department_active(department.id)
  AND (account.account_permanent OR account.left_on IS NULL OR account.left_on>=(NOW() AT TIME ZONE 'Asia/Shanghai')::date)
  AND (assignment.semester_id IS NULL OR EXISTS(
   SELECT 1 FROM semesters semester JOIN semester_memberships membership ON membership.semester_id=semester.id
   WHERE semester.id=assignment.semester_id AND semester.is_active AND membership.user_id=assignment.user_id
    AND membership.is_active AND membership.member_type<>'retired'));
CREATE VIEW effective_organization_position_grants AS
 SELECT assignment.*,permission.capability_code,permission.scope_type
 FROM effective_organization_position_assignments assignment
 JOIN organization_position_grants permission ON permission.position_code=assignment.position_code
 WHERE assignment.authority_confirmed AND permission.capability_code NOT IN ('audit.read','business.snapshot.export');
CREATE FUNCTION organization_user_departments(p_person UUID,p_term UUID) RETURNS TABLE(department_id UUID) LANGUAGE sql STABLE AS $$
 SELECT membership.department_id FROM member_department_memberships membership
 WHERE membership.user_id=p_person AND membership.semester_id=p_term AND membership.ended_at IS NULL AND membership.started_at<=NOW()
  AND organization_department_active(membership.department_id)
 UNION SELECT COALESCE(assignment.department_id,position.department_id) FROM member_position_assignments assignment
 JOIN organization_positions position ON position.code=assignment.position_code AND position.is_active
 WHERE assignment.user_id=p_person AND (assignment.semester_id=p_term OR assignment.semester_id IS NULL)
  AND assignment.ended_at IS NULL AND assignment.started_at<=NOW()
  AND organization_department_active(COALESCE(assignment.department_id,position.department_id));
$$;
CREATE FUNCTION organization_override_matches(p_scope TEXT,p_scope_id UUID,p_target UUID,p_term UUID) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
 SELECT CASE p_scope WHEN 'GLOBAL' THEN TRUE WHEN 'SEMESTER' THEN p_scope_id=p_term
  WHEN 'SQUADRON' THEN EXISTS(SELECT 1 FROM squadron_memberships membership
   WHERE membership.user_id=p_target AND membership.squadron_id=p_scope_id AND membership.ended_at IS NULL AND membership.joined_at<=NOW())
  WHEN 'SQUAD' THEN EXISTS(SELECT 1 FROM training_squad_memberships membership
   WHERE membership.user_id=p_target AND membership.squad_id=p_scope_id AND membership.semester_id=p_term AND membership.ended_at IS NULL)
  ELSE FALSE END;
$$;
CREATE FUNCTION organization_position_allows(p_actor UUID,p_capability TEXT,p_target UUID,p_term UUID) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM users account WHERE account.id=p_actor AND account.is_active AND account.role<>'observer'
  AND (account.account_permanent OR account.left_on IS NULL OR account.left_on>=(NOW() AT TIME ZONE 'Asia/Shanghai')::date))
 AND p_capability NOT IN ('audit.read','business.snapshot.export') AND (
  (p_capability IN ('organization.structure.manage','organization.structure.read') AND EXISTS(
   SELECT 1 FROM users account WHERE account.id=p_actor AND account.system_access_level='DEVELOPER'))
  OR (NOT EXISTS(SELECT 1 FROM user_capability_overrides denial WHERE denial.user_id=p_actor AND denial.capability_code=p_capability
   AND denial.effect='DENY' AND denial.revoked_at IS NULL AND denial.starts_at<=NOW() AND (denial.ends_at IS NULL OR denial.ends_at>NOW())
   AND organization_override_matches(denial.scope_type,denial.scope_id,p_target,p_term)) AND (
   EXISTS(SELECT 1 FROM effective_organization_position_grants permission WHERE permission.user_id=p_actor AND permission.capability_code=p_capability
    AND (permission.semester_id IS NULL OR permission.semester_id=p_term)
    AND CASE permission.scope_type WHEN 'GLOBAL' THEN TRUE WHEN 'SELF' THEN p_actor=p_target
     WHEN 'DEPARTMENT' THEN EXISTS(SELECT 1 FROM organization_user_departments(p_target,p_term) target WHERE target.department_id=permission.department_id)
     WHEN 'SUBTREE' THEN EXISTS(SELECT 1 FROM organization_user_departments(p_target,p_term) target WHERE organization_department_contains(permission.department_id,target.department_id))
     WHEN 'ASSIGNED_SQUADS' THEN EXISTS(SELECT 1 FROM training_squad_captains captain
      JOIN training_squads squad ON squad.id=captain.squad_id AND squad.semester_id=p_term AND squad.status='ACTIVE'
      JOIN training_squad_memberships member ON member.squad_id=squad.id AND member.semester_id=p_term AND member.ended_at IS NULL
      WHERE captain.user_id=p_actor AND captain.ended_at IS NULL AND member.user_id=p_target) ELSE FALSE END)
   OR EXISTS(SELECT 1 FROM user_capability_overrides allowance WHERE allowance.user_id=p_actor AND allowance.capability_code=p_capability
    AND allowance.effect='ALLOW' AND allowance.revoked_at IS NULL AND allowance.starts_at<=NOW() AND (allowance.ends_at IS NULL OR allowance.ends_at>NOW())
    AND organization_override_matches(allowance.scope_type,allowance.scope_id,p_target,p_term))
   OR (p_actor=p_target AND EXISTS(SELECT 1 FROM role_capabilities baseline WHERE baseline.role='member' AND baseline.capability_code=p_capability
    AND baseline.capability_code NOT IN ('score.read.own','score.read.managed')))
  )));
$$;
CREATE FUNCTION organization_squad_allows(p_actor UUID,p_capability TEXT,p_squad UUID,p_term UUID) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM training_squads squad JOIN users account ON account.id=p_actor
  WHERE squad.id=p_squad AND squad.semester_id=p_term AND account.is_active AND account.role<>'observer'
   AND (account.account_permanent OR account.left_on IS NULL OR account.left_on>=(NOW() AT TIME ZONE 'Asia/Shanghai')::date))
 AND NOT EXISTS(SELECT 1 FROM user_capability_overrides denial JOIN training_squads squad ON squad.id=p_squad
  WHERE denial.user_id=p_actor AND denial.capability_code=p_capability AND denial.effect='DENY'
   AND denial.revoked_at IS NULL AND denial.starts_at<=NOW() AND (denial.ends_at IS NULL OR denial.ends_at>NOW())
   AND (denial.scope_type='GLOBAL' OR denial.scope_type='SEMESTER' AND denial.scope_id=p_term
    OR denial.scope_type='SQUAD' AND denial.scope_id=p_squad OR denial.scope_type='SQUADRON' AND denial.scope_id=squad.trainee_squadron_id))
 AND CASE WHEN EXISTS(SELECT 1 FROM training_squad_memberships member WHERE member.squad_id=p_squad AND member.semester_id=p_term AND member.ended_at IS NULL)
  THEN NOT EXISTS(SELECT 1 FROM training_squad_memberships member WHERE member.squad_id=p_squad AND member.semester_id=p_term AND member.ended_at IS NULL
   AND NOT organization_position_allows(p_actor,p_capability,member.user_id,p_term))
  ELSE EXISTS(SELECT 1 FROM effective_organization_position_grants permission WHERE permission.user_id=p_actor AND permission.capability_code=p_capability
   AND (permission.semester_id IS NULL OR permission.semester_id=p_term) AND (permission.scope_type='GLOBAL' OR permission.scope_type='ASSIGNED_SQUADS' AND EXISTS(
    SELECT 1 FROM training_squad_captains captain WHERE captain.user_id=p_actor AND captain.squad_id=p_squad AND captain.ended_at IS NULL)))
   OR EXISTS(SELECT 1 FROM user_capability_overrides allowance WHERE allowance.user_id=p_actor AND allowance.capability_code=p_capability
    AND allowance.effect='ALLOW' AND allowance.revoked_at IS NULL AND allowance.starts_at<=NOW() AND (allowance.ends_at IS NULL OR allowance.ends_at>NOW())
    AND (allowance.scope_type='GLOBAL' OR allowance.scope_type='SEMESTER' AND allowance.scope_id=p_term OR allowance.scope_type='SQUAD' AND allowance.scope_id=p_squad)) END;
$$;
CREATE OR REPLACE VIEW eligible_training_squad_captains AS
 SELECT captain.* FROM training_squad_captains captain JOIN training_squads squad ON squad.id=captain.squad_id
 JOIN users account ON account.id=captain.user_id AND account.is_active AND account.role<>'observer'
 JOIN semester_memberships membership ON membership.user_id=account.id AND membership.semester_id=squad.semester_id AND membership.is_active
 WHERE membership.member_type<>'retired' AND (account.account_permanent OR account.left_on IS NULL OR account.left_on>=(NOW() AT TIME ZONE 'Asia/Shanghai')::date)
  AND organization_squad_allows(account.id,'organization.squad.manage',squad.id,squad.semester_id);
ALTER TABLE leave_request_approvers DROP CONSTRAINT leave_request_approvers_approver_type_check;
ALTER TABLE leave_request_approvers ADD CONSTRAINT leave_request_approvers_approver_type_check
 CHECK(approver_type IN ('SQUAD_CAPTAIN','SABER_BEARER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR','LEGACY_RELATION','PRESIDIUM','POSITION'));
ALTER TABLE leave_cancellation_request_approvers DROP CONSTRAINT leave_cancellation_request_approvers_approver_type_check;
ALTER TABLE leave_cancellation_request_approvers ADD CONSTRAINT leave_cancellation_request_approvers_approver_type_check
 CHECK(approver_type IN ('SQUAD_CAPTAIN','SABER_BEARER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR','LEGACY_RELATION','PRESIDIUM','POSITION'));
CREATE OR REPLACE VIEW eligible_presidium_leave_reviewers AS
 SELECT membership.semester_id,account.id AS approver_id,account.display_name FROM semester_memberships membership
 JOIN users account ON account.id=membership.user_id AND account.is_active AND account.role<>'observer'
 WHERE membership.is_active AND (account.account_permanent OR account.left_on IS NULL OR account.left_on>=(NOW() AT TIME ZONE 'Asia/Shanghai')::date)
  AND (EXISTS(SELECT 1 FROM effective_organization_position_grants permission WHERE permission.user_id=account.id
    AND (permission.semester_id IS NULL OR permission.semester_id=membership.semester_id) AND permission.capability_code='leave.review.competition')
   OR EXISTS(SELECT 1 FROM user_capability_overrides allowance WHERE allowance.user_id=account.id AND allowance.capability_code='leave.review.competition'
    AND allowance.effect='ALLOW' AND allowance.revoked_at IS NULL AND allowance.starts_at<=NOW() AND (allowance.ends_at IS NULL OR allowance.ends_at>NOW())))
  AND NOT EXISTS(SELECT 1 FROM user_capability_overrides denial WHERE denial.user_id=account.id AND denial.capability_code='leave.review.competition'
   AND denial.effect='DENY' AND denial.scope_type='GLOBAL' AND denial.revoked_at IS NULL AND denial.starts_at<=NOW() AND (denial.ends_at IS NULL OR denial.ends_at>NOW()));
CREATE OR REPLACE VIEW live_organization_leave_approvers AS
 SELECT DISTINCT lr.id AS leave_request_id,account.id AS approver_id,'POSITION'::varchar AS approver_type
 FROM leave_requests lr JOIN leave_request_routing_contexts routing ON routing.leave_request_id=lr.id
 JOIN semester_memberships applicant ON applicant.semester_id=lr.semester_id AND applicant.user_id=lr.user_id
 CROSS JOIN users account WHERE account.id<>lr.user_id AND account.is_active AND account.role<>'observer' AND routing.routing_type<>'LEGACY_RELATION'
  AND organization_position_allows(account.id,CASE routing.routing_type
    WHEN 'COMPETITION_PRESIDIUM' THEN 'leave.review.competition' WHEN 'UNASSIGNED_RESERVE_SABERS' THEN 'leave.review.unassigned_reserve'
    ELSE CASE WHEN applicant.member_type IN ('reserve_first','reserve_second') THEN 'leave.review.squad' ELSE 'leave.review.formal' END END,lr.user_id,lr.semester_id);
CREATE OR REPLACE VIEW eligible_leave_request_approvers AS
 SELECT assignment.leave_request_id,assignment.approver_id,assignment.approver_type FROM leave_request_approvers assignment
 JOIN leave_requests lr ON lr.id=assignment.leave_request_id JOIN semesters semester ON semester.id=lr.semester_id
 WHERE lr.status<>'PENDING' OR semester.status='CLOSED'
 UNION SELECT live.* FROM live_organization_leave_approvers live JOIN leave_requests lr ON lr.id=live.leave_request_id JOIN semesters semester ON semester.id=lr.semester_id
 WHERE lr.status='PENDING' AND semester.status<>'CLOSED'
 UNION SELECT assignment.leave_request_id,assignment.approver_id,assignment.approver_type FROM leave_request_approvers assignment
 JOIN leave_requests lr ON lr.id=assignment.leave_request_id JOIN leave_request_routing_contexts routing ON routing.leave_request_id=lr.id JOIN semesters semester ON semester.id=lr.semester_id
 WHERE lr.status='PENDING' AND semester.status<>'CLOSED' AND routing.routing_type='LEGACY_RELATION'
  AND organization_position_allows(assignment.approver_id,'leave.review.assigned',lr.user_id,lr.semester_id);
CREATE OR REPLACE VIEW eligible_leave_cancellation_request_approvers AS
 SELECT assignment.cancellation_request_id,assignment.approver_id,assignment.approver_type FROM leave_cancellation_request_approvers assignment
 JOIN leave_cancellation_requests cancellation ON cancellation.id=assignment.cancellation_request_id JOIN leave_requests lr ON lr.id=cancellation.leave_request_id
 JOIN semesters semester ON semester.id=lr.semester_id WHERE cancellation.status<>'PENDING' OR semester.status='CLOSED'
 UNION SELECT cancellation.id,live.approver_id,live.approver_type FROM leave_cancellation_requests cancellation
 JOIN live_organization_leave_approvers live ON live.leave_request_id=cancellation.leave_request_id JOIN leave_requests lr ON lr.id=cancellation.leave_request_id
 JOIN semesters semester ON semester.id=lr.semester_id WHERE cancellation.status='PENDING' AND semester.status<>'CLOSED'
 UNION SELECT assignment.cancellation_request_id,assignment.approver_id,assignment.approver_type FROM leave_cancellation_request_approvers assignment
 JOIN leave_cancellation_requests cancellation ON cancellation.id=assignment.cancellation_request_id JOIN leave_requests lr ON lr.id=cancellation.leave_request_id
 JOIN leave_request_routing_contexts routing ON routing.leave_request_id=lr.id JOIN semesters semester ON semester.id=lr.semester_id
 WHERE cancellation.status='PENDING' AND semester.status<>'CLOSED' AND routing.routing_type='LEGACY_RELATION'
  AND organization_position_allows(assignment.approver_id,'leave.review.assigned',lr.user_id,lr.semester_id);
-- Classify effective administrators from their current authorization.
CREATE FUNCTION organization_is_full_team_administrator(p_actor UUID,p_term UUID) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM users account WHERE account.id=p_actor AND account.is_active AND account.role<>'observer'
   AND (account.account_permanent OR account.left_on IS NULL OR account.left_on>=(NOW() AT TIME ZONE 'Asia/Shanghai')::date))
 AND EXISTS(SELECT 1 FROM role_capabilities required WHERE required.role='admin' AND required.capability_code NOT IN ('audit.read','business.snapshot.export'))
 AND NOT EXISTS(SELECT 1 FROM user_capability_overrides denial WHERE denial.user_id=p_actor AND denial.effect='DENY'
   AND denial.capability_code NOT IN ('audit.read','business.snapshot.export') AND denial.revoked_at IS NULL
   AND denial.starts_at<=NOW() AND (denial.ends_at IS NULL OR denial.ends_at>NOW()))
 AND NOT EXISTS(SELECT 1 FROM role_capabilities required WHERE required.role='admin'
   AND required.capability_code NOT IN ('audit.read','business.snapshot.export')
   AND NOT (
     EXISTS(SELECT 1 FROM effective_organization_position_grants permission WHERE permission.user_id=p_actor
       AND permission.capability_code=required.capability_code AND permission.scope_type='GLOBAL')
     OR EXISTS(SELECT 1 FROM role_capabilities baseline WHERE baseline.role='member' AND baseline.capability_code=required.capability_code
       AND baseline.capability_code NOT IN ('score.read.own','score.read.managed'))
     OR (required.capability_code='organization.squad.join' AND EXISTS(
       SELECT 1 FROM semester_memberships membership JOIN semesters semester ON semester.id=membership.semester_id AND semester.is_active
       WHERE membership.user_id=p_actor AND membership.is_active AND membership.member_type IN ('reserve_first','reserve_second')))
     OR (required.capability_code='asset.category.propose' AND EXISTS(
       SELECT 1 FROM semester_memberships membership JOIN semesters semester ON semester.id=membership.semester_id AND semester.is_active
       WHERE membership.user_id=p_actor AND membership.is_active AND membership.member_type='formal'))
     OR EXISTS(SELECT 1 FROM user_capability_overrides allowance WHERE allowance.user_id=p_actor AND allowance.effect='ALLOW'
       AND allowance.scope_type='GLOBAL' AND allowance.capability_code=required.capability_code AND allowance.revoked_at IS NULL
       AND allowance.starts_at<=NOW() AND (allowance.ends_at IS NULL OR allowance.ends_at>NOW()))
     OR (required.capability_code IN ('organization.structure.manage','organization.structure.read') AND EXISTS(
       SELECT 1 FROM users account WHERE account.id=p_actor AND account.system_access_level='DEVELOPER'))
   ));
$$;

-- Keep the original named squad-ledger capability when a saber is appointed to a squad.
INSERT INTO organization_position_grants(position_code,capability_code,scope_type)
VALUES('SABER_BEARER','score.workspace.read.squad','ASSIGNED_SQUADS') ON CONFLICT DO NOTHING;
