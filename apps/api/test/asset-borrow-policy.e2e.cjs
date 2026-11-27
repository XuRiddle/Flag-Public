// HTTP regression coverage against a generated disposable database only.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');

const apiDirectory = path.resolve(__dirname, '..');
const env = {};
try {
  for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }

const databaseName = `flag_borrow_policy_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = {
  host: '127.0.0.1', port: 5432,
  user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',
  password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev',
};
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {};
let db, server, base, logs = '', created = false;

async function call(endpoint, actor = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const response = await fetch(base + endpoint, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tokens[actor] ? { Authorization: `Bearer ${tokens[actor]}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  assert.equal(response.status, expected, `${endpoint}: ${JSON.stringify(result)} ${logs.slice(-2500)}`);
  return result;
}

before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  base = `http://127.0.0.1:${port}/api`;
  const databaseUrl = `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`;
  server = spawn(process.execPath, ['dist/main.js'], {
    cwd: apiDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo', DATABASE_URL: databaseUrl,
      JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port) },
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { logs = (logs + chunk.toString()).slice(-20000); });
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null) throw new Error(logs);
    try { ready = (await call('/health', '', 'GET')).status === 'ok'; } catch {}
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, logs);
  for (const username of ['command001', 'logisticslead001', 'logistics001', 'saber001']) {
    tokens[username] = (await call('/auth/login', '', 'POST', { username, password: 'DemoOnly-1234' })).accessToken;
  }
});

