import { ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { canDeductMember, type DeductionMember } from './deduction-policy';
import { OrganizationAccessService } from './organization-access';
import type { AuthUser } from './types';

@Injectable()
export class DeductionsService {
  constructor(private readonly db: DatabaseService) {}

  async scope(actor: AuthUser, semesterId: string, runner: Pick<DatabaseService, 'query'> = this.db) {
    if (actor.role === 'observer') return [];
    if (actor.globalCapabilities !== undefined) {
      if (!actor.capabilities.includes('score.deduct')) return [];
      const access = new OrganizationAccessService(this.db);
      const allowed = await access.managedUserIds(actor,'score.deduct',semesterId,runner);
      const { rows } = await runner.query<DeductionMember>(`SELECT u.id,u.role,sm.member_type AS "memberType",sm.duty_group AS "dutyGroup",
        ARRAY(SELECT a.position_code FROM effective_organization_position_assignments a
          WHERE a.user_id=u.id AND (a.semester_id=$1 OR a.semester_id IS NULL)) AS positions,
        ARRAY(SELECT m.squad_id::text FROM training_squad_memberships m
          WHERE m.user_id=u.id AND m.semester_id=$1 AND m.ended_at IS NULL) AS "squadIds",
        ARRAY(SELECT c.squad_id::text FROM eligible_training_squad_captains c
          JOIN training_squads s ON s.id=c.squad_id WHERE c.user_id=u.id AND s.semester_id=$1 AND c.ended_at IS NULL) AS "managedSquadIds"
        FROM semester_memberships sm JOIN users u ON u.id=sm.user_id
        WHERE sm.semester_id=$1 AND sm.is_active AND u.is_active AND u.role<>'observer' AND u.id<>$2
          AND (u.account_permanent OR u.left_on IS NULL OR u.left_on>=(NOW() AT TIME ZONE 'Asia/Shanghai')::date)
          AND ($3::uuid[] IS NULL OR u.id=ANY($3::uuid[]))
          AND NOT organization_is_full_team_administrator(u.id,$1)
          AND ($4::boolean OR (NOT organization_position_allows(u.id,'score.deduct',$2,$1)
            AND NOT organization_position_allows(u.id,'organization.structure.manage',$2,$1)))`,
      [semesterId,actor.id,allowed,actor.role==='admin']);
      return rows;
    }
    const rows = (await runner.query<DeductionMember>(`SELECT u.id,u.role,sm.member_type AS "memberType",COALESCE(sm.duty_group,CASE WHEN sm.org_unit IN ('预备役','训练组') THEN 'TRAINING' WHEN sm.org_unit='后勤组' THEN 'LOGISTICS' WHEN sm.org_unit='主席团' THEN 'PRESIDIUM' END) AS "dutyGroup",
      ARRAY(SELECT position_code FROM member_position_assignments p JOIN organization_positions op ON op.code=p.position_code AND op.is_active=TRUE WHERE p.user_id=u.id AND p.semester_id=$1 AND p.ended_at IS NULL) AS positions,
      ARRAY(SELECT m.squad_id::text FROM training_squad_memberships m JOIN training_squads s ON s.id=m.squad_id AND s.status='ACTIVE'
        WHERE m.user_id=u.id AND m.semester_id=$1 AND m.ended_at IS NULL) AS "squadIds",
      ARRAY(SELECT c.squad_id::text FROM eligible_training_squad_captains c JOIN training_squads s ON s.id=c.squad_id
        WHERE c.user_id=u.id AND s.semester_id=$1 AND s.status='ACTIVE' AND c.ended_at IS NULL) AS "managedSquadIds"
      FROM semester_memberships sm JOIN users u ON u.id=sm.user_id WHERE sm.semester_id=$1 AND sm.is_active=TRUE
        AND u.is_active=TRUE AND (u.account_permanent OR u.left_on IS NULL OR u.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)`, [semesterId])).rows;
    const liveActor = rows.find((row) => row.id === actor.id);
    if (!liveActor) return [];
    const denies = (await runner.query<{ scope_type: string; scope_id: string | null }>(`SELECT scope_type,scope_id FROM user_capability_overrides
      WHERE user_id=$1 AND capability_code='score.deduct' AND effect='DENY' AND revoked_at IS NULL
        AND starts_at<=NOW() AND (ends_at IS NULL OR ends_at>NOW())`, [actor.id])).rows;
    if (denies.some((d) => d.scope_type === 'GLOBAL' || d.scope_type === 'SEMESTER' && d.scope_id === semesterId)) return [];
    return rows.filter((target) => canDeductMember(liveActor, target)
      && !target.squadIds.some((id) => denies.some((d) => d.scope_type === 'SQUAD' && d.scope_id === id)));
  }

  async assert(actor: AuthUser, semesterId: string, targetId: string, runner: Pick<DatabaseService, 'query'> = this.db) {
    const target = (await this.scope(actor, semesterId, runner)).find((row) => row.id === targetId);
    if (!target) throw new ForbiddenException('不能给本人、同级、上级或管理范围以外的队员扣分');
    return target;
  }
}
