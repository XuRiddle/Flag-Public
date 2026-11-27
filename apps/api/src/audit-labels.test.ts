import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditActionLabel,
  auditDetailsSummary,
  auditEntityLabel,
  auditModule,
} from './audit-labels';

test('第8步新增的物资与导出操作都有可读中文名称', () => {
  assert.equal(auditActionLabel('asset.category_proposal.review'), '审批新增物资类别申请');
  assert.equal(auditActionLabel('asset.consume'), '登记物资消耗');
  assert.equal(auditActionLabel('report.semester.export'), '导出学期综合工作簿');
  assert.equal(auditEntityLabel('asset_consumption'), '物资消耗单');
  assert.equal(auditModule('asset.consume'), 'asset');
});

test('审计摘要转换状态与布尔值，并隐藏可能的敏感字段', () => {
  const summary = auditDetailsSummary({
    status: 'APPROVED',
    automaticallyApproved: true,
    passwordHash: 'should-not-appear',
    items: [{ variantId: 'one', quantity: 2 }],
  });
  assert.match(summary, /状态：已批准/);
  assert.match(summary, /是否自动批准：是/);
  assert.match(summary, /物资明细：1 项/);
  assert.match(summary, /passwordHash：\[已隐藏\]/);
  assert.doesNotMatch(summary, /should-not-appear/);
});

