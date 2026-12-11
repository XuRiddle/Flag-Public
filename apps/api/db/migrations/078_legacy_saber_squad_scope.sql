-- Keep the historical 刀手 delegation semantics. Revoking full-team squad
-- configuration leaves actual squad appointments usable. The independent
-- read grant and grants from all other positions are preserved.
CREATE OR REPLACE VIEW effective_organization_position_grants AS
 SELECT assignment.*, permission.capability_code,
   (CASE WHEN assignment.position_code = 'SABER_BEARER'
       AND permission.capability_code = 'organization.squad.manage'
       AND permission.scope_type = 'GLOBAL'
       AND EXISTS (
         SELECT 1 FROM user_capability_overrides denial
         WHERE denial.user_id = assignment.user_id
           AND denial.capability_code = 'organization.squad.configure.all'
           AND denial.effect = 'DENY' AND denial.revoked_at IS NULL
           AND denial.starts_at <= NOW()
           AND (denial.ends_at IS NULL OR denial.ends_at > NOW())
       )
     THEN 'ASSIGNED_SQUADS' ELSE permission.scope_type END)::varchar(24) AS scope_type
 FROM effective_organization_position_assignments assignment
 JOIN organization_position_grants permission ON permission.position_code = assignment.position_code
 WHERE assignment.authority_confirmed
   AND permission.capability_code NOT IN ('audit.read', 'business.snapshot.export');
