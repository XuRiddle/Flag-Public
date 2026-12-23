import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import { ConflictException } from '@nestjs/common';
import { outsideDeparturePeriodSql } from './member-departure';
import { achievementFactors, attendanceLabels, manualEventPoints, type AchievementLevel, type AttendanceStatus } from './scoring-policy';
import { taskExceptionPoints, taskLeaveRule, taskRuleSnapshot, type TaskSize } from './task-policy';
import { policyAttendancePoints, policyLeavePoints, policyPenalty, trainingLeaveRule, type VolunteerPolicy } from './volunteer-policy';
import type { MemberType } from './types';
import { scoreSections } from './score-settings';

type Group = 'training' | 'tasks' | 'leave' | 'incidents' | 'manual';
interface Entry {
  id: string;
  userId: string;
  eventId: string | null;
  priorVersion: string;
  memberType: MemberType;
  date: string;
  original: number;
  description: string;
}
interface Attendance extends Entry {
  sessionId: string;
  sessionType: 'TRAINING' | 'TASK';
  period: 'WEEKDAY' | 'WEEKEND' | 'SPECIAL' | 'TASK';
  size: TaskSize | null;
  status: AttendanceStatus;
  sick: boolean | null;
  posted: boolean;
  reversed: boolean;
  linked: boolean;
}
interface Manual extends Entry {
  eventType: string;
  level: AchievementLevel | null;
}
export interface ScoreChange extends Entry {
  key: string;
  points: number;
  posted: boolean;
  eventType: string;
  sessionId?: string;
  sessionType?: string;
  size?: string | null;
}

const reasons = { DEDUCTION_TRAINING_LATE: 'UNEXCUSED_LATE', DEDUCTION_ABSENT: 'ABSENT', DEDUCTION_TASK_LATE: 'TASK_LATE' } as const;

function attendanceScore(config: VolunteerPolicy, row: Attendance): { group: Group; points: number } | null {
  const present = row.status === 'PRESENT';
  if (row.size) {
    const rule = taskRuleSnapshot(config, '', row.size);
    return { group: 'tasks', points: present ? rule.points : taskExceptionPoints(rule) };
  }
  if (present) {
    if (row.period === 'TASK') return null; // A legacy task has no size or award.
    const points = row.period === 'SPECIAL' ? config.specialTrainingReward ?? 0 : config.normalTrainingScores[row.period];
    return { group: 'training', points };
  }
  if (row.status === 'LEAVE_APPROVED' || row.status === 'LEAVE_PERSONAL' || row.status === 'LEAVE_SICK') {
    if (row.period === 'TASK' || (row.status === 'LEAVE_APPROVED' && row.sick === null)) return null;
    const sick = row.status === 'LEAVE_SICK' || (row.status === 'LEAVE_APPROVED' && row.sick);
    return { group: 'leave', points: policyLeavePoints(config, row.memberType, row.period, sick ? 'SICK' : 'PRIVATE') };
  }
  return { group: 'incidents', points: policyAttendancePoints(config, row.memberType, row.status) };
}