after(async () => {
  if (server && server.exitCode === null && !server.signalCode) {
    const done = once(server, 'exit'); server.kill(); await done;
  }
  if (db) await db.end();
  if (created) {
    assert.match(databaseName, /^flag_borrow_policy_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});

test('only the presidium and current logistics lead configure eligibility', async () => {
  assert.equal((await call('/assets/permissions', 'command001')).canManageBorrowPolicy, true);
  assert.equal((await call('/assets/permissions', 'logisticslead001')).canManageBorrowPolicy, true);
  assert.equal((await call('/assets/permissions', 'logistics001')).canManageBorrowPolicy, false);
  await call('/assets/borrow-policies', 'logistics001', 'GET', undefined, 403);
  await call('/assets/borrow-policies', 'logistics001', 'PUT', {
    categoryId: '00000000-0000-4000-8000-000000000001', mode: 'OPEN', reason: '无权修改测试',
  }, 403);
  const appointment = (await db.query(`SELECT assignment.id, assignment.started_at
    FROM member_position_assignments assignment JOIN users account ON account.id = assignment.user_id
    WHERE account.username = 'logisticslead001' AND assignment.position_code = 'LOGISTICS_LEAD'
      AND assignment.ended_at IS NULL`)).rows[0];
  await db.query("UPDATE member_position_assignments SET started_at = NOW() + INTERVAL '1 day' WHERE id = $1", [appointment.id]);
  try {
    assert.equal((await call('/assets/permissions', 'logisticslead001')).canManageBorrowPolicy, false);
    await call('/assets/borrow-special-access', 'logisticslead001', 'GET', undefined, 403);
  } finally {
    await db.query('UPDATE member_position_assignments SET started_at = $2 WHERE id = $1', [appointment.id, appointment.started_at]);
  }
});

test('single-variant status toggles preserve scope and exceptions without changing sibling stock or category rules', async () => {
  const category = await call('/assets/categories', 'command001', 'POST', {
    name: '单规格状态快捷回归', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, borrowMode: 'OPEN',
  });
  const first = await call(`/assets/categories/${category.id}/variants`, 'command001', 'POST', { label: '175', initialQuantity: 2 });
  const second = await call(`/assets/categories/${category.id}/variants`, 'command001', 'POST', { label: '180', initialQuantity: 3 });
  const members = (await call('/assets/borrow-policies')).members;
  const logistics = members.find((member) => member.username === 'logistics001');
  const saber = members.find((member) => member.username === 'saber001');
  assert.ok(logistics && saber);
  await call('/assets/borrow-policies', 'command001', 'PUT', {
    categoryId: category.id, variantId: first.id, mode: 'RESTRICTED', allowedPositionCodes: ['SABER_BEARER'],
    exceptions: [{ userId: logistics.id, effect: 'ALLOW' }, { userId: saber.id, effect: 'DENY' }],
  });
  const before = (await call('/assets/borrow-policies')).policies.filter((policy) => policy.categoryId === category.id);
  const pause = { action: 'PAUSE', targets: [{ categoryId: category.id, variantId: first.id }] };
  await call('/assets/borrow-policies/batch/preview', 'logistics001', 'POST', pause, 403);
  const preview = await call('/assets/borrow-policies/batch/preview', 'logisticslead001', 'POST', pause);
  assert.equal(preview.changedPolicyCount, 1);
  await call('/assets/borrow-policies/batch', 'logisticslead001', 'PUT', { ...pause, expectedRevision: preview.revision });
  const paused = (await call('/assets/borrow-policies')).policies.filter((policy) => policy.categoryId === category.id);
  const originalRule = before.find((policy) => policy.variantId === first.id);
  const pausedRule = paused.find((policy) => policy.variantId === first.id);
  assert.equal(pausedRule.mode, 'PAUSED'); assert.equal(pausedRule.resumeMode, 'RESTRICTED');
  assert.deepEqual({ ...pausedRule, mode: originalRule.mode, resumeMode: originalRule.resumeMode }, originalRule);
  assert.deepEqual(paused.filter((policy) => policy.variantId !== first.id), before.filter((policy) => policy.variantId !== first.id));
  const inventory = (await call('/assets', 'logistics001')).find((item) => item.id === category.id);
  assert.equal(inventory.variants.find((item) => item.id === first.id).borrowEligibility.allowed, false);
  assert.equal(inventory.variants.find((item) => item.id === second.id).borrowEligibility.allowed, true);
  assert.equal(inventory.variants.find((item) => item.id === first.id).availableQuantity, 2);
  assert.equal(inventory.variants.find((item) => item.id === second.id).availableQuantity, 3);
  const resume = { ...pause, action: 'RESUME' };
  const next = await call('/assets/borrow-policies/batch/preview', 'logisticslead001', 'POST', resume);
  await call('/assets/borrow-policies/batch', 'logisticslead001', 'PUT', { ...resume, expectedRevision: next.revision });
  assert.deepEqual((await call('/assets/borrow-policies')).policies.filter((policy) => policy.categoryId === category.id), before);
  assert.equal((await call('/assets', 'logistics001')).find((item) => item.id === category.id)
    .variants.find((item) => item.id === first.id).borrowEligibility.allowed, true);
});

test('category rules, person exceptions and variant overrides control direct issue', async () => {
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '借用权限测试物资', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, borrowMode: 'OPEN',
  });
  const general = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '通用规格', initialQuantity: 3,
  });
  const special = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '特殊规格', initialQuantity: 2,
  });
  const members = (await call('/assets/borrow-policies')).members;
  const logistics = members.find((item) => item.username === 'logistics001');
  const saber = members.find((item) => item.username === 'saber001');
  assert.ok(logistics && saber);

  await call('/assets/borrow-policies', 'logisticslead001', 'PUT', {
    categoryId: category.id, mode: 'RESTRICTED', allowedDutyGroups: ['TRAINING'],
    reason: '测试训练组专用物资',
  });
  const logisticsView = (await call('/assets', 'logistics001')).find((item) => item.id === category.id);
  const saberView = (await call('/assets', 'saber001')).find((item) => item.id === category.id);
  assert.equal(logisticsView.variants[0].borrowEligibility.allowed, false);
  assert.equal(saberView.variants[0].borrowEligibility.allowed, true);
  await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'logistics001', purpose: '权限测试', items: [{ variantId: general.id, quantity: 1 }],
  }, 403);
  await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'saber001', purpose: '训练任务', items: [{ variantId: general.id, quantity: 1 }],
  });

  await call('/assets/borrow-policies', 'command001', 'PUT', {
    categoryId: category.id, mode: 'RESTRICTED', allowedDutyGroups: ['TRAINING'],
    exceptions: [{ userId: logistics.id, effect: 'ALLOW' }, { userId: saber.id, effect: 'DENY' }],
    reason: '测试个人临时例外',
  });
  const eligibility = await call('/assets/borrow-policies/eligibility?username=logistics001', 'logisticslead001');
  assert.equal(eligibility[general.id].allowed, true);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=saber001', 'logisticslead001'))[general.id].allowed, false);

  await call('/assets/borrow-policies', 'logisticslead001', 'PUT', {
    categoryId: category.id, variantId: special.id, mode: 'RESTRICTED',
    allowedDutyGroups: ['TRAINING'], reason: '特殊规格单独限制',
  });
  assert.equal((await call('/assets/borrow-policies/eligibility?username=saber001', 'logisticslead001'))[special.id].allowed, true);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=logistics001', 'logisticslead001'))[special.id].allowed, false);
  await call('/assets/borrow-policies', 'logisticslead001', 'PUT', {
    categoryId: category.id, variantId: special.id, mode: 'INHERIT', reason: '恢复类别借用范围',
  });
  assert.equal((await call('/assets/borrow-policies/eligibility?username=logistics001', 'logisticslead001'))[special.id].allowed, true);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=saber001', 'logisticslead001'))[special.id].allowed, false);
  await call('/assets/borrow-policies', 'logisticslead001', 'PUT', {
    categoryId: category.id, mode: 'PAUSED', allowedDutyGroups: ['TRAINING'],
    exceptions: [{ userId: logistics.id, effect: 'ALLOW' }, { userId: saber.id, effect: 'DENY' }],
    reason: '临时暂停并保留原名单',
  });
  const paused = (await call('/assets/borrow-policies')).policies.find((item) =>
    item.categoryId === category.id && !item.variantId);
  assert.deepEqual(paused.allowedDutyGroups, ['TRAINING']);
  assert.equal(paused.exceptions.length, 2);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=logistics001', 'logisticslead001'))[general.id].allowed, false);
  await call('/assets/borrow-policies', 'logisticslead001', 'PUT', {
    categoryId: category.id, mode: 'RESTRICTED', allowedDutyGroups: paused.allowedDutyGroups,
    exceptions: paused.exceptions, reason: '恢复原借用范围',
  });
  assert.equal((await call('/assets/borrow-policies/eligibility?username=logistics001', 'logisticslead001'))[general.id].allowed, true);
});

