import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import { AuthorizationService } from './authorization';
import { DatabaseService } from './database.service';
import { activeNotificationMembers, freshNotificationActor, notificationScope, resolveReminder } from './notification-audience';
import { classifyMailError, notificationMailConfig, type ReminderSource, usableEmail } from './notification-policy';
import { notificationMailContent, notificationMailSenderName, notificationRecipientPath, sessionReminderKey } from './notification-mail-content';
import type { NotificationImage } from './notification-images';
import { personalAttendancePath } from './scoring-access';

interface QueuedMail {
  notificationId: string; userId: string; email: string; title: string; body: string;
  dueAt: string | null; scheduledAt: string | null; senderId: string; senderName: string; semesterId: string;
  sourceType: ReminderSource | null; sourceId: string | null; attempts: number;
  sessionReminderKey: string | null;
  recipientPath?: string;
}

@Injectable()
export class MailDeliveryService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MailDeliveryService.name);
  private readonly config = notificationMailConfig();
  private readonly transport = this.config.enabled ? createTransport({
    host: this.config.host, port: this.config.port, secure: !this.config.test && this.config.port === 465,
    requireTLS: !this.config.test && this.config.port === 587, ignoreTLS: this.config.test,
    auth: { user: this.config.from, pass: this.config.password },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false,
  }) : null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private stopping = false;
  private lastFailure = '';

  constructor(private readonly db: DatabaseService, private readonly auth: AuthorizationService) {}

  onApplicationBootstrap() {
    if (!this.config.enabled) return;
    this.timer = setInterval(() => { void this.runDue(); }, Math.min(this.config.intervalMs, 60000));
    this.timer.unref();
    void this.runDue();
  }

  onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.transport?.close();
  }

  async runDue() {
    if (!this.transport || this.running || this.stopping) return;
    this.running = true;
    try {
      // Skip obsolete jobs promptly without consuming the SMTP quota.
      for (let index = 0; index < 20 && !this.stopping; index++) {
        const claimed = await this.claim();
        if (!claimed) break;
        if (claimed === 'SKIPPED') continue;
        await this.deliver(claimed.mail, claimed.images, claimed.attemptId);
        break;
      }
      this.lastFailure = '';
    } catch {
      // Never log SMTP responses, credentials, addresses or message contents.
      if (!this.lastFailure) this.logger.error('邮件队列处理失败；待发任务已保留，发送中断任务将标记为结果不确定');
      this.lastFailure = 'queue';
    } finally { this.running = false; }
  }

  private async claim() {
    return this.db.transaction(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('notification-mail-worker'))");
      // A crashed sender may have completed SMTP DATA. Do not resend its lease.
      await db.query(`WITH expired AS (
        UPDATE team_notification_recipients SET email_status='UNKNOWN',email_reason='SMTP_UNCERTAIN',updated_at=NOW()
        WHERE email_status='SENDING' AND updated_at<NOW()-INTERVAL '10 minutes' RETURNING notification_id,user_id
      ) UPDATE notification_email_attempts a SET outcome='UNKNOWN',reason='SMTP_UNCERTAIN',finished_at=NOW()
        FROM expired e WHERE a.notification_id=e.notification_id AND a.user_id=e.user_id AND a.outcome='SENDING'`);
      const limits = (await db.query<{ count: number; recent: boolean }>(
        `SELECT COUNT(*) FILTER(WHERE started_at>=((NOW() AT TIME ZONE 'Asia/Shanghai')::date::timestamp AT TIME ZONE 'Asia/Shanghai'))::int AS count,
          COALESCE(BOOL_OR(started_at>NOW()-$1::int*INTERVAL '1 millisecond'),FALSE) AS recent
         FROM notification_email_attempts WHERE started_at>=LEAST(
          ((NOW() AT TIME ZONE 'Asia/Shanghai')::date::timestamp AT TIME ZONE 'Asia/Shanghai'),NOW()-INTERVAL '1 hour')`, [this.config.intervalMs],
      )).rows[0];
      if (limits.count >= this.config.dailyLimit || limits.recent) return null;
      const paused = await db.query(`SELECT 1 FROM notification_email_attempts
        WHERE reason IN ('SMTP_AUTH','SMTP_TEMPORARY') AND started_at>NOW()-INTERVAL '15 minutes' LIMIT 1`);
      if (paused.rowCount) return null;
      const mail = (await db.query<QueuedMail>(
        `SELECT r.notification_id AS "notificationId",r.user_id AS "userId",r.email_address AS email,r.attempts,
          n.title,n.body,n.due_at AS "dueAt",n.scheduled_at AS "scheduledAt",n.sender_id AS "senderId",
          n.semester_id AS "semesterId",n.source_type AS "sourceType",n.source_id AS "sourceId",u.display_name AS "senderName",
          n.session_reminder_key AS "sessionReminderKey"
         FROM team_notification_recipients r JOIN team_notifications n ON n.id=r.notification_id JOIN users u ON u.id=n.sender_id
         WHERE r.email_status='QUEUED' AND r.next_attempt_at<=NOW() AND n.cancelled_at IS NULL
           AND (n.scheduled_at IS NULL OR n.scheduled_at<=NOW())
         ORDER BY r.next_attempt_at,r.notification_id,r.user_id LIMIT 1 FOR UPDATE OF r SKIP LOCKED`,
      )).rows[0];
      if (!mail) return null;
      let reason: string | null = null;
      let sessionContent: { title: string; body: string } | undefined;
      const semester = (await db.query("SELECT id FROM semesters WHERE id=$1 AND is_active=TRUE AND status IN ('ACTIVE','REVIEW')", [mail.semesterId])).rows[0];
      const actor = await freshNotificationActor(db, this.auth, mail.senderId);
      const members = semester ? await activeNotificationMembers(db, mail.semesterId) : [];
      const member = members.find((m) => m.id === mail.userId);
      if (!semester) reason = 'SEMESTER_INACTIVE';
      else if (!actor || !members.some((m) => m.id === actor.id)) reason = 'SENDER_INACTIVE';
      else if (!member) reason = 'RECIPIENT_INACTIVE';
      else if (!usableEmail(member.email) || usableEmail(member.email) !== mail.email) reason = 'EMAIL_CHANGED';
      else if (mail.sourceType) {
        try {
          const resolved = await resolveReminder(db, this.auth, actor, mail.semesterId, members, mail.sourceType, mail.sourceId!);
          if (!resolved.targets.some((m) => m.id === mail.userId)) reason = mail.sourceType === 'SESSION' ? 'PARTICIPATION_EXEMPT' : 'ROUTING_CHANGED';
          else if (mail.sourceType === 'SESSION') {
            sessionContent = { title: resolved.title, body: resolved.body };
            const changed = mail.sessionReminderKey
              ? sessionReminderKey(resolved.title, resolved.body) !== mail.sessionReminderKey
              : resolved.title !== mail.title || resolved.body !== mail.body;
            if (changed) reason = 'SESSION_CHANGED';
          }
        } catch (error) {
          // Business decisions are skip conditions; database/network failures
          // must roll back rather than silently discarding a queued message.
          if (error instanceof Error && 'getStatus' in error && typeof error.getStatus === 'function'
            && [400, 403, 404].includes(error.getStatus())) reason = 'SOURCE_RESOLVED';
          else throw error;
        }
      } else if (!(await notificationScope(db, actor, mail.semesterId, members)).some((m) => m.id === mail.userId)) reason = 'SCOPE_CHANGED';
      if (!reason && mail.sourceType) {
        // A queued reminder may be delayed by mail quotas. Check actual attempts once either batch was scheduled.
        const recent = await db.query(`SELECT 1 FROM team_notifications n
          JOIN team_notification_recipients r ON r.notification_id=n.id
          WHERE n.id<>$1 AND n.source_type=$2 AND n.source_id=$3 AND r.user_id=$4
            AND ($5::boolean OR n.scheduled_at IS NOT NULL) AND n.cancelled_at IS NULL
            AND r.email_status IN ('SENDING','SUBMITTED','UNKNOWN')
            AND COALESCE(r.submitted_at,r.updated_at)>NOW()-INTERVAL '24 hours'
            AND ($2<>'SESSION' OR n.session_reminder_key=$6 OR (n.session_reminder_key IS NULL AND n.title=$7 AND n.body=$8))
          LIMIT 1`, [mail.notificationId, mail.sourceType, mail.sourceId, mail.userId, mail.scheduledAt !== null,
          mail.sessionReminderKey ?? (sessionContent ? sessionReminderKey(sessionContent.title, sessionContent.body) : null),
          sessionContent?.title ?? null, sessionContent?.body ?? null]);
        if (recent.rowCount) reason = 'REMINDER_COOLDOWN';
      }
      if (reason) {
        await db.query(`UPDATE team_notification_recipients SET email_status='SKIPPED',email_reason=$3,updated_at=NOW()
          WHERE notification_id=$1 AND user_id=$2`, [mail.notificationId, mail.userId, reason]);
        return 'SKIPPED' as const;
      }
      if (mail.sourceType === 'SESSION') {
        const capabilities = await this.auth.getGlobalCapabilities(member!.id, member!.role);
        mail.recipientPath = notificationRecipientPath(mail.sourceType, mail.sourceId,
          capabilities.includes('attendance.read.managed'), personalAttendancePath({ role: member!.role, capabilities }));
      }
      const images = (await db.query<NotificationImage>(
        `SELECT position,filename,content_type AS "contentType",content
         FROM notification_images WHERE notification_id=$1 ORDER BY position`, [mail.notificationId],
      )).rows;
      await db.query(`UPDATE team_notification_recipients SET email_status='SENDING',attempts=attempts+1,updated_at=NOW()
        WHERE notification_id=$1 AND user_id=$2`, [mail.notificationId, mail.userId]);
      const attemptId = (await db.query<{ id: string }>(
        'INSERT INTO notification_email_attempts(notification_id,user_id) VALUES($1,$2) RETURNING id', [mail.notificationId, mail.userId],
      )).rows[0].id;
      return { mail: { ...mail, attempts: mail.attempts + 1 }, images, attemptId };
    });
  }

  private async deliver(mail: QueuedMail, images: NotificationImage[], attemptId: string) {
    const content = notificationMailContent(
      { ...mail, publicUrl: this.config.publicUrl,
        recipientPath: mail.recipientPath ?? notificationRecipientPath(mail.sourceType, mail.sourceId) },
      { notificationId: mail.notificationId, images },
    );
    let result: { status: 'SUBMITTED' | 'FAILED' | 'UNKNOWN' | 'QUEUED'; reason: string | null };
    try {
      const info = await this.transport!.sendMail({
        from: { name: notificationMailSenderName, address: this.config.from }, to: mail.email,
        ...content,
        messageId: `<${mail.notificationId}.${mail.userId}@${this.config.from.split('@')[1]}>`,
        headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
        disableFileAccess: true, disableUrlAccess: true,
      });
      result = info.accepted?.length ? { status: 'SUBMITTED', reason: null } : { status: 'FAILED', reason: 'SMTP_REJECTED' };
    } catch (error) {
      const failure = classifyMailError(error);
      result = { status: failure.retry && mail.attempts < 3 ? 'QUEUED' : failure.status, reason: failure.reason };
    }
    await this.db.transaction(async (db) => {
      await db.query(`UPDATE team_notification_recipients SET email_status=$3::varchar,email_reason=$4,updated_at=NOW(),
        submitted_at=CASE WHEN $3::varchar='SUBMITTED' THEN NOW() ELSE submitted_at END,
        next_attempt_at=NOW()+$5::int*INTERVAL '1 second'
        WHERE notification_id=$1 AND user_id=$2 AND email_status='SENDING'`,
        [mail.notificationId, mail.userId, result.status, result.reason, 60 * (2 ** Math.min(mail.attempts - 1, 5))]);
      await db.query(`UPDATE notification_email_attempts SET outcome=$2,reason=$3,finished_at=NOW() WHERE id=$1 AND outcome='SENDING'`,
        [attemptId, result.status === 'QUEUED' ? 'FAILED' : result.status, result.reason]);
    });
  }
}