// Match attendance decisions, not current accounts. Archived members retain
// their term identity, including former members whose logins are disabled.
export async function scoringChanges(client: PoolClient, semesterId: string, config: VolunteerPolicy, archived: boolean,
  groups?: Set<Group>) {
  const members = archived ? 'semester_final_results' : 'semester_memberships';
  const changes: ScoreChange[] = [];
  let skippedRecords = 0;
  const attendance = await client.query<Attendance>(
    `SELECT a.id,a.user_id AS "userId",m.member_type AS "memberType",t.id AS "sessionId",t.session_type AS "sessionType",
      t.training_period period,t.task_size size,t.name description,t.session_date::text date,a.status,
      a.score_points::float8 original,a.policy_version AS "priorVersion", t.finalized_at IS NOT NULL AS posted,
      COALESCE(b.sick,lr.sick) sick,a.score_event_id AS "eventId",
      (e.id IS NOT NULL AND e.source_type='attendance_record' AND e.source_id=a.id AND e.user_id=a.user_id
         AND e.semester_id=t.semester_id AND e.points=a.score_points) AS linked,
      EXISTS(SELECT 1 FROM score_events rev WHERE rev.reversed_event_id=e.id) reversed
     FROM training_sessions t JOIN attendance_records a ON a.session_id=t.id
     JOIN ${members} m ON m.semester_id=t.semester_id AND m.user_id=a.user_id
     LEFT JOIN score_events e ON e.id=a.score_event_id
     LEFT JOIN attendance_leave_basis b ON b.attendance_id=a.id
     LEFT JOIN LATERAL (
       SELECT CASE WHEN count(*)=1 THEN bool_and(l.leave_type='SICK') END sick
       FROM leave_requests l WHERE l.user_id=a.user_id AND l.status='APPROVED' AND l.semester_id=t.semester_id
       AND (l.training_session_id=t.id OR (l.training_session_id IS NULL AND l.training_date=t.session_date AND t.session_type='TRAINING'))
     ) lr ON a.status='LEAVE_APPROVED' AND b.attendance_id IS NULL
     WHERE t.semester_id=$1 AND t.status<>'CANCELLED' AND ($2::boolean=FALSE OR t.finalized_at IS NOT NULL)
       AND (a.score_event_id IS NOT NULL OR ${outsideDeparturePeriodSql('t','a.user_id')})
     ORDER BY a.id`, [semesterId, archived]);
  for (const row of attendance.rows) {
    const next = attendanceScore(config, row);
    if (next && groups && !groups.has(next.group)) continue;
    if (!next || row.reversed || (row.eventId ? !row.linked : row.posted && row.original !== 0)) {
      skippedRecords++;
      continue;
    }
    if (next.points === row.original) continue;
    const present = row.status === 'PRESENT';
    const eventType = row.size && present ? `TASK_${row.size}_PRESENT` :
      row.period === 'SPECIAL' && present ? 'SPECIAL_TRAINING_PRESENT' : row.status;
    changes.push({
      key: 'a:' + row.id, id: row.id, eventId: row.eventId, userId: row.userId, date: row.date,
      original: row.original, priorVersion: row.priorVersion, memberType: row.memberType,
      points: next.points, posted: row.posted, eventType, sessionId: row.sessionId, size: row.size,
      sessionType: row.sessionType, description: row.description + ' · ' + attendanceLabels[row.status],
    });
  }
  if (!groups || groups.has('manual') || groups.has('incidents')) {
    const manual = await client.query<Manual>(
      `SELECT e.id,e.user_id AS "userId",e.id AS "eventId",e.event_type AS "eventType",e.description,
        e.points::float8 original,e.policy_version AS "priorVersion",e.occurred_on::text date,
        COALESCE(e.metadata->>'memberType',m.member_type) AS "memberType",e.metadata->>'achievementLevel' AS level
       FROM score_events e JOIN ${members} m ON m.semester_id=e.semester_id AND m.user_id=e.user_id
       WHERE e.semester_id=$1 AND e.source_type IN ('manual_event','manual_deduction')
         AND e.event_type NOT IN ('MANUAL_ADJUSTMENT','DEDUCTION_OTHER') AND e.reversed_event_id IS NULL
         AND NOT EXISTS(SELECT 1 FROM score_events r WHERE r.reversed_event_id=e.id)
       ORDER BY e.id`, [semesterId]);
    for (const row of manual.rows) {
      let points: number;
      if (Object.hasOwn(reasons,row.eventType)) {
        if (groups && !groups.has('incidents')) continue;
        points = policyPenalty(config, row.memberType, reasons[row.eventType as keyof typeof reasons]);
      } else if (Object.hasOwn(config.manualScores,row.eventType)) {
        if (groups && !groups.has('manual')) continue;
        if (row.eventType.includes('COMPETITION') && (!row.level || !Object.hasOwn(achievementFactors,row.level))) {
          skippedRecords++; continue;
        }
        points = manualEventPoints(row.memberType, row.eventType as keyof typeof config.manualScores, row.level ?? undefined, undefined, config);
      } else { skippedRecords++; continue; }
      if (points !== row.original) changes.push({ ...row, key: 'e:' + row.id, posted: true, points });
    }
  }
  return { changes, skippedRecords };
}

