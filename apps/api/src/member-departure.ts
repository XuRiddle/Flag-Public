// SQL arguments are fixed column names and parameters from callers, never request text.
export function openDepartureSql(userId: string) {
  return `EXISTS (SELECT 1 FROM member_departures md WHERE md.user_id = ${userId} AND md.reactivated_at IS NULL)`;
}

export function outsideDepartureAtSql(when: string, userId: string, suspendOpenRoster = false) {
  // An archived account cannot receive new attendance even for an earlier, still open session.
  // After reactivation, the intervening sessions remain outside its attendance scope.
  return `NOT EXISTS (SELECT 1 FROM member_departures md WHERE md.user_id = ${userId}
    AND (${suspendOpenRoster ? 'md.reactivated_at IS NULL OR ' : ''}
      (${when} >= md.departed_at AND (md.reactivated_at IS NULL OR ${when} < md.reactivated_at))))`;
}

export function outsideDeparturePeriodSql(session: string, userId: string, suspendOpenRoster = false) {
  return outsideDepartureAtSql(`COALESCE(${session}.scheduled_at, (${session}.session_date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')`, userId, suspendOpenRoster);
}
