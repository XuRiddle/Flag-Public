import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  automaticCloseAt, automaticSealAt, automaticallyClosable, automaticallySealable, automationSettingsJoin,
  eligibleForAutomation, type AutomatedSessionType,
} from './attendance-automation';
import { assertNoManualIncident } from './deduction-duplicates';
import { DatabaseService } from './database.service';
import { ScoringConfigService } from './scoring-config.service';
import { hasPendingSessionLeaves, settleSession } from './session-settlement';
import { frozenTrainingRosterSql, trainingAudienceSql } from './training-audience';
import { outsideDeparturePeriodSql } from './member-departure';
import { taskExceptionPoints, type TaskRule } from './task-policy';
import type { TrainingLeaveRule, TrainingPeriod } from './training-policy';
import type { MemberType } from './types';
import { snapshotLeavePoints, trainingLeaveRule } from './volunteer-policy';

interface SessionRow {
  id: string; semester_id: string; session_date: string; training_period: TrainingPeriod;
  session_type: AutomatedSessionType;
  task_rule_snapshot: TaskRule | null;
  closed_at: string | null; created_by: string | null;
  leave_rule_snapshot: TrainingLeaveRule | null;
}

interface UnrecordedMember {
  id: string; member_type: MemberType; leave_type: string | null;
  leave_rule_snapshot: TrainingLeaveRule | null; reviewed_by: string | null;
}

export interface ProcessingResult {
  closed: number;
  finalized: number;
  pending: number;
  failed: number;
  interrupted: boolean;
}

const dueConditions = {
  close: `${automaticallyClosable} AND ${automaticCloseAt} <= NOW()`,
  seal: `${automaticallySealable} AND ${automaticSealAt} <= NOW()`,
};