test('current position can be the only allowed scope and modification reason is optional', async () => {
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '刀手专用借用测试', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, borrowMode: 'OPEN',
  });
  const variant = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '指挥刀测试', initialQuantity: 2,
  });
  const rule = { categoryId: category.id, mode: 'RESTRICTED', allowedPositionCodes: ['SABER_BEARER'] };
  await call('/assets/borrow-policies/preview', 'logisticslead001', 'POST',
    { ...rule, allowedPositionCodes: ['UNKNOWN_POSITION'] }, 400);
  const preview = await call('/assets/borrow-policies/preview', 'logisticslead001', 'POST', rule);
  assert.ok(preview.eligibleCount >= 1);
  await call('/assets/borrow-policies', 'logisticslead001', 'PUT', rule);
  const saved = (await call('/assets/borrow-policies')).policies.find((item) => item.categoryId === category.id);
  assert.deepEqual(saved.allowedPositionCodes, ['SABER_BEARER']);
  const audit = await db.query(
    `SELECT details->>'reason' AS reason FROM audit_logs
     WHERE entity_id = $1 AND action = 'asset.borrow_policy.update'
     ORDER BY created_at DESC LIMIT 1`, [category.id],
  );
  assert.equal(audit.rows[0].reason, null);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=saber001', 'logisticslead001'))[variant.id].allowed, true);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=captain001', 'logisticslead001'))[variant.id].allowed, false);
  await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'captain001', purpose: '范围测试', items: [{ variantId: variant.id, quantity: 1 }],
  }, 403);
  await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'saber001', purpose: '范围测试', items: [{ variantId: variant.id, quantity: 1 }],
  });
  const position = await db.query(
    `SELECT assignment.id FROM member_position_assignments assignment
     JOIN users account ON account.id = assignment.user_id
     WHERE account.username = 'saber001' AND assignment.position_code = 'SABER_BEARER'
       AND assignment.ended_at IS NULL LIMIT 1`,
  );
  assert.equal(position.rowCount, 1);
  await db.query('UPDATE member_position_assignments SET ended_at = NOW() WHERE id = $1', [position.rows[0].id]);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=saber001', 'logisticslead001'))[variant.id].allowed, false);
  await db.query('UPDATE member_position_assignments SET ended_at = NULL WHERE id = $1', [position.rows[0].id]);
});

