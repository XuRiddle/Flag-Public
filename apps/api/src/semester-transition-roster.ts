import type { PoolClient } from 'pg';
import { openDepartureSql } from './member-departure';

// The roster, preview and activation must consider the account as it exists
// today. A historical semester can still list a now-departed member as active.
export const eligibleAccountSql = `u.is_active AND u.role <> 'observer' AND u.member_type <> 'retired'
  AND (u.account_permanent OR u.left_on IS NULL OR u.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)
  AND NOT ${openDepartureSql('u.id')}`;

export const eligibleRosterSql = `sm.is_active AND sm.member_type <> 'retired' AND ${eligibleAccountSql}`;

export async function copyApprovalRelations(client: PoolClient, sourceId: string, targetId: string) {
  await client.query(
    `INSERT INTO approval_relations(semester_id, member_id, approver_id)
     SELECT $1, ar.member_id, ar.approver_id
     FROM approval_relations ar
     JOIN semester_memberships member ON member.semester_id=$1 AND member.user_id=ar.member_id AND member.is_active
     JOIN semester_memberships approver ON approver.semester_id=$1 AND approver.user_id=ar.approver_id AND approver.is_active
     WHERE ar.semester_id=$2 ON CONFLICT (semester_id, member_id) DO NOTHING`,
    [targetId, sourceId],
  );
}

// Both ordinary creation and deferred copying at activation use this path.
// Permanent appointments are independent of the term. Squad membership and
// delegated squad scope are deliberately set up anew in each semester.
export async function copySemesterRoster(client: PoolClient, sourceId: string, targetId: string, actorId: string) {
  await client.query('SELECT revision FROM organization_schema_state WHERE id=TRUE FOR SHARE');
  const added = await client.query<{ user_id: string }>(
    `INSERT INTO semester_memberships(
       semester_id,user_id,member_type,grade_label,org_unit,is_active,duty_group,account_role)
     SELECT $1,sm.user_id,sm.member_type,sm.grade_label,sm.org_unit,TRUE,sm.duty_group,u.role
     FROM semester_memberships sm JOIN users u ON u.id=sm.user_id
     WHERE sm.semester_id=$2 AND ${eligibleRosterSql}
     ON CONFLICT (semester_id,user_id) DO NOTHING RETURNING user_id`,
    [targetId, sourceId],
  );
  if (!added.rowCount) return 0;
  const ids = added.rows.map(row => row.user_id);
  await client.query(
    `INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary,assigned_by)
     SELECT $1,d.user_id,d.department_id,d.is_primary,$3
     FROM member_department_memberships d
     JOIN semester_memberships sm ON sm.semester_id=$1 AND sm.user_id=d.user_id
     WHERE d.semester_id=$2 AND d.ended_at IS NULL AND d.started_at<=NOW() AND d.user_id=ANY($4::uuid[])
       AND organization_department_active(d.department_id)`,
    [targetId, sourceId, actorId, ids],
  );
  // Older rosters may have only a legacy group label.
  await client.query(
    `INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary,assigned_by)
     SELECT $1,sm.user_id,d.id,TRUE,$2 FROM semester_memberships sm
     JOIN organization_departments d ON d.code=COALESCE(sm.duty_group,'TEAM') AND organization_department_active(d.id)
     WHERE sm.semester_id=$1 AND sm.user_id=ANY($3::uuid[])
       AND NOT EXISTS (SELECT 1 FROM member_department_memberships m WHERE m.semester_id=$1
         AND m.user_id=sm.user_id AND m.is_primary AND m.ended_at IS NULL)
     ON CONFLICT (semester_id,user_id,department_id) WHERE ended_at IS NULL DO UPDATE SET is_primary=TRUE`,
    [targetId, actorId, ids],
  );
  await client.query(
    `INSERT INTO member_position_assignments(semester_id,user_id,position_code,assigned_by)
     SELECT $1,a.user_id,a.position_code,$3
     FROM member_position_assignments a
     JOIN semester_memberships sm ON sm.semester_id=$1 AND sm.user_id=a.user_id
     JOIN organization_positions p ON p.code=a.position_code AND p.is_active
     WHERE a.semester_id=$2 AND a.authority_confirmed AND a.ended_at IS NULL AND a.started_at<=NOW()
       AND a.user_id=ANY($4::uuid[])
       AND p.department_id=COALESCE(a.department_id,p.department_id) AND organization_department_active(p.department_id)
       AND NOT EXISTS (SELECT 1 FROM member_position_assignments permanent WHERE permanent.user_id=a.user_id
         AND permanent.semester_id IS NULL AND permanent.position_code=a.position_code AND permanent.ended_at IS NULL)`,
    [targetId, sourceId, actorId, ids],
  );
  await copyApprovalRelations(client, sourceId, targetId);
  return added.rowCount;
}