@Injectable()
export class TrainingLifecycleService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TrainingLifecycleService.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  private running?: Promise<ProcessingResult>;
  private readonly failures = new Map<string, string>();

  constructor(private readonly db: DatabaseService, private readonly policies: ScoringConfigService) {}

  onApplicationBootstrap() {
    // Integration tests call runDue explicitly against their disposable database.
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => { void this.runDue(); }, 60_000);
    this.timer.unref();
    void this.runDue();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async runDue({ sessionType }: { sessionType?: AutomatedSessionType } = {}) {
    // A settings save must check its own scope against the newly committed deadlines.
    // Timer ticks can coalesce, but concurrent saves must not share each other's results.
    while (sessionType && this.running) await this.running;
    this.running ??= this.scanDue(sessionType).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async scanDue(sessionType?: AutomatedSessionType): Promise<ProcessingResult> {
    const result = { closed: 0, finalized: 0, pending: 0, failed: 0, interrupted: false };
    try {
      for (const mode of ['close', 'seal'] as const) {
        let cursor: string | null = null;
        while (true) {
          const rows: { rows: { id: string }[] } = await this.db.query<{ id: string }>(
            `SELECT ts.id FROM training_sessions ts JOIN semesters s ON s.id = ts.semester_id
             ${automationSettingsJoin}
             WHERE ${eligibleForAutomation}
               AND ($2::varchar IS NULL OR ts.session_type=$2)
               AND ($1::uuid IS NULL OR ts.id > $1::uuid)
               AND ${dueConditions[mode]}
             ORDER BY ts.id LIMIT 100`, [cursor, sessionType ?? null],
          );
          if (!rows.rows.length) break;
          for (const row of rows.rows) {
            const outcome = await this.process(row.id, mode);
            if (outcome) result[outcome]++;
          }
          cursor = rows.rows[rows.rows.length - 1].id;
        }
      }
    } catch (error) {
      result.interrupted = true;
      this.logger.error(`考勤场次定时检查失败：${(error as Error).message}`);
    }
    return result;
  }

  private async process(id: string, mode: 'close' | 'seal') {
    const key = `${mode}:${id}`;
    try {
      const outcome = await this.db.transaction(async (client) => {
        // Attendance, leave and semester writes use this same lock order.
        await client.query(`SELECT s.id FROM semesters s JOIN training_sessions ts ON ts.semester_id = s.id
          WHERE ts.id = $1 FOR UPDATE OF s`, [id]);
        // Recheck both status and deadlines while locking the session and settings.
        const session = (await client.query<SessionRow>(
          `SELECT ts.*, TO_CHAR(ts.session_date, 'YYYY-MM-DD') AS session_date
           FROM training_sessions ts JOIN semesters s ON s.id=ts.semester_id ${automationSettingsJoin}
           WHERE ts.id=$1 AND ${eligibleForAutomation} AND ${dueConditions[mode]}
           FOR UPDATE OF ts FOR SHARE OF automation`, [id],
        )).rows[0];
        if (!session) return;
        if (mode === 'seal' && await hasPendingSessionLeaves(client, id)) return 'pending' as const;
        // Manually closed tasks can still be missing records at the seal deadline.
        const defaultedCount = session.session_type === 'TASK'
          ? await this.completeTask(client, session)
          : mode === 'close' ? await this.completeTraining(client, session) : 0;
        if (mode === 'close') {
          await client.query(`UPDATE training_sessions SET status = 'CLOSED', closed_at = NOW(),
            updated_at = NOW(), revision = revision + 1 WHERE id = $1`, [id]);
        } else {
          await settleSession(client, id, null);
        }
        const action = mode === 'close' ? 'attendance.session.auto_close' : 'attendance.session.auto_finalize';
        await client.query(`INSERT INTO audit_logs(actor_id, action, entity_type, entity_id, details)
          VALUES (NULL, $1, 'training_session', $2, $3::jsonb)`,
        [action, id, JSON.stringify({ automatic: true, sessionType: session.session_type, defaultedCount,
          closedAt: mode === 'seal' ? session.closed_at : undefined })]);
        return mode === 'close' ? 'closed' as const : 'finalized' as const;
      });
      if (outcome === 'closed' || outcome === 'finalized') this.logger.log(`考勤场次已自动${mode === 'close' ? '保存并关闭' : '封账'}：${id}`);
      this.failures.delete(key);
      return outcome;
    } catch (error) {
      const message = (error as Error).message;
      if (this.failures.get(key) !== message) this.logger.warn(`考勤场次自动${mode === 'close' ? '关闭' : '封账'}失败 ${id}：${message}`);
      this.failures.set(key, message);
      return 'failed' as const;
    }
  }

  private async completeTask(client: PoolClient, session: SessionRow) {
    const rule = session.task_rule_snapshot;
    if (!rule?.version || !Number.isFinite(rule.points) || !Number.isFinite(taskExceptionPoints(rule))) {
      throw new Error('任务计分规则缺失或不完整');
    }
    // Only the published roster can earn credit. Existing entries, including
    // exceptions and approved leaves transferred from a training, always win.
    const result = await client.query(
      `INSERT INTO attendance_records(session_id,user_id,status,notes,recorded_by,score_points,policy_version,notified_at)
       SELECT ts.id,tp.user_id,
         CASE WHEN approved.id IS NULL THEN 'PRESENT' ELSE 'LEAVE_APPROVED' END,
         CASE WHEN approved.id IS NULL THEN '到期自动保存，未人工登记，默认正常出任务' ELSE '请假审批自动同步' END,
         COALESCE(ts.created_by,approved.reviewed_by,tp.user_id),
         CASE WHEN approved.id IS NULL THEN $2::numeric ELSE $4::numeric END,$3,NOW()
       FROM training_sessions ts
       JOIN training_session_participants tp ON tp.session_id=ts.id
       LEFT JOIN leave_requests approved ON approved.training_session_id=ts.id
         AND approved.user_id=tp.user_id AND approved.status='APPROVED'
       WHERE ts.id=$1 AND ${outsideDeparturePeriodSql('ts', 'tp.user_id', true)}
         AND NOT EXISTS (SELECT 1 FROM attendance_records ar WHERE ar.session_id=ts.id AND ar.user_id=tp.user_id)
       ON CONFLICT (session_id,user_id) DO NOTHING`,
      [session.id, rule.points, rule.version, taskExceptionPoints(rule)],
    );
    return result.rowCount ?? 0;
  }

  private async completeTraining(client: PoolClient, session: SessionRow) {
    const ambiguous = await client.query(
      `SELECT 1 FROM leave_requests lr JOIN training_sessions ts ON ts.id = $1
       WHERE lr.semester_id = ts.semester_id AND lr.training_date = ts.session_date
         AND lr.training_session_id IS NULL AND lr.status = 'APPROVED'
         AND ${trainingAudienceSql('ts', 'lr.user_id')}
         AND EXISTS (SELECT 1 FROM training_sessions other
           WHERE other.id <> ts.id AND other.semester_id = ts.semester_id
             AND other.session_date = ts.session_date AND other.session_type = 'TRAINING'
             AND other.status <> 'CANCELLED' AND ${trainingAudienceSql('other', 'lr.user_id')})
       LIMIT 1`, [session.id],
    );
    if (ambiguous.rowCount) throw new Error('存在同日归属不明确的旧版已批准请假，请先核对场次关联');
    const policy = await this.policies.get(session.semester_id, client);
    const members = await client.query<UnrecordedMember>(
      `SELECT u.id, sm.member_type, approved.leave_type, approved.leave_rule_snapshot, approved.reviewed_by
       FROM training_sessions ts
       JOIN semester_memberships sm ON sm.semester_id = ts.semester_id
       JOIN users u ON u.id = sm.user_id
       LEFT JOIN attendance_records ar ON ar.session_id = ts.id AND ar.user_id = u.id
       LEFT JOIN LATERAL (
         SELECT lr.leave_type, lr.leave_rule_snapshot, lr.reviewed_by
         FROM leave_requests lr WHERE lr.user_id = u.id AND lr.status = 'APPROVED'
           AND (lr.training_session_id = ts.id OR
             (lr.training_session_id IS NULL AND lr.semester_id = ts.semester_id
               AND lr.training_date = ts.session_date))
         ORDER BY (lr.training_session_id = ts.id) DESC, lr.updated_at DESC LIMIT 1
       ) approved ON TRUE
       WHERE ts.id = $1 AND ar.id IS NULL
         AND (${frozenTrainingRosterSql('ts')} OR (sm.is_active = TRUE AND u.is_active = TRUE
           AND sm.member_type IN ('reserve_first', 'reserve_second', 'formal')
           AND (u.joined_on IS NULL OR u.joined_on <= ts.session_date)
           AND (u.left_on IS NULL OR u.left_on >= ts.session_date)))
         AND ${trainingAudienceSql('ts', 'u.id')} AND ${outsideDeparturePeriodSql('ts', 'u.id', true)}
       ORDER BY u.id`, [session.id],
    );
    let defaultedCount = 0;
    for (const member of members.rows) {
      const approved = Boolean(member.leave_type);
      const rule = approved
        ? member.leave_rule_snapshot ?? session.leave_rule_snapshot
          ?? trainingLeaveRule(policy.config, policy.version, session.training_period)
        : null;
      const points = rule ? snapshotLeavePoints(rule, member.member_type, member.leave_type!) : session.leave_rule_snapshot?.presentPoints ?? 0;
      if (approved && points) await assertNoManualIncident(client, session.semester_id, member.id, session.session_date, 'TRAINING');
      await client.query(
        `INSERT INTO attendance_records(session_id, user_id, status, notes, recorded_by,
           score_points, policy_version, notified_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (session_id, user_id) DO NOTHING`,
        [session.id, member.id, approved ? 'LEAVE_APPROVED' : 'PRESENT',
          approved ? '请假审批自动同步' : '到期自动保存，未人工登记，默认正常出勤',
          session.created_by ?? member.reviewed_by ?? member.id, points, rule?.version ?? session.leave_rule_snapshot?.version ?? policy.version,
          approved || points ? new Date() : null],
      );
      defaultedCount++;
    }
    return defaultedCount;
  }
}