test('special access requires a date range, supports team or one active member, and can be revoked', async () => {
  await call('/assets/borrow-special-access', 'logistics001', 'GET', undefined, 403);
  const members = (await call('/assets/borrow-special-access', 'logisticslead001')).members;
  const saber = members.find((item) => item.username === 'saber001');
  assert.ok(saber);
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '特殊授权复核测试礼服', trackingMode: 'SIZE_QUANTITY',
    overviewGroup: '礼服', allowPartialReturn: true, borrowMode: 'OPEN',
  });
  const variant = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '测试规格', initialQuantity: 2,
  });
  await call('/assets/borrow-policies', 'logisticslead001', 'PUT', {
    categoryId: category.id, mode: 'PAUSED',
    exceptions: [{ userId: saber.id, effect: 'DENY' }],
  });
  const eligibility = async () => (await call(
    '/assets/borrow-policies/eligibility?username=saber001', 'logisticslead001'))[variant.id].allowed;
  assert.equal(await eligibility(), false);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const end = new Date(Date.parse(`${today}T00:00:00Z`) + 6 * 86400000).toISOString().slice(0, 10);
  const team = { subject: 'ALL', startsOn: today, endsOn: end };
  await call('/assets/borrow-special-access/preview', 'logisticslead001', 'POST',
    { subject: 'ALL', startsOn: today }, 400);
  await call('/assets/borrow-special-access/preview', 'logisticslead001', 'POST',
    { subject: 'USER', startsOn: today, endsOn: end }, 400);
  await call('/assets/borrow-special-access/preview', 'logisticslead001', 'POST',
    { ...team, endsOn: '2025-01-01' }, 400);
  const preview = await call('/assets/borrow-special-access/preview', 'logisticslead001', 'POST', team);
  assert.equal(preview.memberCount, members.length);
  assert.ok(preview.categoryCount > 0);
  const teamGrant = await call('/assets/borrow-special-access', 'logisticslead001', 'POST', team);
  assert.ok((await call('/assets/borrow-special-access', 'logisticslead001')).grants.some((item) => item.id === teamGrant.id));
  assert.equal(await eligibility(), true);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=logistics001', 'logisticslead001'))[variant.id].allowed, true);
  const request = await call('/assets/loan-requests', 'saber001', 'POST', {
    purpose: '特殊授权申请测试', items: [{ variantId: variant.id, quantity: 1 }],
  });
  await call(`/assets/borrow-special-access/${teamGrant.id}/revoke`, 'logisticslead001', 'PATCH');
  assert.equal(await eligibility(), false);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=logistics001', 'logisticslead001'))[variant.id].allowed, false);
  await call(`/assets/loan-requests/${request.id}/review`, 'logistics001', 'PATCH',
    { status: 'APPROVED' }, 403);

  const personal = { subject: 'USER', userId: saber.id, startsOn: today, endsOn: end };
  assert.equal((await call('/assets/borrow-special-access/preview', 'command001', 'POST', personal)).memberCount, 1);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const futureGrant = await call('/assets/borrow-special-access', 'command001', 'POST',
    { ...personal, startsOn: tomorrow });
  assert.equal(await eligibility(), false);
  await call(`/assets/borrow-special-access/${futureGrant.id}/revoke`, 'command001', 'PATCH');
  const personalGrant = await call('/assets/borrow-special-access', 'command001', 'POST', personal);
  assert.equal(await eligibility(), true);
  await call(`/assets/loan-requests/${request.id}/review`, 'logistics001', 'PATCH',
    { status: 'APPROVED' });
  await call(`/assets/borrow-special-access/${personalGrant.id}/revoke`, 'command001', 'PATCH');
  await call(`/assets/loan-requests/${request.id}/dispatch`, 'logisticslead001', 'PATCH', undefined, 403);
  const dispatchGrant = await call('/assets/borrow-special-access', 'logisticslead001', 'POST', personal);
  await call(`/assets/loan-requests/${request.id}/dispatch`, 'logisticslead001', 'PATCH');
  await call(`/assets/borrow-special-access/${dispatchGrant.id}/revoke`, 'logisticslead001', 'PATCH');
  const grants = (await call('/assets/borrow-special-access', 'command001')).grants;
  assert.ok(grants.find((item) => item.id === personalGrant.id).revokedAt);
});

