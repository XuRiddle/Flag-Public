import { BadRequestException, ConflictException, ForbiddenException, GoneException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AuthorizationService } from './authorization';
import { DatabaseService } from './database.service';
import { activeNotificationMembers, notificationScope, resolveReminder } from './notification-audience';
import { maskEmail, notificationMailConfig, REMINDER_COOLDOWN_HOURS, type ReminderSource, usableEmail } from './notification-policy';
import type { AuthUser } from './types';
import type { SessionReminderSummary } from './session-notification-audience';
import { notificationMailContent, notificationMailSenderName, notificationRecipientPath, sessionReminderKey } from './notification-mail-content';
import { personalAttendancePath } from './scoring-access';

export interface NotificationDraft {
  recipientIds?: string[]; title?: string; body?: string; urgent?: boolean; email?: boolean; dueAt?: string;
  sourceType?: ReminderSource; sourceId?: string;
  customTitle?: string; supplement?: string;
}
export interface SubmitNotification extends NotificationDraft { requestId: string; previewHash: string }
export interface NotificationTemplate { name: string; title: string; body: string }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Only fixed table/key names from the queries below enter this SQL fragment.
const reminderItemsSql = (table: string, key: string, owner: string, outstanding = false) => `(
  SELECT STRING_AGG(item.label,'、' ORDER BY item.label) FROM (
    SELECT c.name||' '||v.label||' ×'||${outstanding ? '(i.quantity-i.returned_quantity)' : 'i.quantity'}::text AS label
    FROM ${table} i JOIN asset_variants v ON v.id=i.variant_id JOIN asset_categories c ON c.id=v.category_id
    WHERE i.${key}=${owner}.id ${outstanding ? 'AND i.quantity>i.returned_quantity' : ''}
    ORDER BY c.name,v.label,i.variant_id LIMIT 3
  ) item
)`;

@Injectable()
export class TeamNotificationsService {
  constructor(private readonly db: DatabaseService, private readonly auth: AuthorizationService) {}

  private async semester(db: Pick<DatabaseService, 'query'> = this.db) {
    const semester = (await db.query<{ id: string; name: string }>(
      "SELECT id,name FROM semesters WHERE is_active=TRUE AND status IN ('ACTIVE','REVIEW') LIMIT 1",
    )).rows[0];
    if (!semester) throw new BadRequestException('当前没有可发送通知的有效学期');
    return semester;
  }

  async context(actor: AuthUser) {
    const mail = notificationMailConfig();
    if (actor.role === 'observer') return { canCompose: false, members: [], groups: [], mailEnabled: false, semester: null };
    const semester = await this.semester();
    const all = await activeNotificationMembers(this.db, semester.id);
    const members = await notificationScope(this.db, actor, semester.id, all);
    const groups = (await this.db.query<{ id: string; name: string; kind: string }>(
      `SELECT id,name,'SQUAD' AS kind FROM training_squads WHERE semester_id=$1 AND status='ACTIVE'
       UNION ALL SELECT id,name,'GROUP' FROM competition_groups WHERE semester_id=$1 AND status='ACTIVE'
       UNION ALL SELECT id,name,'SQUADRON' FROM squadrons WHERE status='ACTIVE'`, [semester.id],
    )).rows.filter((group) => members.some((m) => (group.kind === 'SQUAD' ? m.squadIds : group.kind === 'GROUP' ? m.groupIds : m.squadronIds).includes(group.id)));
    return { semester, canCompose: members.length > 0,
      canNotifySessions: actor.capabilities.includes('attendance.manage') && all.some((m) => m.id === actor.id),
      mailEnabled: mail.enabled, from: mail.from,
      dailyLimit: mail.dailyLimit, cooldownHours: REMINDER_COOLDOWN_HOURS,
      members: members.map(({ email, role: _role, ...member }) => ({ ...member, email: maskEmail(email), hasEmail: Boolean(usableEmail(email)) })), groups };
  }

