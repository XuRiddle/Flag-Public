-- Review candidate. 075 remains the general organization permission model.
-- Older captain/saber read grants and organization-wide administration retained
-- distinct leave routing behavior before the grants became configurable.
CREATE FUNCTION organization_leave_scoped_allows(
  p_actor UUID, p_capability TEXT, p_applicant UUID, p_term UUID, p_excluded_positions TEXT[]
) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT organization_position_allows(p_actor,p_capability,p_applicant,p_term)
  AND (
    cardinality(p_excluded_positions)=0
    OR EXISTS (
      SELECT 1 FROM effective_organization_position_grants permission
      WHERE permission.user_id=p_actor AND permission.capability_code=p_capability
        AND (permission.semester_id IS NULL OR permission.semester_id=p_term)
        AND NOT (permission.position_code=ANY(p_excluded_positions))
        AND CASE permission.scope_type
          WHEN 'GLOBAL' THEN TRUE
          WHEN 'SELF' THEN p_actor=p_applicant
          WHEN 'DEPARTMENT' THEN EXISTS (
            SELECT 1 FROM organization_user_departments(p_applicant,p_term) department
            WHERE department.department_id=permission.department_id)
          WHEN 'SUBTREE' THEN EXISTS (
            SELECT 1 FROM organization_user_departments(p_applicant,p_term) department
            WHERE organization_department_contains(permission.department_id,department.department_id))
          WHEN 'ASSIGNED_SQUADS' THEN EXISTS (
            SELECT 1 FROM training_squad_captains captain
            JOIN training_squads squad ON squad.id=captain.squad_id AND squad.semester_id=p_term AND squad.status='ACTIVE'
            JOIN training_squad_memberships member ON member.squad_id=squad.id
              AND member.semester_id=p_term AND member.ended_at IS NULL
            WHERE captain.user_id=p_actor AND captain.ended_at IS NULL AND member.user_id=p_applicant)
          ELSE FALSE END
    ) OR EXISTS (
      SELECT 1 FROM user_capability_overrides allowance
      WHERE allowance.user_id=p_actor AND allowance.capability_code=p_capability
        AND allowance.effect='ALLOW' AND allowance.revoked_at IS NULL AND allowance.starts_at<=NOW()
        AND (allowance.ends_at IS NULL OR allowance.ends_at>NOW())
        AND organization_override_matches(allowance.scope_type,allowance.scope_id,p_applicant,p_term)
    )
  );
$$;

CREATE FUNCTION organization_leave_candidate_allows(
  p_actor UUID, p_routing TEXT, p_applicant UUID, p_term UUID
) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT p_actor<>p_applicant AND CASE p_routing
    WHEN 'SQUAD_CAPTAINS' THEN organization_leave_scoped_allows(p_actor,'leave.review.squad',p_applicant,p_term,
      ARRAY['TEAM_ADMIN','LEGACY_LEADER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR'])
    WHEN 'SABER_BEARERS' THEN organization_leave_scoped_allows(p_actor,'leave.review.formal',p_applicant,p_term,
      ARRAY['TEAM_ADMIN','LEGACY_LEADER','CAPTAIN','COACH','SECRETARY_GENERAL','POLITICAL_COMMISSAR'])
    WHEN 'SABER_PEERS_OR_COMMAND' THEN organization_leave_scoped_allows(p_actor,'leave.review.formal',p_applicant,p_term,
      ARRAY['TEAM_ADMIN','LEGACY_LEADER'])
    WHEN 'UNASSIGNED_RESERVE_SABERS' THEN organization_position_allows(p_actor,'leave.review.unassigned_reserve',p_applicant,p_term)
    WHEN 'COMPETITION_PRESIDIUM' THEN organization_position_allows(p_actor,'leave.review.competition',p_applicant,p_term)
    ELSE FALSE END;
$$;

CREATE FUNCTION organization_leave_managed_read_allows(
  p_actor UUID, p_routing TEXT, p_applicant UUID, p_term UUID
) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT organization_leave_scoped_allows(p_actor,'leave.read.managed',p_applicant,p_term,
    CASE p_routing
      WHEN 'SQUAD_CAPTAINS' THEN ARRAY['SABER_BEARER']
      WHEN 'SABER_BEARERS' THEN ARRAY['SQUAD_CAPTAIN']
      WHEN 'SABER_PEERS_OR_COMMAND' THEN ARRAY['SQUAD_CAPTAIN']
      WHEN 'UNASSIGNED_RESERVE_SABERS' THEN ARRAY['SQUAD_CAPTAIN']
      ELSE ARRAY['SABER_BEARER','SQUAD_CAPTAIN'] END);
$$;

CREATE OR REPLACE VIEW live_organization_leave_approvers AS
  SELECT DISTINCT lr.id AS leave_request_id, account.id AS approver_id, 'POSITION'::varchar AS approver_type
  FROM leave_requests lr
  JOIN leave_request_routing_contexts routing ON routing.leave_request_id=lr.id
  JOIN semester_memberships applicant ON applicant.semester_id=lr.semester_id AND applicant.user_id=lr.user_id
  CROSS JOIN users account
  WHERE account.is_active AND account.role<>'observer'
    AND organization_leave_candidate_allows(account.id,routing.routing_type,lr.user_id,lr.semester_id);