test('revoking eligibility blocks pending approval and dispatch without removing history', async () => {
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '借用权限测试礼服', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
    overviewGroup: '礼服', borrowMode: 'OPEN',
  });
  const variant = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '测试尺码', initialQuantity: 2,
  });
  const request = await call('/assets/loan-requests', 'saber001', 'POST', {
    purpose: '升旗测试', items: [{ variantId: variant.id, quantity: 1 }],
  });
  await call(`/assets/loan-requests/${request.id}/review`, 'logistics001', 'PATCH', { status: 'APPROVED' });
  const pending = await call('/assets/loan-requests', 'saber001', 'POST', {
    purpose: '备用礼服测试', items: [{ variantId: variant.id, quantity: 1 }],
  });
  const preview = await call('/assets/borrow-policies/preview', 'command001', 'POST', {
    categoryId: category.id, mode: 'PAUSED',
  });
  assert.ok(preview.blockedRequestCount >= 1);
  await call('/assets/borrow-policies', 'command001', 'PUT', {
    categoryId: category.id, mode: 'PAUSED', reason: '暂停礼服测试借用',
  });
  const current = (await call('/assets/loan-requests', 'logisticslead001')).find((item) => item.id === request.id);
  assert.equal(current.eligibilityBlocked, true);
  await call(`/assets/loan-requests/${pending.id}/review`, 'logistics001', 'PATCH', { status: 'APPROVED' }, 403);
  await call(`/assets/loan-requests/${request.id}/dispatch`, 'logisticslead001', 'PATCH', undefined, 403);
  assert.equal((await call('/assets/loan-requests', 'saber001')).find((item) => item.id === request.id).status, 'APPROVED');
  assert.equal((await call('/assets/loan-requests', 'saber001')).find((item) => item.id === pending.id).status, 'PENDING');
});

test('special access allows non-uniform applications and is rechecked even for an open category', async () => {
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '特殊授权非礼服申请测试', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, borrowMode: 'OPEN',
  });
  const variant = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '指挥刀', initialQuantity: 2,
  });
  const saber = (await call('/assets/borrow-special-access')).members.find((item) => item.username === 'saber001');
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const personal = { subject: 'USER', userId: saber.id, startsOn: today, endsOn: today };
  await call('/assets/loan-requests', 'saber001', 'POST', { purpose: '无效明细', items: [{ variantId: 'invalid-uuid', quantity: 1 }] }, 400);
  await call('/assets/loan-requests', 'saber001', 'POST', { purpose: '无效数量', items: [{ variantId: variant.id, quantity: 2147483648 }] }, 400);
  assert.equal((await call('/assets', 'saber001')).find((item) => item.id === category.id).variants[0].borrowEligibility.canRequest, false);
  await call('/assets/loan-requests', 'saber001', 'POST', {
    purpose: '未授权任务', items: [{ variantId: variant.id, quantity: 1 }],
  }, 403);
  const grant = await call('/assets/borrow-special-access', 'logisticslead001', 'POST', personal);
  try {
    const request = await call('/assets/loan-requests', 'saber001', 'POST', {
      purpose: '特殊任务', items: [{ variantId: variant.id, quantity: 1 }],
    });
    await call(`/assets/loan-requests/${request.id}/review`, 'saber001', 'PATCH', { status: 'APPROVED' }, 403);
    await call(`/assets/loan-requests/${request.id}/dispatch`, 'saber001', 'PATCH', undefined, 403);
    const ownRequest = (await call('/assets/loan-requests', 'saber001')).find((item) => item.id === request.id);
    assert.equal(ownRequest.canReview, false);
    assert.equal(ownRequest.canDispatch, false);
    const ownInbox = (await call('/inbox', 'saber001')).items.find((item) => item.entityId === request.id);
    assert.equal(ownInbox.priority, 'INFO');
    assert.equal(ownInbox.actionLabel, '查看申请');
    assert.equal((await call('/assets', 'saber001')).find((item) => item.id === category.id).variants[0].borrowEligibility.canRequest, true);
    await call(`/assets/borrow-special-access/${grant.id}/revoke`, 'logisticslead001', 'PATCH');
    await call(`/assets/loan-requests/${request.id}/review`, 'logistics001', 'PATCH', { status: 'APPROVED' }, 403);
    assert.equal((await call('/assets/loan-requests', 'logistics001')).find((item) => item.id === request.id).eligibilityBlocked, true);
    const replacement = await call('/assets/borrow-special-access', 'command001', 'POST', personal);
    try {
      await call(`/assets/loan-requests/${request.id}/review`, 'logistics001', 'PATCH', { status: 'APPROVED' });
      await db.query(`UPDATE asset_borrow_special_access SET starts_on = $2::date - 1, ends_on = $2::date - 1 WHERE id = $1`,
        [replacement.id, today]);
      await call(`/assets/loan-requests/${request.id}/dispatch`, 'logisticslead001', 'PATCH', undefined, 403);
      assert.equal((await call('/assets/loan-requests', 'saber001')).find((item) => item.id === request.id).status, 'APPROVED');
    } finally {
      await call(`/assets/borrow-special-access/${replacement.id}/revoke`, 'command001', 'PATCH');
    }
    const finalGrant = await call('/assets/borrow-special-access', 'command001', 'POST', personal);
    try {
      await call(`/assets/loan-requests/${request.id}/dispatch`, 'logisticslead001', 'PATCH');
      assert.equal((await call('/assets/loan-requests', 'saber001')).find((item) => item.id === request.id).status, 'DISPATCHED');
      assert.equal((await call('/assets', 'saber001')).find((item) => item.id === category.id).variants[0].availableQuantity, 1);
    } finally {
      await call(`/assets/borrow-special-access/${finalGrant.id}/revoke`, 'command001', 'PATCH');
    }
  } finally {
    await db.query('UPDATE asset_borrow_special_access SET revoked_at = COALESCE(revoked_at, NOW()) WHERE id = $1', [grant.id]);
  }
});

