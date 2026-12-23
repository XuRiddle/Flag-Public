export type UserRole = 'member' | 'leader' | 'admin' | 'observer';
export type UiTheme = 'crimson-documentary' | 'dawn-formation' | 'minimal';
export type UiColorMode = 'light' | 'dark' | 'auto' | 'system';
export type UiFontSize = 'small' | 'smaller' | 'default' | 'larger' | 'large';
export type MemberType =
  | 'reserve_first'
  | 'reserve_second'
  | 'formal'
  | 'retained'
  | 'retired';

export interface User {
  accountRole?: UserRole;
  globalCapabilities?: string[];
  capabilityOverrides?: { capabilityCode: string; effect: 'ALLOW' | 'DENY' }[];
  organizationPositions?: { code: string; name: string; departmentId: string; departmentName: string }[];
  organizationDepartments?: { id: string; name: string; parentId: string | null }[];
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  memberType: MemberType;
  orgUnit: string | null;
  capabilities?: string[];
  systemAccessLevel?: 'TEAM' | 'DEVELOPER';
  mustChangePassword?: boolean;
  uiTheme?: UiTheme;
  uiColorMode?: UiColorMode;
  uiFontSize?: UiFontSize;
}

export interface LeaveRecord {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  leaveType: 'PUBLIC' | 'PRIVATE' | 'SICK' | 'PERSONAL';
  trainingDate: string;
  trainingSessionId?: string | null;
  trainingName?: string | null;
  scheduledAt?: string | null;
  endsAt?: string | null;
  trainingPeriod: 'WEEKDAY' | 'WEEKEND' | 'SPECIAL';
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  reviewNote: string | null;
  approverName: string | null;
  routingType: 'SQUAD_CAPTAINS' | 'SABER_BEARERS' | 'SABER_PEERS_OR_COMMAND' | 'LEGACY_RELATION' | 'COMPETITION_PRESIDIUM' | 'UNASSIGNED_RESERVE_SABERS';
  routingLabel: string;
  eligibleApproverNames: string[];
  isLegacyRouting: boolean;
  canReview: boolean;
  isHistory: boolean;
  canCancelDirectly: boolean;
  canRequestCancellation: boolean;
  cancellationRequestId: string | null;
  cancellationRequestStatus: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | null;
  cancellationReviewNote: string | null;
  cancellationRequestedAt: string | null;
  cancellationReviewedAt: string | null;
  cancellationReviewerName: string | null;
  cancellationApproverNames: string[];
  canReviewCancellation: boolean;
  createdAt: string;
  reviewedAt: string | null;
}

export interface LeaveRoutingContext {
  available: boolean;
  startsOn: string | null;
  endsOn: string | null;
  routingType: LeaveRecord['routingType'] | null;
  routingLabel: string;
  eligibleApproverNames: string[];
  isLegacyFallback: boolean;
  blockingReason: string | null;
}