  async remindable(actor: AuthUser, sessionId?: string) {
    if (actor.role === 'observer') return [];
    const semester = await this.semester();
    const isAdmin = actor.role === 'admin';
    const permission = actor.capabilities.includes('asset.uniform.dispatch');
    const rows = (await this.db.query<{ id: string; sourceType: ReminderSource; label: string; details: Record<string, string | null> }>(
      `SELECT id,"sourceType",label,details FROM (
        SELECT lr.id,'LEAVE' AS "sourceType",u.display_name||'的请假申请' AS label,lr.created_at,
          JSONB_BUILD_OBJECT('ownerName',u.display_name,'date',TO_CHAR(lr.training_date,'YYYY-MM-DD'),
            'name',ts.name,'scheduledAt',ts.scheduled_at,'trainingPeriod',COALESCE(ts.training_period,lr.training_period),
            'leaveType',lr.leave_type,'status',lr.status,'createdAt',lr.created_at) AS details
        FROM leave_requests lr JOIN users u ON u.id=lr.user_id LEFT JOIN training_sessions ts ON ts.id=lr.training_session_id
        WHERE lr.semester_id=$1 AND lr.status='PENDING' AND (ts.id IS NULL OR ts.status<>'CANCELLED') AND ($3::boolean OR lr.user_id=$2 OR EXISTS
          (SELECT 1 FROM eligible_leave_request_approvers a WHERE a.leave_request_id=lr.id AND a.approver_id=$2))
        UNION ALL SELECT r.id,'UNIFORM_REQUEST',u.display_name||CASE WHEN r.status='PENDING' THEN '的借用申请' ELSE '的待出库申请' END,r.created_at,
          JSONB_BUILD_OBJECT('ownerName',u.display_name,'status',r.status,'createdAt',r.created_at,'purpose',r.purpose,
            'items',${reminderItemsSql('asset_loan_request_items', 'request_id', 'r')})
        FROM asset_loan_requests r JOIN users u ON u.id=r.requester_id
        WHERE r.semester_id=$1 AND r.status IN ('PENDING','APPROVED') AND ($3::boolean OR r.requester_id=$2 OR EXISTS
          (SELECT 1 FROM asset_loan_request_approvers a WHERE a.request_id=r.id AND a.approver_id=$2))
        UNION ALL SELECT r.id,'RETURN_REQUEST',u.display_name||'的归还申请',r.created_at,
          JSONB_BUILD_OBJECT('ownerName',u.display_name,'status',r.status,'createdAt',r.created_at,'purpose',l.purpose,
            'items',${reminderItemsSql('asset_loan_return_request_items', 'request_id', 'r')})
        FROM asset_loan_return_requests r JOIN asset_loans l ON l.id=r.loan_id JOIN users u ON u.id=r.requester_id
        WHERE l.semester_id=$1 AND l.status<>'RETURNED' AND r.status IN ('PENDING','APPROVED') AND ($3::boolean OR r.requester_id=$2 OR $4::boolean OR l.issued_by=$2)
        UNION ALL SELECT l.id,'LOAN',u.display_name||'的未归还物资',l.created_at,
          JSONB_BUILD_OBJECT('ownerName',u.display_name,'date',TO_CHAR(l.borrowed_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD'),
            'status',CASE WHEN l.due_at<NOW() THEN 'OVERDUE' ELSE l.status END,'createdAt',l.created_at,'purpose',l.purpose,
            'items',${reminderItemsSql('asset_loan_items', 'loan_id', 'l', true)})
        FROM asset_loans l JOIN users u ON u.id=l.borrower_id WHERE l.semester_id=$1 AND l.status<>'RETURNED'
          AND ($3::boolean OR $4::boolean OR l.issued_by=$2)
        UNION ALL SELECT ts.id,'SESSION',TO_CHAR(ts.session_date,'YYYY-MM-DD')||' · '||ts.name,ts.created_at,
          JSONB_BUILD_OBJECT('date',TO_CHAR(ts.session_date,'YYYY-MM-DD'),'name',ts.name,'scheduledAt',ts.scheduled_at,
            'trainingPeriod',ts.training_period,'status',ts.status,'createdAt',ts.created_at)
        FROM training_sessions ts WHERE ts.semester_id=$1 AND $5::boolean
          AND ts.status IN ('PLANNED','OPEN') AND ts.finalized_at IS NULL
          AND ts.session_date >= (NOW() AT TIME ZONE 'Asia/Shanghai')::date
      ) sources ORDER BY (id=$6::uuid) DESC NULLS LAST,created_at DESC LIMIT 200`,
      [semester.id, actor.id, isAdmin, permission, actor.capabilities.includes('attendance.manage'), sessionId ?? null],
    )).rows;
    // Selection summaries never expose leave reasons or email addresses. Final authority,
    // current routing and recipients are checked again at preview and submit.
    return rows;
  }