test('preview rejects inactive personal exceptions and stale exceptions do not block editing', async () => {
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '个人例外名单复核测试', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  const member = (await call('/assets/borrow-policies')).members.find((item) => item.username === 'logistics001');
  const rule = { categoryId: category.id, mode: 'RESTRICTED', exceptions: [{ userId: member.id, effect: 'ALLOW' }] };
  await call('/assets/borrow-policies', 'logisticslead001', 'PUT', rule);
  await db.query('UPDATE semester_memberships SET is_active = FALSE WHERE user_id = $1 AND semester_id IN (SELECT id FROM semesters WHERE is_active)', [member.id]);
  try {
    await call('/assets/borrow-policies/preview', 'command001', 'POST', rule, 400);
    const policy = (await call('/assets/borrow-policies')).policies.find((item) => item.categoryId === category.id);
    assert.equal(policy.exceptions.length, 0);
    await call('/assets/borrow-policies', 'command001', 'PUT', { ...policy, mode: 'OPEN' });
  } finally {
    await db.query('UPDATE semester_memberships SET is_active = TRUE WHERE user_id = $1 AND semester_id IN (SELECT id FROM semesters WHERE is_active)', [member.id]);
  }
});

test('current-semester eligibility remains valid during semester review', async () => {
  const variant = await db.query(
    `SELECT variant.id FROM asset_variants variant
     JOIN asset_categories category ON category.id = variant.category_id
     WHERE category.name = '借用权限测试物资' AND variant.label = '通用规格'`,
  );
  assert.equal(variant.rowCount, 1);
  await db.query("UPDATE semesters SET status = 'REVIEW' WHERE is_active = TRUE");
  assert.equal((await call('/assets/permissions', 'logisticslead001')).canManageBorrowPolicy, true);
  assert.equal((await call('/assets/borrow-policies/eligibility?username=logistics001', 'logisticslead001'))[variant.rows[0].id].allowed, true);
  assert.ok((await call('/assets/borrower-options', 'logisticslead001')).some((item) => item.username === 'logistics001'));
});

test('the special access list keeps all grants that can still be revoked', async () => {
  const actor = (await db.query("SELECT id FROM users WHERE username = 'command001'")).rows[0].id;
  const semester = (await db.query('SELECT id FROM semesters WHERE is_active = TRUE')).rows[0].id;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const oldest = await db.query(`INSERT INTO asset_borrow_special_access(semester_id, subject, starts_on, ends_on, created_by, created_at)
    VALUES ($1, 'ALL', $2, $2, $3, NOW() - INTERVAL '1 day') RETURNING id`, [semester, today, actor]);
  await db.query(`INSERT INTO asset_borrow_special_access(semester_id, subject, starts_on, ends_on, created_by, revoked_at)
    SELECT $1, 'ALL', $2::date - 1, $2::date - 1, $3, NOW() FROM generate_series(1, 101)`, [semester, today, actor]);
  const grants = (await call('/assets/borrow-special-access')).grants;
  assert.ok(grants.some((grant) => grant.id === oldest.rows[0].id), 'active grants cannot disappear behind the history limit');
  assert.equal(grants.filter((grant) => grant.revokedAt || grant.endsOn < today).length, 100);
  await call(`/assets/borrow-special-access/${oldest.rows[0].id}/revoke`, 'command001', 'PATCH');
});