export async function revalueCurrent(client: PoolClient, semesterId: string, actor: string, version: string,
  before: VolunteerPolicy, config: VolunteerPolicy) {
  const old = scoreSections(before), next = scoreSections(config);
  const groups = new Set((['tasks','training','leave','manual','incidents'] as const).filter(k => !isDeepStrictEqual(old[k], next[k])));
  if (!groups.size) return { changedRecords: 0, skippedRecords: 0, awardedSpecialAttendances: 0 };

  // Both pending leave decisions and subsequent automated closures must use
  // the new scoring schedule without changing dates, participants or attendance.
  if (groups.has('training') || groups.has('leave') || groups.has('tasks')) {
    const rules = [];
    if (groups.has('training') || groups.has('leave')) {
      for (const period of ['WEEKDAY','WEEKEND','SPECIAL'] as const) {
        rules.push({period, rule:trainingLeaveRule(config,version,period), task:null});
      }
    }
    if (groups.has('tasks')) {
      for (const size of ['LARGE','SMALL'] as const) {
        const task=taskRuleSnapshot(config,version,size);
        rules.push({ period:size, rule:taskLeaveRule(task), task });
      }
    }
    await client.query(`WITH rules AS (SELECT * FROM jsonb_to_recordset($2::jsonb) r(period text,rule jsonb,task jsonb)),
      updated AS (
        UPDATE training_sessions s SET
          leave_rule_snapshot=CASE WHEN s.session_type='TRAINING' THEN r.rule ELSE s.leave_rule_snapshot END,
          task_rule_snapshot=r.task,revision=revision+1
        FROM rules r WHERE s.semester_id=$1 AND s.status<>'CANCELLED'
          AND COALESCE(s.task_size,s.training_period)=r.period
        RETURNING s.id,r.rule,s.finalized_at)
      UPDATE leave_requests l SET leave_rule_snapshot=u.rule FROM updated u
      WHERE l.training_session_id=u.id AND u.finalized_at IS NULL AND l.status IN ('PENDING','APPROVED')`,
      [semesterId,JSON.stringify(rules)]);
  }

  const {changes, skippedRecords} = await scoringChanges(client,semesterId,config,false,groups);
  if (changes.length) {
    const payload=JSON.stringify(changes);
    // Preserve the old amount and version before replacing a linked ledger line.
    // A sign change must move the whole amount between additions and deductions.
    await client.query(`INSERT INTO scoring_revaluations(semester_id,policy_version,actor_id,changes)
      VALUES($1,$2,$3,$4::jsonb)`, [semesterId,version,actor,payload]);
    const existing=await client.query(`UPDATE score_events e SET points=x.points,policy_version=$2
      FROM jsonb_to_recordset($1::jsonb) x("eventId" uuid,points numeric,original numeric)
      WHERE e.id=x."eventId" AND e.points=x.original AND e.semester_id=$3`,[payload,version,semesterId]);
    if (existing.rowCount!==changes.filter(c=>c.eventId).length) throw new ConflictException('计分流水发生变化，请重新核对');
    await client.query(`WITH edits AS (
        SELECT * FROM jsonb_to_recordset($1::jsonb) x(id uuid,"userId" uuid,"sessionId" uuid,points numeric,posted boolean,
          "eventId" uuid,"eventType" text,description text,date date,"sessionType" text,size text)
        WHERE "sessionId" IS NOT NULL
      ), posted AS (
        INSERT INTO score_events(semester_id,user_id,source_type,source_id,event_type,points,description,policy_version,occurred_on,created_by,metadata)
        SELECT $2,"userId",'attendance_record',id,"eventType",points,left(description,240),$3,date,$4,
          jsonb_build_object('trainingSessionId',"sessionId",'sessionType',"sessionType",'taskSize',size,'recalculated',true)
        FROM edits WHERE posted AND "eventId" IS NULL AND points<>0
        RETURNING id,source_id
      )
      UPDATE attendance_records a SET score_points=x.points,policy_version=$3,score_event_id=COALESCE(p.id,x."eventId")
      FROM edits x LEFT JOIN posted p ON p.source_id=x.id WHERE a.id=x.id`,[payload,semesterId,version,actor]);
  }
  return {changedRecords:changes.length,skippedRecords,
    awardedSpecialAttendances:changes.filter(c=>c.eventType==='SPECIAL_TRAINING_PRESENT' && !c.eventId).length};
}