  async templates(actor: AuthUser) {
    const { rows } = await this.db.query<NotificationTemplate & { id: string }>(
      'SELECT id,name,title,body FROM notification_templates WHERE user_id=$1 ORDER BY created_at DESC,id', [actor.id],
    );
    return rows;
  }

  async saveTemplate(actor: AuthUser, template: NotificationTemplate) {
    const { name, title, body } = { name: template.name.trim(), title: template.title.trim(), body: template.body.trim() };
    if (!name || (!title && !body)) throw new BadRequestException('请填写模板名称，邮件主题和正文至少填一项');
    const { rows: [saved] } = await this.db.query<NotificationTemplate & { id: string }>(
      `INSERT INTO notification_templates(user_id,name,title,body)
       VALUES($1,$2,$3,$4) ON CONFLICT(user_id,name) DO NOTHING RETURNING id,name,title,body`,
      [actor.id, name, title, body],
    );
    if (!saved) throw new ConflictException('已有同名个人模板，请使用其他名称');
    return saved;
  }

  async deleteTemplate(actor: AuthUser, id: string) {
    const result = await this.db.query('DELETE FROM notification_templates WHERE id=$1 AND user_id=$2', [id, actor.id]);
    if (!result.rowCount) throw new NotFoundException('未找到个人模板');
    return { message: '个人模板已删除' };
  }

  private normalize(draft: NotificationDraft) {
    if (Boolean(draft.sourceType) !== Boolean(draft.sourceId)) throw new BadRequestException('催办事项类型与编号必须同时提供');
    if (draft.sourceType && draft.recipientIds?.length) throw new BadRequestException('催办收件人由当前负责人自动确定');
    const title = draft.title?.trim() ?? '';
    const body = draft.body?.trim() ?? '';
    const customTitle = draft.customTitle?.trim();
    const supplement = draft.supplement?.trim();
    if (!draft.sourceType && (!title || !body)) throw new BadRequestException('请填写通知标题和正文');
    const dueAt = draft.dueAt ? new Date(draft.dueAt).toISOString() : null;
    return { title, body, dueAt, urgent: false, email: true,
      sourceType: draft.sourceType ?? null, sourceId: draft.sourceId ?? null, recipientIds: [...new Set(draft.recipientIds ?? [])].sort(),
      ...(draft.sourceType && customTitle ? { customTitle } : {}),
      ...(draft.sourceType && supplement ? { supplement } : {}),
    };
  }