test('inventory display preferences persist per account and only authorized managers change public pins', async () => {
  const inventory = await call('/assets');
  const category = inventory.find((item) => item.overviewGroup !== '礼服');
  assert.ok(category && Number.isFinite(Date.parse(category.createdAt)));
  const key = `category:${category.id}`;
  const admin = await call('/assets/display-settings');
  const member = await call('/assets/display-settings', 'logistics001');
  assert.equal(member.preferences.sortMode, 'INITIAL'); assert.equal(member.canManageGlobalPins, false);
  await call('/assets/display-preferences', 'command001', 'PATCH', {
    sortMode: 'CUSTOM', customCategoryIds: [category.id], personalPinnedKeys: [key], expectedVersion: admin.preferences.version,
  });
  assert.equal((await call('/assets/display-settings', 'logistics001')).preferences.sortMode, 'INITIAL');
  const saved = await call('/assets/display-settings');
  assert.deepEqual(saved.preferences.customCategoryIds, [category.id]); assert.deepEqual(saved.preferences.personalPinnedKeys, [key]);
  await call('/assets/display-preferences', 'command001', 'PATCH', { sortMode: 'CREATED', expectedVersion: admin.preferences.version }, 409);
  await call('/assets/display-preferences', 'command001', 'PATCH', { userId: 'other', sortMode: 'INITIAL', expectedVersion: saved.preferences.version }, 400);
  const publicKeys = [key, 'group:礼服'];
  const global = await call('/assets/global-pins', 'logisticslead001', 'PUT', { keys: publicKeys, expectedVersion: admin.globalVersion });
  await call('/assets/display-preferences', 'logistics001', 'PATCH', { personalPinnedKeys: [], expectedVersion: member.preferences.version });
  assert.deepEqual((await call('/assets/display-settings', 'logistics001')).globalPinnedKeys, publicKeys);
  await call('/assets/global-pins', 'logistics001', 'PUT', { keys: [], expectedVersion: global.globalVersion }, 403);
  await call('/assets/global-pins', 'command001', 'PUT', { keys: [], expectedVersion: admin.globalVersion }, 409);
  assert.deepEqual((await call('/assets/display-settings')).globalPinnedKeys, publicKeys);
});

test('batch pause restores category and explicit variant scopes and removes temporary inherited overrides', async () => {
  const category = await call('/assets/categories', 'command001', 'POST', {
    name: '批量借用回归类别', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, borrowMode: 'OPEN',
  });
  const inherited = await call(`/assets/categories/${category.id}/variants`, 'command001', 'POST', { label: '继承规格', initialQuantity: 2 });
  const override = await call(`/assets/categories/${category.id}/variants`, 'command001', 'POST', { label: '独立规格', initialQuantity: 2 });
  const member = (await call('/assets/borrow-policies')).members.find((item) => item.username === 'logistics001');
  await call('/assets/borrow-policies', 'command001', 'PUT', { categoryId: category.id, mode: 'RESTRICTED',
    allowedPositionCodes: ['SABER_BEARER'], exceptions: [{ userId: member.id, effect: 'ALLOW' }] });
  await call('/assets/borrow-policies', 'command001', 'PUT', { categoryId: category.id, variantId: override.id, mode: 'RESTRICTED', allowedDutyGroups: ['LOGISTICS'] });
  const snapshot = (await call('/assets/borrow-policies')).policies.filter((item) => item.categoryId === category.id);
  const stockBefore = (await db.query('SELECT id, total_quantity, available_quantity FROM asset_variants WHERE category_id = $1 ORDER BY id', [category.id])).rows;
  const input = { targets: [{ categoryId: category.id }], action: 'PAUSE' };
  const preview = await call('/assets/borrow-policies/batch/preview', 'logisticslead001', 'POST', input);
  assert.equal(preview.changedPolicyCount, 2);
  await call('/assets/borrow-policies/batch', 'logisticslead001', 'PUT', { ...input, expectedRevision: preview.revision });
  const paused = (await call('/assets/borrow-policies')).policies.filter((item) => item.categoryId === category.id);
  assert.ok(paused.every((item) => item.mode === 'PAUSED')); assert.equal(paused.find((item) => !item.variantId).exceptions.length, 1);
  const resume = { ...input, action: 'RESUME' }, resumePreview = await call('/assets/borrow-policies/batch/preview', 'command001', 'POST', resume);
  await call('/assets/borrow-policies/batch', 'command001', 'PUT', { ...resume, expectedRevision: resumePreview.revision });
  assert.deepEqual((await call('/assets/borrow-policies')).policies.filter((item) => item.categoryId === category.id), snapshot);
  const selected = { targets: [{ categoryId: category.id, variantId: inherited.id }], action: 'PAUSE' };
  const selectedPreview = await call('/assets/borrow-policies/batch/preview', 'command001', 'POST', selected);
  await call('/assets/borrow-policies/batch', 'command001', 'PUT', { ...selected, expectedRevision: selectedPreview.revision });
  assert.equal((await db.query('SELECT resume_mode FROM asset_borrow_policies WHERE variant_id = $1', [inherited.id])).rows[0].resume_mode, 'INHERIT');
  const restore = { ...selected, action: 'RESUME' }, restorePreview = await call('/assets/borrow-policies/batch/preview', 'command001', 'POST', restore);
  await call('/assets/borrow-policies/batch', 'command001', 'PUT', { ...restore, expectedRevision: restorePreview.revision });
  assert.equal((await db.query('SELECT 1 FROM asset_borrow_policies WHERE variant_id = $1', [inherited.id])).rowCount, 0);
  const stale = await call('/assets/borrow-policies/batch/preview', 'command001', 'POST', input);
  await call('/assets/borrow-policies', 'command001', 'PUT', { categoryId: category.id, mode: 'OPEN' });
  await call('/assets/borrow-policies/batch', 'command001', 'PUT', { ...input, expectedRevision: stale.revision }, 409);
  assert.deepEqual((await db.query('SELECT id, total_quantity, available_quantity FROM asset_variants WHERE category_id = $1 ORDER BY id', [category.id])).rows, stockBefore);
  await call('/assets/borrow-policies/batch/preview', 'logistics001', 'POST', input, 403);
});

