import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { sessionDeletionSnapshot } from './training-deletion';

async function deletionPreview(type: 'TASK' | 'TRAINING', points: number[]) {
  const client = {
    async query(sql: string) {
      if (sql.includes('SELECT ts.*')) return { rows: [{
        id: 'preview', session_type: type, session_date: '2026-12-01', semester_status: 'ACTIVE',
      }] };
      if (sql.includes('SELECT * FROM attendance_records')) {
        return { rows: points.map((value, index) => ({ id: String(index), score_points: String(value) })) };
      }
      return { rows: [] };
    },
  } as unknown as PoolClient;
  return (await sessionDeletionSnapshot(client, 'preview')).preview;
}

test('训练与任务抹除预览将待入账加分和扣分分开汇总，不互相抵消', async () => {
  for (const type of ['TRAINING', 'TASK'] as const) {
    const preview = await deletionPreview(type, [2.5, -1.5, 0, 3, -0.25]);
    assert.equal(preview.pendingReward, 5.5);
    assert.equal(preview.pendingDeduction, 1.75);
  }
  const legacy = await deletionPreview('TRAINING', [-4, -3]);
  assert.equal(legacy.pendingDeduction, 7);
  assert.equal('pendingReward' in legacy, false);
  assert.equal((await deletionPreview('TASK', [])).pendingReward, 0);
});
