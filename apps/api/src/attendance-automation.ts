// Anchor both deadlines to the Shanghai session day. closed_at records what
// happened, including manual or delayed closure, and never shifts the schedule.
export const automationSettingsJoin = 'JOIN attendance_automation_rules automation ON automation.session_type = ts.session_type';
export type AutomatedSessionType = 'TRAINING' | 'TASK';
const endOfDay = "((ts.session_date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')";
export const automaticCloseAt = `(${endOfDay} + automation.close_after_hours * INTERVAL '1 hour')`;
export const automaticSealAt = `(${automaticCloseAt} + automation.seal_after_hours * INTERVAL '1 hour')`;

export const automaticallyClosable = "ts.status IN ('PLANNED', 'OPEN')";
export const automaticallySealable = "ts.status = 'CLOSED'";
// Legacy tasks predate the published roster and task scoring snapshot.
export const eligibleForAutomation = `(ts.session_type='TRAINING' OR (ts.session_type='TASK' AND ts.task_size IS NOT NULL))
  AND s.status IN ('ACTIVE','REVIEW') AND ts.finalized_at IS NULL AND ts.status <> 'CANCELLED'`;
export const automaticDeadlineColumns = `
  CASE WHEN ${eligibleForAutomation} AND ${automaticallyClosable} THEN ${automaticCloseAt} END AS "automaticCloseAt",
  CASE WHEN ${eligibleForAutomation} THEN ${automaticSealAt} END AS "automaticSealAt"`;
