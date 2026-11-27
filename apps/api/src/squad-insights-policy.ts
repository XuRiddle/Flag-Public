export function canReadSquadInsight(canConfigureAll: boolean, isActiveCaptain: boolean) {
  return canConfigureAll || isActiveCaptain;
}

export function attendanceAlertCount(statuses: readonly string[]) {
  return statuses.filter((status) => !['PRESENT', 'LEAVE_APPROVED', 'LEAVE_PERSONAL', 'LEAVE_SICK'].includes(status)).length;
}