test('display migration preserves legacy policy scopes and conservatively restores paused inherited variants', async () => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`CREATE SCHEMA asset_display_upgrade_probe;
      SET LOCAL search_path TO asset_display_upgrade_probe, public;
      CREATE TABLE users(id UUID PRIMARY KEY);
      CREATE TABLE asset_borrow_policies(id UUID PRIMARY KEY, variant_id UUID, mode VARCHAR(20),
        allowed_member_types TEXT[] DEFAULT '{}', allowed_duty_groups TEXT[] DEFAULT '{}', allowed_position_codes TEXT[] DEFAULT '{}');
      CREATE TABLE asset_borrow_policy_exceptions(policy_id UUID, user_id UUID, effect VARCHAR(10));`);
    const ids = Array.from({ length: 6 }, (_, index) => `90000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
    await client.query('INSERT INTO users(id) VALUES ($1)', [ids[0]]);
    const modes = ['OPEN', 'PAUSED', 'PAUSED', 'PAUSED', 'PAUSED', 'PAUSED'];
    for (let index = 0; index < ids.length; index++) {
      await client.query('INSERT INTO asset_borrow_policies(id, variant_id, mode, allowed_position_codes) VALUES ($1, $2, $3, $4)',
        [ids[index], index === 2 || index === 3 ? ids[index] : null, modes[index], index === 1 ? ['SABER_BEARER'] : []]);
    }
    await client.query("INSERT INTO asset_borrow_policy_exceptions(policy_id,user_id,effect) VALUES ($1,$4,'DENY'),($2,$4,'DENY'),($3,$4,'ALLOW')", [ids[1], ids[3], ids[4], ids[0]]);
    const before = (await client.query('SELECT id, mode, allowed_member_types, allowed_duty_groups, allowed_position_codes FROM asset_borrow_policies ORDER BY id')).rows;
    await client.query(readFileSync(path.join(apiDirectory, 'db/migrations/053_asset_display_and_batch_policy.sql'), 'utf8'));
    assert.deepEqual((await client.query('SELECT id, mode, allowed_member_types, allowed_duty_groups, allowed_position_codes FROM asset_borrow_policies ORDER BY id')).rows, before);
    assert.deepEqual((await client.query('SELECT resume_mode FROM asset_borrow_policies ORDER BY id')).rows.map((row) => row.resume_mode), ['OPEN', 'RESTRICTED', 'INHERIT', 'OPEN', 'RESTRICTED', 'OPEN']);
    assert.equal((await client.query('SELECT 1 FROM asset_borrow_policy_exceptions')).rowCount, 3);
    assert.equal((await client.query('INSERT INTO asset_display_preferences(user_id) VALUES ($1) RETURNING sort_mode', [ids[0]])).rows[0].sort_mode, 'INITIAL');
  } finally { await client.query('ROLLBACK'); client.release(); }
});
