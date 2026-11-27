// Compare squadron ownership at the scheduled time, so later transfers do not rewrite past attendance.
// Callers provide only fixed SQL identifiers from source code, never request data.
export function frozenTrainingRosterSql(sessionAlias: string) {
  return `(${sessionAlias}.roster_frozen OR ${sessionAlias}.target_group_id IS NOT NULL OR ${sessionAlias}.task_size IS NOT NULL)`;
}

export function trainingAudienceSql(sessionAlias: string, userIdSql: string, participantIdsSql?: string) {
  const groupAudience = participantIdsSql ? `${userIdSql} = ANY(${participantIdsSql}::uuid[])`
    : `EXISTS (SELECT 1 FROM training_session_participants audience_participant
        WHERE audience_participant.session_id = ${sessionAlias}.id AND audience_participant.user_id = ${userIdSql})`;
  return `(CASE WHEN ${frozenTrainingRosterSql(sessionAlias)} THEN (${groupAudience})
    ELSE (${sessionAlias}.target_squadron_id IS NULL OR EXISTS (
    SELECT 1 FROM squadron_memberships audience_membership
    WHERE audience_membership.squadron_id = ${sessionAlias}.target_squadron_id
      AND audience_membership.user_id = ${userIdSql}
      AND audience_membership.joined_at <= COALESCE(${sessionAlias}.scheduled_at,
        (${sessionAlias}.session_date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND (audience_membership.ended_at IS NULL OR audience_membership.ended_at > COALESCE(${sessionAlias}.scheduled_at,
        (${sessionAlias}.session_date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai'))
  )) END)`;
}
