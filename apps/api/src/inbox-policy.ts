export type InboxPriority = 'URGENT' | 'ACTION' | 'INFO';

export interface InboxItemCore {
  key: string;
  priority: InboxPriority;
  createdAt: Date | string;
  isRead?: boolean;
}

export interface ArchivableInboxItem extends InboxItemCore {
  isCompleted: boolean;
  completedAt?: Date | string | null;
}

const priorityOrder: Record<InboxPriority, number> = {
  URGENT: 0,
  ACTION: 1,
  INFO: 2,
};

export function inboxItemKey(
  type: string,
  entityId: string,
  state: string,
  revision?: Date | string | null,
) {
  const timestamp = revision ? new Date(revision).getTime() : 0;
  return `${type}:${entityId}:${state}:${Number.isFinite(timestamp) ? timestamp : 0}`;
}

export function sortInboxItems<T extends InboxItemCore>(items: T[]) {
  return [...items].sort((left, right) => {
    const priorityDifference = priorityOrder[left.priority] - priorityOrder[right.priority];
    if (priorityDifference !== 0) return priorityDifference;
    return new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
  });
}

export function inboxCounts(items: InboxItemCore[]) {
  return {
    total: items.length,
    unread: items.filter((item) => !item.isRead).length,
    urgent: items.filter((item) => item.priority === 'URGENT').length,
    action: items.filter((item) => item.priority !== 'INFO').length,
  };
}

// Explicit reads belong to one user and one revision. A result already known to
// its handler may also be read, but a remaining action must still be visible.
export function handledInboxResultIsRead(
  userId: string,
  handledBy: string | null | undefined,
  needsAction: boolean,
) {
  return !needsAction && handledBy === userId;
}

export function applyInboxReads<T extends InboxItemCore>(items: T[], readKeys: ReadonlySet<string>) {
  return items.map((item) => ({ ...item, isRead: Boolean(item.isRead || readKeys.has(item.key)) }));
}

export function partitionInboxItems<T extends ArchivableInboxItem>(items: T[], weekStart: Date) {
  const boundary = weekStart.getTime();
  const history: T[] = [];
  const current: T[] = [];
  for (const item of items) {
    const completedAt = item.completedAt ? new Date(item.completedAt).getTime() : Number.NaN;
    if (item.isCompleted && Number.isFinite(completedAt) && completedAt < boundary) history.push(item);
    else current.push(item);
  }
  history.sort((left, right) => (
    new Date(right.completedAt ?? right.createdAt).getTime()
    - new Date(left.completedAt ?? left.createdAt).getTime()
  ));
  return { current: sortInboxItems(current), history };
}

export function inboxLoanScope(input: {
  isAdmin: boolean;
  canReviewUniform: boolean;
  canIssueNonUniform: boolean;
}) {
  return {
    canViewAll: input.isAdmin || input.canReviewUniform,
    canViewIssued: input.canIssueNonUniform,
  };
}