  private async prepare(actor: AuthUser, draft: NotificationDraft, db: Pick<DatabaseService, 'query'> = this.db) {
    if (actor.role === 'observer') throw new ForbiddenException('参观者不能发送通知');
    const normalized = this.normalize(draft);
    const semester = await this.semester(db);
    const all = await activeNotificationMembers(db, semester.id);
    if (!all.some((m) => m.id === actor.id)) throw new ForbiddenException('发送人不属于当前有效队员');
    let targets;
    let title = normalized.title;
    let body = normalized.body;
    let sourceStatus: string | null = null;
    let sessionSummary: SessionReminderSummary | undefined;
    let sessionContent: { title: string; body: string } | undefined;
    if (draft.sourceType) {
      const resolved = await resolveReminder(db, this.auth, actor, semester.id, all, draft.sourceType, draft.sourceId!);
      targets = resolved.targets;
      title = draft.sourceType === 'SESSION' ? resolved.title : title || resolved.title;
      body = draft.sourceType === 'SESSION' ? resolved.body : body || resolved.body;
      if (draft.sourceType === 'SESSION') sessionContent = { title: resolved.title, body: resolved.body };
      if (normalized.customTitle) title = normalized.customTitle;
      if (normalized.supplement) body += `\n\n补充说明\n${normalized.supplement}`;
      if (Array.from(body).length > 4000) throw new BadRequestException('附上事项信息后正文超过 4000 字，请缩短补充说明');
      sourceStatus = resolved.status;
      sessionSummary = resolved.sessionSummary;
    } else {
      const scoped = await notificationScope(db, actor, semester.id, all);
      if (!normalized.recipientIds.length) throw new BadRequestException('请至少选择一名收件人');
      targets = scoped.filter((m) => normalized.recipientIds.includes(m.id));
      if (targets.length !== normalized.recipientIds.length) throw new ForbiddenException('所选队员已停用、离队或超出管理范围，请重新选择');
    }
    if (draft.sourceType === 'SESSION' && !targets.length) throw new BadRequestException('本场次暂无需要提醒且已填写有效邮箱的队员，已排除请假人员');
    if (targets.length > 500) throw new BadRequestException('单次通知最多选择 500 人');
    if (!notificationMailConfig().enabled) throw new ServiceUnavailableException('邮件服务尚未启用，请联系管理员完成邮箱配置');
    if (!targets.some((member) => usableEmail(member.email))) throw new BadRequestException('所选收件人均未填写有效邮箱，无法发送邮件');
    if (normalized.dueAt && new Date(normalized.dueAt).getTime() <= Date.now()) throw new BadRequestException('截止时间必须晚于当前时间');
    targets.sort((a, b) => a.id.localeCompare(b.id));
    const previewHash = digest({ normalized, title, body, semesterId: semester.id, sourceStatus, sessionSummary,
      targets: targets.map((m) => ({ id: m.id, email: usableEmail(m.email) })) });
    const reminderKey = sessionContent ? sessionReminderKey(sessionContent.title, sessionContent.body) : null;
    const cooling = draft.sourceType ? (await db.query<{ until: string }>(
      `SELECT MAX(n.created_at)+INTERVAL '24 hours' AS until FROM team_notifications n
       JOIN team_notification_recipients r ON r.notification_id=n.id
       WHERE n.source_type=$1 AND n.source_id=$2 AND r.user_id=ANY($3::uuid[])
         AND n.created_at>NOW()-INTERVAL '24 hours'
         AND ($4::boolean=FALSE OR (
           (n.session_reminder_key=$5 OR (n.session_reminder_key IS NULL AND n.title=$6 AND n.body=$7))
           AND r.email_status IN ('QUEUED','SENDING','SUBMITTED','UNKNOWN')))`,
      [draft.sourceType, draft.sourceId, targets.map((m) => m.id), draft.sourceType === 'SESSION',
        reminderKey, sessionContent?.title ?? null, sessionContent?.body ?? null],
    )).rows[0]?.until : null;
    return { normalized, semester, targets, title, body, previewHash, cooling, sessionSummary, reminderKey };
  }

  async preview(actor: AuthUser, draft: NotificationDraft) {
    const p = await this.prepare(actor, draft);
    const mail = notificationMailConfig();
    const recipient = p.targets.find((member) => usableEmail(member.email))!;
    const capabilities = draft.sourceType === 'SESSION' ? await this.auth.getGlobalCapabilities(recipient.id, recipient.role) : [];
    const content = notificationMailContent({ title: p.title, body: p.body, dueAt: p.normalized.dueAt,
      senderName: actor.displayName, publicUrl: mail.publicUrl,
      recipientPath: notificationRecipientPath(draft.sourceType ?? null, draft.sourceId ?? null,
        capabilities.includes('attendance.read.managed'), personalAttendancePath({ role: recipient.role, capabilities })) });
    return { previewHash: p.previewHash, title: p.title, body: p.body, dueAt: p.normalized.dueAt,
      urgent: false, email: true, coolingUntil: p.cooling, semester: p.semester,
      emailPreview: { ...content, fromName: notificationMailSenderName, fromAddress: mail.from,
        recipientName: recipient.displayName, personalizedLinks: draft.sourceType === 'SESSION' },
      total: p.targets.length, emailCount: p.targets.filter((m) => usableEmail(m.email)).length, sessionSummary: p.sessionSummary,
      recipients: p.targets.map((m) => ({ id: m.id, displayName: m.displayName, email: maskEmail(m.email), hasEmail: Boolean(usableEmail(m.email)) })) };
  }

