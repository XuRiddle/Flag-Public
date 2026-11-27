import assert from 'node:assert/strict';
import test from 'node:test';
import { applyInboxReads, handledInboxResultIsRead, inboxCounts, inboxItemKey, inboxLoanScope, partitionInboxItems, sortInboxItems } from './inbox-policy';

test('消息键包含业务状态和修订时间，状态变化后会重新成为未读', () => {
  const pending = inboxItemKey('leave', 'request-1', 'PENDING', '2026-08-12T00:00:00Z');
  const approved = inboxItemKey('leave', 'request-1', 'APPROVED', '2026-08-12T01:00:00Z');
  assert.notEqual(pending, approved);
  assert.equal(pending, inboxItemKey('leave', 'request-1', 'PENDING', '2026-08-12T00:00:00Z'));
});

test('统一待办优先展示逾期和待操作事项', () => {
  const sorted = sortInboxItems([
    { key: 'info', priority: 'INFO' as const, createdAt: '2026-08-12T03:00:00Z' },
    { key: 'action', priority: 'ACTION' as const, createdAt: '2026-08-12T02:00:00Z' },
    { key: 'urgent', priority: 'URGENT' as const, createdAt: '2026-08-12T01:00:00Z' },
  ]);
  assert.deepEqual(sorted.map((item) => item.key), ['urgent', 'action', 'info']);
});

test('未读和操作计数由当前可见消息计算', () => {
  assert.deepEqual(inboxCounts([
    { key: '1', priority: 'URGENT', createdAt: new Date(), isRead: false },
    { key: '2', priority: 'ACTION', createdAt: new Date(), isRead: true },
    { key: '3', priority: 'INFO', createdAt: new Date(), isRead: false },
  ]), { total: 3, unread: 2, urgent: 1, action: 2 });
});

test('完成结果仅对实际处理人自动已读，其他人和剩余待办继续提醒', () => {
  assert.equal(handledInboxResultIsRead('handler', 'handler', false), true);
  assert.equal(handledInboxResultIsRead('observer', 'handler', false), false);
  assert.equal(handledInboxResultIsRead('handler', 'handler', true), false);
  assert.equal(handledInboxResultIsRead('handler', null, false), false);
});

test('已读合并保留本人完成结果，手动阅读只影响对应版本', () => {
  const items = [
    { key: 'own-result', priority: 'INFO' as const, createdAt: new Date(), isRead: true },
    { key: 'other-result-v2', priority: 'INFO' as const, createdAt: new Date(), isRead: false },
    { key: 'pending', priority: 'ACTION' as const, createdAt: new Date(), isRead: false },
  ];
  const merged = applyInboxReads(items, new Set(['other-result-v1', 'pending']));
  assert.deepEqual(merged.map((item) => item.isRead), [true, false, true]);
  assert.equal(inboxCounts(merged).unread, 1);
  assert.equal(items[2].isRead, false);
});

test('活动宣教组只能汇总本人经办的非礼服借用，后勤与管理员可以查看全部', () => {
  assert.deepEqual(inboxLoanScope({ isAdmin: false, canReviewUniform: false, canIssueNonUniform: true }), {
    canViewAll: false,
    canViewIssued: true,
  });
  assert.deepEqual(inboxLoanScope({ isAdmin: false, canReviewUniform: true, canIssueNonUniform: false }), {
    canViewAll: true,
    canViewIssued: false,
  });
  assert.equal(inboxLoanScope({ isAdmin: true, canReviewUniform: false, canIssueNonUniform: false }).canViewAll, true);
});

test('只有周一归档边界之前已经办结的事项进入办理历史', () => {
  const result = partitionInboxItems([
    { key: 'old-complete', priority: 'INFO' as const, createdAt: '2026-08-10T00:00:00Z', isCompleted: true, completedAt: '2026-08-16T15:59:59Z' },
    { key: 'this-week', priority: 'INFO' as const, createdAt: '2026-08-17T00:00:00Z', isCompleted: true, completedAt: '2026-08-16T16:00:00Z' },
    { key: 'pending', priority: 'ACTION' as const, createdAt: '2026-08-01T00:00:00Z', isCompleted: false },
  ], new Date('2026-08-16T16:00:00Z'));
  assert.deepEqual(result.history.map((item) => item.key), ['old-complete']);
  assert.deepEqual(result.current.map((item) => item.key), ['pending', 'this-week']);
});
