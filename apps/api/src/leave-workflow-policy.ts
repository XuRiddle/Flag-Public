export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export function leaveBelongsInHistory(
  status: LeaveStatus,
  trainingDate: string,
  today: string,
) {
  if (status === 'REJECTED' || status === 'CANCELLED') return true;
  return status === 'APPROVED' && trainingDate < today;
}

export function leaveCancellationMode(status: LeaveStatus) {
  if (status === 'PENDING') return 'DIRECT' as const;
  if (status === 'APPROVED') return 'REQUEST' as const;
  return 'NONE' as const;
}
