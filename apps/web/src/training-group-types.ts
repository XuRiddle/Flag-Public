export interface TrainingGroupMember {
  id: string;
  username: string;
  displayName: string;
  memberType: string;
  orgUnit: string | null;
  squadronName?: string | null;
  eligible?: boolean;
  selectionNote?: string;
  selectionDisabled?: boolean;
  selectionConflict?: boolean;
}

export interface TrainingGroup {
  id: string;
  name: string;
  description: string;
  status: 'ACTIVE' | 'ARCHIVED' | 'SEALED';
  revision: number;
  memberCount: number;
  members: TrainingGroupMember[];
}
