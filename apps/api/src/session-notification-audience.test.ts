import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseService } from './database.service';
import type { NotificationMember } from './notification-audience';
import { resolveSessionReminder } from './session-notification-audience';
import type { AuthUser } from './types';

test('自动邮件主题过滤场次名称中的换行，按字符限长且不截断 Unicode', async () => {
  const member: NotificationMember = { id: 'member', displayName: '队员', email: 'member@example.test', role: 'member',
    memberType: 'formal', dutyGroup: 'TRAINING', squadIds: [], squadronIds: [], groupIds: [] };
  const actor: AuthUser = { id: 'sender', displayName: '发布者', username: 'sender', role: 'member', memberType: 'formal',
    orgUnit: null, capabilities: ['attendance.manage'] };
  let query = 0;
  const db = { query: async () => ({ rows: ++query === 1 ? [{
    id: 'session', semesterId: 'semester', name: `\r\n${'🚩'.repeat(116)}值勤`, sessionType: 'TASK', sessionDate: '2099-01-01',
    trainingPeriod: 'TASK', taskSize: 'SMALL', taskNotes: '', scheduledTime: '06:20', location: '操场',
    status: 'OPEN', finalizedAt: null, currentOrFuture: true,
  }] : [{ id: 'member', hasApprovedLeave: false, attendanceStatus: null }] }) } as unknown as DatabaseService;
  const result = await resolveSessionReminder(db, actor, 'semester', [member], 'session');
  assert.doesNotMatch(result.title, /[\r\n]/);
  assert.equal(Array.from(result.title).length, 120);
  assert.doesNotThrow(() => encodeURIComponent(result.title));
  assert.match(result.body, /06:20（北京时间）/);
  assert.deepEqual(result.targets, [member]);
});
