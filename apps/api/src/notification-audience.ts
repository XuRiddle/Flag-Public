import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DatabaseService } from './database.service';
import { AuthorizationService } from './authorization';
import { assetPermissions, canActOnUniformRequest, canManageLoanRecord } from './asset-permissions-policy';
import { sourceLabels, sourceLinks, type ReminderSource } from './notification-policy';
import type { AuthUser } from './types';
import { resolveSessionReminder, type SessionReminderSummary } from './session-notification-audience';

type Runner = Pick<DatabaseService, 'query'>;
export interface NotificationMember {
  id: string; displayName: string; email: string | null; role: AuthUser['role']; memberType: AuthUser['memberType'];
  dutyGroup: string | null; squadIds: string[]; squadronIds: string[]; groupIds: string[];
}

export async function activeNotificationMembers(db: Runner, semesterId: string) {
  return (await db.query<NotificationMember>(
    `SELECT u.id,u.display_name AS "displayName",u.email,u.role,sm.member_type AS "memberType",sm.duty_group AS "dutyGroup",
      ARRAY(SELECT m.squad_id::text FROM training_squad_memberships m JOIN training_squads ts ON ts.id=m.squad_id
        WHERE m.user_id=u.id AND m.semester_id=$1 AND m.ended_at IS NULL AND ts.status='ACTIVE'
        UNION SELECT c.squad_id::text FROM eligible_training_squad_captains c JOIN training_squads ts ON ts.id=c.squad_id
        WHERE c.user_id=u.id AND ts.semester_id=$1 AND ts.status='ACTIVE' AND c.ended_at IS NULL) AS "squadIds",
      ARRAY(SELECT m.squadron_id::text FROM squadron_memberships m WHERE m.user_id=u.id AND m.ended_at IS NULL) AS "squadronIds",
      ARRAY(SELECT m.group_id::text FROM competition_group_members m JOIN competition_groups g ON g.id=m.group_id
        WHERE m.user_id=u.id AND g.semester_id=$1 AND g.status='ACTIVE') AS "groupIds"
     FROM users u JOIN semester_memberships sm ON sm.user_id=u.id AND sm.semester_id=$1
     WHERE u.is_active=TRUE AND sm.is_active=TRUE AND u.role IN ('member','admin')
       AND sm.member_type<>'retired'
       AND (u.joined_on IS NULL OR u.joined_on<=(NOW() AT TIME ZONE 'Asia/Shanghai')::date)
       AND (u.account_permanent OR u.left_on IS NULL OR u.left_on>=(NOW() AT TIME ZONE 'Asia/Shanghai')::date)
     ORDER BY u.display_name,u.id`, [semesterId],
  )).rows;
}

export async function notificationScope(db: Runner, actor: AuthUser, semesterId: string, members: NotificationMember[]) {
  if (actor.role === 'observer') return [];
  if (!members.some((m) => m.id === actor.id)) return [];
  if (actor.role === 'admin') return members;
  const positions = (await db.query<{ position_code: string }>(
    `SELECT p.position_code FROM member_position_assignments p JOIN organization_positions op ON op.code=p.position_code AND op.is_active
     WHERE p.semester_id=$1 AND p.user_id=$2 AND p.ended_at IS NULL AND p.started_at<=NOW()`, [semesterId, actor.id],
  )).rows.map((p) => p.position_code);
  const own = members.find((m) => m.id === actor.id)!;
  const captain = actor.capabilities.includes('organization.squad.manage');
  const training = positions.includes('SABER_BEARER') && own.dutyGroup === 'TRAINING'
    && own.memberType === 'formal' && actor.capabilities.includes('attendance.manage');
  const logistics = positions.includes('LOGISTICS_LEAD') && own.dutyGroup === 'LOGISTICS'
    && own.memberType === 'formal' && actor.capabilities.includes('asset.uniform.dispatch');
  const publicity = positions.includes('PUBLICITY_LEAD') && own.dutyGroup === 'PUBLICITY'
    && own.memberType === 'formal' && actor.capabilities.includes('asset.non_uniform.issue');
  const managedSquads = captain ? (await db.query<{ squad_id: string }>(
    `SELECT c.squad_id FROM eligible_training_squad_captains c JOIN training_squads ts ON ts.id=c.squad_id
     WHERE ts.semester_id=$1 AND ts.status='ACTIVE' AND c.user_id=$2 AND c.ended_at IS NULL`, [semesterId, actor.id],
  )).rows.map((c) => c.squad_id) : [];
  return members.filter((member) => managedSquads.some((id) => member.squadIds.includes(id))
    || training && (member.dutyGroup === 'TRAINING' || member.memberType.startsWith('reserve_'))
    || logistics && member.dutyGroup === 'LOGISTICS' || publicity && member.dutyGroup === 'PUBLICITY');
}

