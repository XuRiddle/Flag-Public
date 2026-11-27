import type { TrainingGroupMember } from './training-group-types';
export interface PublicationRosterData {
  revision: string; priorityLabel: string; selectedCount: number; excludedCount: number; transferCount: number; transferLeaveCount: number;
  participantIds: string[]; messages: string[]; conflict: boolean;
  members: Array<TrainingGroupMember & { selected: boolean; selectable: boolean; reason: string; conflict: boolean; transferFrom: Array<{id:string;name:string}> }>;
}
