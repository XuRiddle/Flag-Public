import assert from 'node:assert/strict';
import test from 'node:test';
import { AssetBorrowPolicyController, normalizeBatchPolicy } from './asset-borrow-policy.controller';
import { AssetBorrowPolicyService, type BorrowPolicyRecord } from './asset-borrow-policy.service';
import { DatabaseService } from './database.service';
import type { AuthUser } from './types';
const catA = '00000000-0000-4000-8000-000000000001', catB = '00000000-0000-4000-8000-000000000002';
const variantA = '00000000-0000-4000-8000-000000000011', variantB = '00000000-0000-4000-8000-000000000012';
const actor = { id: 'admin', role: 'admin' } as unknown as AuthUser;
function fixture() {
  const records: BorrowPolicyRecord[] = [
    { id: 'policy-a', categoryId: catA, variantId: null, mode: 'RESTRICTED', resumeMode: 'RESTRICTED', allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: ['SABER_BEARER'], exceptions: [{ userId: 'normal', effect: 'DENY', expiresAt: null }] },
    { id: 'policy-b', categoryId: catA, variantId: variantB, mode: 'OPEN', resumeMode: 'OPEN', allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [], exceptions: [] },
    { id: 'policy-c', categoryId: catB, variantId: null, mode: 'OPEN', resumeMode: 'OPEN', allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [], exceptions: [] },
  ];
  const audits: unknown[] = [], writes: string[] = [];
  let failUpdate = 0;
  const query = async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM asset_categories WHERE id')) return { rows: [{ id: catA, name: '外套', tracking_mode: 'SIZE_QUANTITY' }, { id: catB, name: '长裤', tracking_mode: 'SIZE_QUANTITY' }].filter((category) => (params[0] as string[]).includes(category.id)) };
    if (sql.includes('FROM asset_variants WHERE category_id')) return { rows: [{ id: variantA, category_id: catA, label: '继承规格' }, { id: variantB, category_id: catA, label: '独立规格' }] };
    if (sql.includes('FROM asset_loan_requests')) return { rows: [{ request_id: 'request', requester_id: 'normal', category_id: catA, variant_id: variantA, overview_group: '礼服' }, { request_id: 'request', requester_id: 'normal', category_id: catB, variant_id: 'other', overview_group: '礼服' }] };
    writes.push(sql);
    if (sql.startsWith('UPDATE asset_borrow_policies')) {
      if (failUpdate && --failUpdate === 0) throw new Error('模拟第二项写入失败');
      const record = records.find((item) => item.id === params[3])!; record.mode = params[0] as BorrowPolicyRecord['mode']; record.resumeMode = params[1] as BorrowPolicyRecord['resumeMode'];
    } else if (sql.startsWith('INSERT INTO asset_borrow_policies')) {
      records.push({ id: `new-${records.length}`, categoryId: params[0] as string, variantId: params[1] as string | null, mode: params[2] as BorrowPolicyRecord['mode'], resumeMode: params[3] as BorrowPolicyRecord['resumeMode'], allowedMemberTypes: [], allowedDutyGroups: [], allowedPositionCodes: [], exceptions: [] });
    } else if (sql.startsWith('DELETE FROM asset_borrow_policies')) records.splice(records.findIndex((item) => item.id === params[0]), 1);
    else if (sql.startsWith('INSERT INTO audit_logs')) audits.push(params);
    else throw new Error(`Unexpected SQL: ${sql}`);
    return { rows: [] };
  };
  const db = { transaction: async (handler: (client: { query: typeof query }) => Promise<unknown>) => {
    const snapshot = structuredClone(records), auditLength = audits.length;
    try { return await handler({ query }); } catch (cause) { records.splice(0, records.length, ...snapshot); audits.length = auditLength; throw cause; }
  } } as unknown as DatabaseService;
  const policy = { assertCanManage: async (user: AuthUser) => { if (user.role !== 'admin') throw new Error('forbidden'); },
    policies: async () => structuredClone(records), activeMembers: async () => [
      { id: 'normal', memberType: 'formal', dutyGroup: 'TRAINING', positionCodes: ['SABER_BEARER'], specialAccess: false },
      { id: 'special', memberType: 'formal', dutyGroup: 'PUBLICITY', positionCodes: [], specialAccess: true },
    ] } as unknown as AssetBorrowPolicyService;
  return { controller: new AssetBorrowPolicyController(db, policy), records, audits, writes, failOnSecondUpdate: () => { failUpdate = 2; } };
}

test('批量目标校验拒绝空值、重复和无效目标，选择顺序不影响规范化', () => {
  for (const input of [null, { action: 'PAUSE', targets: [] }, { action: 'UNKNOWN', targets: [{ categoryId: catA }] }, { action: 'PAUSE', targets: [{ categoryId: catA }, { categoryId: catA }] }, { action: 'PAUSE', targets: [{ categoryId: catA, variantId: 'bad' }] }]) assert.throws(() => normalizeBatchPolicy(input as never));
  assert.deepEqual(normalizeBatchPolicy({ action: 'PAUSE', targets: [{ categoryId: catB }, { categoryId: catA }] }).targets.map((target) => target.categoryId), [catA, catB]);
});

