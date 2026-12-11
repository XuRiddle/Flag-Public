import type { DatabaseService } from './database.service';
import { canReadTeam } from './observer-policy';
import { isSystemDeveloper } from './system-access';
import type { AuthUser } from './types';

type ScoreViewer = Pick<AuthUser, 'role' | 'capabilities'> & Partial<Pick<AuthUser, 'globalCapabilities'>>;

export function scoreReadCapability(user: ScoreViewer): AuthUser['capabilities'][number] {
  const ordered = ['score.read.managed','score.workspace.read','score.workspace.read.squad'] as const;
  return ordered.find(capability=>user.capabilities.includes(capability)) ?? 'score.read.managed';
}

export function scoreWorkspaceAccess(user: ScoreViewer) {
  if (user.role === 'observer') return null;
  if (canReadTeam(user)) return 'admin';
  if (user.capabilities.includes('score.workspace.read') || user.globalCapabilities !== undefined
    && user.capabilities.includes('score.read.managed')) return 'managed';
  if (user.capabilities.includes('score.workspace.read.squad')) return 'squad';
  return null;
}

export function participationScope(user: AuthUser) {
  if (user.role === 'observer') return null;
  const access = scoreWorkspaceAccess(user);
  if (access === 'admin' || access === 'managed' || isSystemDeveloper(user)) return 'team';
  return access;
}

export function personalAttendancePath(user: ScoreViewer) {
  const access = scoreWorkspaceAccess(user);
  return access === 'managed' || access === 'squad' ? '/my-attendance' : '/scoring';
}

export async function currentSquadScoringMemberIds(db: Pick<DatabaseService, 'query'>, userId: string, semesterId: string) {
  const { rows } = await db.query<{ user_id: string }>(
    `SELECT DISTINCT roster.user_id
     FROM eligible_training_squad_captains captain
     JOIN training_squads squad ON squad.id = captain.squad_id
     JOIN semesters semester ON semester.id = squad.semester_id AND semester.is_active
     JOIN training_squad_memberships roster ON roster.squad_id = squad.id
       AND roster.semester_id = semester.id AND roster.ended_at IS NULL
     JOIN semester_memberships membership ON membership.user_id = roster.user_id
       AND membership.semester_id = semester.id AND membership.is_active
     JOIN users member ON member.id = roster.user_id AND member.is_active AND member.role <> 'observer'
     WHERE captain.user_id = $1 AND captain.ended_at IS NULL
       AND squad.status = 'ACTIVE' AND semester.id = $2
       AND (member.account_permanent OR member.left_on IS NULL
         OR member.left_on >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date)`,
    [userId, semesterId],
  );
  return rows.map(({ user_id }) => user_id);
}
