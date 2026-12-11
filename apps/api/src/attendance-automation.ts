// Both the scheduler and the attendance detail use the same deadlines.
export const automationSettingsJoin = 'JOIN attendance_automation_settings automation ON automation.id';
const endOfTrainingDay = "((ts.session_date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')";
export const automaticCloseAt = `(${endOfTrainingDay} + automation.close_after_hours * INTERVAL '1 hour')`;
export const automaticSealAt = `GREATEST(${endOfTrainingDay}, ts.closed_at + automation.seal_after_hours * INTERVAL '1 hour')`;

export const automaticallyClosable = "ts.status IN ('PLANNED', 'OPEN')";
export const automaticallySealable = "ts.status = 'CLOSED' AND ts.closed_at IS NOT NULL";