export async function freshNotificationActor(db: Runner, auth: AuthorizationService, id: string): Promise<AuthUser | null> {
  const row = (await db.query<AuthUser>(
    `SELECT id,username,display_name AS "displayName",role,member_type AS "memberType",org_unit AS "orgUnit"
     FROM users WHERE id=$1 AND is_active=TRUE AND role IN ('member','admin')`, [id],
  )).rows[0];
  return row ? { ...row, capabilities: await auth.getGlobalCapabilities(row.id, row.role) } : null;
}

interface ResolvedReminder {
  targets: NotificationMember[]; status: string; title: string; body: string; link: string;
  sessionSummary?: SessionReminderSummary;
}
export async function resolveReminder(db: Runner, auth: AuthorizationService, actor: AuthUser, semesterId: string,
  members: NotificationMember[], type: ReminderSource, id: string): Promise<ResolvedReminder> {
  if (type === 'SESSION') return resolveSessionReminder(db, actor, semesterId, members, id);
  let row: { ownerId: string; status: string; semesterId: string; issuedBy?: string; containsUniform?: boolean; routingType?: 'LOGISTICS_GROUP' | 'LEGACY_RELATION'; leaveRoutingType?: string } | undefined;
  let ids: string[] = [];
  const permissions = assetPermissions(actor);
  if (type === 'LEAVE') {
    row = (await db.query<any>(`SELECT lr.user_id AS "ownerId",lr.status,lr.semester_id AS "semesterId",routing.routing_type AS "leaveRoutingType"
      FROM leave_requests lr LEFT JOIN training_sessions ts ON ts.id=lr.training_session_id
      JOIN leave_request_routing_contexts routing ON routing.leave_request_id=lr.id
      WHERE lr.id=$1 AND lr.status='PENDING' AND (ts.id IS NULL OR ts.status<>'CANCELLED')`, [id])).rows[0];
    ids = (await db.query<{ id: string }>('SELECT approver_id AS id FROM eligible_leave_request_approvers WHERE leave_request_id=$1', [id])).rows.map((x) => x.id);
    if (row && actor.role !== 'admin' && row.ownerId !== actor.id && !ids.includes(actor.id)) throw new ForbiddenException('只能催办本人或有权管理的请假');
  } else if (type === 'UNIFORM_REQUEST') {
    row = (await db.query<any>(`SELECT requester_id AS "ownerId",status,semester_id AS "semesterId",routing_type AS "routingType"
      FROM asset_loan_requests WHERE id=$1 AND status IN ('PENDING','APPROVED')`, [id])).rows[0];
    ids = (await db.query<{ id: string }>('SELECT approver_id AS id FROM asset_loan_request_approvers WHERE request_id=$1', [id])).rows.map((x) => x.id);
    if (row && actor.role !== 'admin' && row.ownerId !== actor.id
      && !canActOnUniformRequest(actor, ids.includes(actor.id), row.routingType!, row.status === 'PENDING' ? 'review' : 'dispatch')) {
      throw new ForbiddenException('只能催办本人或有权管理的物资申请');
    }
  } else if (type === 'RETURN_REQUEST') {
    row = (await db.query<any>(`SELECT r.requester_id AS "ownerId",r.status,l.semester_id AS "semesterId",
      l.issued_by AS "issuedBy",EXISTS(SELECT 1 FROM asset_loan_items i JOIN asset_variants v ON v.id=i.variant_id
      JOIN asset_categories c ON c.id=v.category_id WHERE i.loan_id=l.id AND c.overview_group='礼服') AS "containsUniform"
      FROM asset_loan_return_requests r JOIN asset_loans l ON l.id=r.loan_id
      WHERE r.id=$1 AND r.status IN ('PENDING','APPROVED') AND l.status<>'RETURNED'`, [id])).rows[0];
    if (row && actor.role !== 'admin' && row.ownerId !== actor.id && !permissions.canReviewUniform
      && !canManageLoanRecord(actor, row.issuedBy === actor.id, Boolean(row.containsUniform))) throw new ForbiddenException('不能催办此归还申请');
    ids = members.map((m) => m.id);
  } else {
    row = (await db.query<any>(`SELECT l.borrower_id AS "ownerId",l.status,l.semester_id AS "semesterId",l.issued_by AS "issuedBy",
      EXISTS(SELECT 1 FROM asset_loan_items i JOIN asset_variants v ON v.id=i.variant_id JOIN asset_categories c ON c.id=v.category_id
        WHERE i.loan_id=l.id AND c.overview_group='礼服') AS "containsUniform"
      FROM asset_loans l WHERE l.id=$1 AND l.status<>'RETURNED'`, [id])).rows[0];
    if (row && !permissions.canDispatchUniform && !canManageLoanRecord(actor, row.issuedBy === actor.id, Boolean(row.containsUniform))) {
      throw new ForbiddenException('只有该物资的管理人员可以催还');
    }
    if (row) ids = [row.ownerId];
  }
  if (!row) throw new NotFoundException('事项不存在或已经处理，无需继续催办');
  if (row.semesterId !== semesterId) throw new BadRequestException('只能催办当前学期事项');
  const targets: NotificationMember[] = [];
  for (const member of members.filter((m) => ids.includes(m.id) && m.id !== actor.id)) {
    const candidate = await freshNotificationActor(db, auth, member.id);
    if (!candidate) continue;
    const p = assetPermissions(candidate);
    if (type === 'LEAVE' && candidate.role !== 'admin' && !candidate.capabilities.some((code) =>
      ['leave.review.assigned', 'leave.review.squad', 'leave.review.formal'].includes(code))) continue;
    if (type === 'UNIFORM_REQUEST' && !canActOnUniformRequest(candidate, true, row.routingType!, row.status === 'PENDING' ? 'review' : 'dispatch')) continue;
    if (type === 'RETURN_REQUEST' && !(row.status === 'PENDING' ? p.canReviewUniform
      : canManageLoanRecord(candidate, row.issuedBy === candidate.id, Boolean(row.containsUniform)))) continue;
    targets.push(member);
  }
  if (!targets.length && type !== 'LOAN' && !(type === 'LEAVE' && row.leaveRoutingType === 'UNASSIGNED_RESERVE_SABERS')) {
    targets.push(...members.filter((m) => m.role === 'admin' && m.id !== actor.id));
  }
  if (!targets.length) throw new BadRequestException('当前没有可接收催办的有效负责人');
  const ownerName = members.find((m) => m.id === row.ownerId)?.displayName ?? '相关队员';
  const work = type === 'UNIFORM_REQUEST' ? row.status === 'APPROVED' ? '物资出库' : '物资借用审批'
    : type === 'RETURN_REQUEST' ? row.status === 'APPROVED' ? '物资归还入库' : '物资归还审批' : sourceLabels[type];
  return { targets, status: row.status, title: `${ownerName}的${work}提醒`,
    body: `请及时进入队务平台处理${ownerName}的${work}事项。处理完成后，系统会停止发送尚未发出的本次催办邮件。`, link: sourceLinks[type] };
}