  async send(actor: AuthUser, dto: SubmitNotification) {
    const payloadHash = digest(this.normalize(dto));
    return this.db.transaction(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('team-notification-sender'),hashtext($1))", [actor.id]);
      const existing = (await db.query<{ id: string; payload_hash: string }>(
        'SELECT id,payload_hash FROM team_notifications WHERE sender_id=$1 AND request_id=$2', [actor.id, dto.requestId],
      )).rows[0];
      if (existing) {
        if (existing.payload_hash !== payloadHash) throw new ConflictException('此发送编号已用于不同内容，请重新预览');
        return { id: existing.id, duplicate: true, message: '已恢复先前的发送记录，没有重复发送' };
      }
      if (dto.sourceId) await db.query("SELECT pg_advisory_xact_lock(hashtext('team-notification-source'),hashtext($1))", [dto.sourceId]);
      // Lock the semester before reading scope so a transition cannot interleave
      // notification creation with switching the active roster.
      await db.query("SELECT id FROM semesters WHERE is_active=TRUE FOR SHARE");
      const p = await this.prepare(actor, dto, db);
      if (p.previewHash !== dto.previewHash) throw new ConflictException('收件人、邮箱或事项状态已变化，请重新预览后发送');
      if (p.cooling) throw new ConflictException('该事项的收件人已在 24 小时内收到催办，请稍后再试');
      const rate = (await db.query<{ count: number; repeated: boolean }>(
        `SELECT COUNT(*)::int AS count,COALESCE(BOOL_OR(payload_hash=$2 AND created_at>NOW()-INTERVAL '10 minutes'
           AND ($3::boolean=FALSE OR (title=$4 AND body=$5))),FALSE) AS repeated
         FROM team_notifications WHERE sender_id=$1 AND created_at>NOW()-INTERVAL '1 hour'`,
        [actor.id, payloadHash, dto.sourceType === 'SESSION', p.title, p.body],
      )).rows[0];
      if (rate.count >= 10 || rate.repeated) throw new ConflictException(rate.repeated ? '相同通知刚刚发送过，请查看发送记录' : '发送过于频繁，每小时最多创建 10 批通知');
      const { id } = (await db.query<{ id: string }>(
        `INSERT INTO team_notifications(semester_id,sender_id,request_id,payload_hash,title,body,urgent,due_at,source_type,source_id,email_requested,session_reminder_key)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [p.semester.id, actor.id, dto.requestId, payloadHash, p.title, p.body, false, p.normalized.dueAt,
          dto.sourceType ?? null, dto.sourceId ?? null, true, p.reminderKey],
      )).rows[0];
      for (const member of p.targets) {
        const email = usableEmail(member.email);
        await db.query(`INSERT INTO team_notification_recipients(notification_id,user_id,email_address,email_status,email_reason)
          VALUES($1,$2,$3,$4,$5)`, [id, member.id, email,
          email ? 'QUEUED' : 'SKIPPED', !email ? 'NO_EMAIL' : null]);
      }
      await this.audit(db, actor.id, id, 'notification.send', { title: p.title, recipientCount: p.targets.length, emailRequested: true, sourceType: dto.sourceType ?? null });
      return { id, duplicate: false, message: '邮件已进入发送队列，可在发送记录中查看结果' };
    });
  }

  async list(actor: AuthUser, box: string, page: number) {
    if (!['received', 'sent'].includes(box)) throw new BadRequestException('无效通知分类');
    if (actor.role === 'observer' || box === 'received') return { items: [], hasMore: false };
    const rows = (await this.db.query(
      `SELECT n.id,n.title,n.urgent,n.created_at AS "createdAt",n.due_at AS "dueAt",n.source_type AS "sourceType",u.display_name AS "senderName",
        COUNT(*)::int AS total,COUNT(*) FILTER(WHERE r.acknowledged_at IS NOT NULL)::int AS acknowledged,
        COUNT(*) FILTER(WHERE r.email_status='SUBMITTED')::int AS submitted,
        COUNT(*) FILTER(WHERE r.email_status IN ('QUEUED','SENDING'))::int AS queued,
        COUNT(*) FILTER(WHERE r.email_status='FAILED')::int AS failed,
        COUNT(*) FILTER(WHERE r.email_status='UNKNOWN')::int AS uncertain
       FROM team_notifications n JOIN users u ON u.id=n.sender_id JOIN team_notification_recipients r ON r.notification_id=n.id
       WHERE n.sender_id=$1
       GROUP BY n.id,u.display_name ORDER BY n.created_at DESC,n.id DESC LIMIT 21 OFFSET $2`, [actor.id, (page - 1) * 20],
    )).rows;
    return { items: rows.slice(0, 20), hasMore: rows.length > 20 };
  }

  async detail(actor: AuthUser, id: string) {
    const notification = (await this.db.query<any>(
      `SELECT n.id,n.title,n.body,n.urgent,n.due_at AS "dueAt",n.created_at AS "createdAt",n.sender_id AS "senderId",
       n.source_type AS "sourceType",n.source_id AS "sourceId",n.email_requested AS "emailRequested",u.display_name AS "senderName",
       own.acknowledged_at AS "acknowledgedAt",(own.user_id IS NOT NULL) AS "isRecipient"
       FROM team_notifications n JOIN users u ON u.id=n.sender_id
       LEFT JOIN team_notification_recipients own ON own.notification_id=n.id AND own.user_id=$1
       WHERE n.id=$2 AND n.sender_id=$1`, [actor.id, id],
    )).rows[0];
    if (!notification || actor.role === 'observer') throw new NotFoundException('通知不存在或无权查看');
    const isSender = notification.senderId === actor.id;
    const recipients = (await this.db.query<any>(
      `SELECT u.id,u.display_name AS "displayName",r.acknowledged_at AS "acknowledgedAt",r.email_status AS "emailStatus",
       r.email_reason AS "emailReason",r.email_address AS email,r.attempts,r.submitted_at AS "submittedAt"
       FROM team_notification_recipients r JOIN users u ON u.id=r.user_id WHERE r.notification_id=$1
        AND ($2::boolean OR r.user_id=$3) ORDER BY u.display_name,u.id`, [id, isSender, actor.id],
    )).rows.map((r) => ({ ...r, email: maskEmail(r.email) }));
    return { ...notification, isSender, recipients };
  }

  async acknowledge(actor: AuthUser, id: string) {
    throw new GoneException('站内知悉确认已停用，请直接通过邮件查看通知并办理相关事项');
  }

  async retry(actor: AuthUser, id: string) {
    if (!notificationMailConfig().enabled) throw new ServiceUnavailableException('邮件服务尚未启用');
    return this.db.transaction(async (db) => {
      const row = (await db.query<{ sender_id: string }>('SELECT sender_id FROM team_notifications WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!row || row.sender_id !== actor.id || actor.role === 'observer') throw new NotFoundException('无权操作此发送记录');
      const result = await db.query(`UPDATE team_notification_recipients SET email_status='QUEUED',email_reason=NULL,next_attempt_at=NOW(),updated_at=NOW()
        WHERE notification_id=$1 AND email_status='FAILED' AND attempts<6 AND updated_at<NOW()-INTERVAL '1 minute' RETURNING user_id`, [id]);
      if (!result.rowCount) throw new BadRequestException('没有可重试的失败邮件，或仍在一分钟冷却期内；结果不确定的邮件不会重发');
      await this.audit(db, actor.id, id, 'notification.retry', { count: result.rowCount });
      return { message: `${result.rowCount} 封失败邮件已重新排队，发送前将再次检查事项和收件人状态` };
    });
  }

  private audit(db: PoolClient, actorId: string, id: string, action: string, details: unknown) {
    return db.query(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'team_notification',$3,$4::jsonb)`,
      [actorId, action, id, JSON.stringify(details)]);
  }
}