test('整个类别暂停包括独立规格，恢复还原职务范围及例外，影响申请去重且特殊授权继续有效', async () => {
  const { controller, records, audits } = fixture(); const before = structuredClone(records);
  const input = { action: 'PAUSE' as const, targets: [{ categoryId: catA }, { categoryId: catB }] };
  const preview = await controller.previewBatch(actor, input);
  assert.equal(preview.changedPolicyCount, 3); assert.equal(preview.blockedRequestCount, 1);
  assert.ok(preview.targets.every((target) => target.eligibleCount === 1));
  await controller.saveBatch(actor, { ...input, expectedRevision: preview.revision });
  assert.ok(records.every((record) => record.mode === 'PAUSED'));
  assert.deepEqual(records[0].allowedPositionCodes, ['SABER_BEARER']); assert.deepEqual(records[0].exceptions, before[0].exceptions);
  const resume = { ...input, action: 'RESUME' as const }, next = await controller.previewBatch(actor, resume);
  await controller.saveBatch(actor, { ...resume, expectedRevision: next.revision });
  assert.deepEqual(records, before); assert.equal(audits.length, 6);
});

test('单独暂停原先继承的规格，恢复时删除临时规则且不扩大类别范围', async () => {
  const { controller, records } = fixture();
  const input = { action: 'PAUSE' as const, targets: [{ categoryId: catA, variantId: variantA }] };
  const preview = await controller.previewBatch(actor, input);
  await controller.saveBatch(actor, { ...input, expectedRevision: preview.revision });
  assert.equal(records.find((record) => record.variantId === variantA)?.resumeMode, 'INHERIT');
  assert.equal(records[0].mode, 'RESTRICTED');
  const resume = { ...input, action: 'RESUME' as const }, next = await controller.previewBatch(actor, resume);
  await controller.saveBatch(actor, { ...resume, expectedRevision: next.revision });
  assert.equal(records.some((record) => record.variantId === variantA), false); assert.equal(records[0].mode, 'RESTRICTED');
});

test('单规格快捷暂停与恢复保留独立范围和个人例外，其他规格与类别不变', async () => {
  const { controller, records, audits } = fixture();
  Object.assign(records[1], { mode: 'RESTRICTED', resumeMode: 'RESTRICTED',
    allowedMemberTypes: ['formal'], allowedPositionCodes: ['SABER_BEARER'],
    exceptions: [{ userId: 'normal', effect: 'DENY', expiresAt: null }] });
  const before = structuredClone(records);
  const input = { action: 'PAUSE' as const, targets: [{ categoryId: catA, variantId: variantB }] };
  const preview = await controller.previewBatch(actor, input);
  assert.equal(preview.changedPolicyCount, 1); assert.equal(preview.targets.length, 1);
  await controller.saveBatch(actor, { ...input, expectedRevision: preview.revision });
  assert.equal(records[1].mode, 'PAUSED'); assert.equal(records[1].resumeMode, 'RESTRICTED');
  assert.deepEqual(records[0], before[0]); assert.deepEqual(records[2], before[2]);
  assert.deepEqual(records[1].allowedMemberTypes, before[1].allowedMemberTypes);
  assert.deepEqual(records[1].exceptions, before[1].exceptions);
  const resume = { ...input, action: 'RESUME' as const };
  const next = await controller.previewBatch(actor, resume);
  await controller.saveBatch(actor, { ...resume, expectedRevision: next.revision });
  assert.deepEqual(records, before); assert.equal(audits.length, 2);
});

test('过期预览不能保存，错误规格和无权用户均不触发写入', async () => {
  const { controller, records, writes } = fixture(), input = { action: 'PAUSE' as const, targets: [{ categoryId: catA }] };
  const preview = await controller.previewBatch(actor, input); records[0].allowedDutyGroups = ['LOGISTICS'];
  await assert.rejects(controller.saveBatch(actor, { ...input, expectedRevision: preview.revision }), /规则已变化/);
  await assert.rejects(controller.previewBatch(actor, { ...input, targets: [{ categoryId: catB, variantId: variantA }] }), /规格不存在/);
  await assert.rejects(controller.saveBatch({ ...actor, role: 'member' }, { ...input, expectedRevision: preview.revision }), /forbidden/);
  assert.equal(writes.length, 0); assert.equal(records[0].mode, 'RESTRICTED');
});

test('批量保存中途失败由同一事务回滚全部规则和审计', async () => {
  const state = fixture(), before = structuredClone(state.records), input = { action: 'PAUSE' as const, targets: [{ categoryId: catA }] };
  const preview = await state.controller.previewBatch(actor, input); state.failOnSecondUpdate();
  await assert.rejects(state.controller.saveBatch(actor, { ...input, expectedRevision: preview.revision }), /第二项写入失败/);
  assert.deepEqual(state.records, before); assert.equal(state.audits.length, 0);
});
