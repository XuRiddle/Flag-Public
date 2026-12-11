// Exercise real HTTP workflows in a disposable local database, never the business database.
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
const root = path.resolve(apiDirectory, '../..');
const env = {};
try {
  for (const line of readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const databaseName = `flag_inbox_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = {
  host: '127.0.0.1', port: 5432,
  user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',
  password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev',
};
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {};
let db, server, base, variantId, squadId, created = false, serverLogs = '';

async function request(endpoint, username = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const response = await fetch(`${base}${endpoint}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tokens[username] ? { Authorization: `Bearer ${tokens[username]}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  if (response.status >= 500) throw new Error(`HTTP ${response.status} at ${endpoint}: ${serverLogs.slice(-4500)}`);
  const result = await response.json();
  assert.equal(response.status, expected, `${endpoint}: ${JSON.stringify(result)}`);
  return result;
}

async function inboxItem(username, entityId, type) {
  const result = await request('/inbox', username);
  const item = result.items.find((entry) => entry.entityId === entityId && entry.type === type);
  assert.ok(item, `${username} should see ${type} ${entityId}`);
  return item;
}

async function assertRead(username, entityId, type, expected) {
  const item = await inboxItem(username, entityId, type);
  assert.equal(item.isRead, expected, `${username}: ${type} ${item.status}`);
  const unread = await request('/inbox?filter=unread', username);
  assert.equal(unread.items.some((entry) => entry.key === item.key), !expected);
  return item;
}

async function markCurrent(username, entityId, type) {
  const item = await inboxItem(username, entityId, type);
  await request('/inbox/read', username, 'POST', { itemKeys: [item.key] });
  return item;
}

async function uniformRequest(username = 'reserve001') {
  return request('/assets/loan-requests', username, 'POST', {
    purpose: '隔离数据库消息验收', items: [{ variantId, quantity: 1 }],
  });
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
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { serverLogs = (serverLogs + chunk.toString()).slice(-12000); });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(`API exited: ${serverLogs}`);
    try { ready = (await request('/health')).status === 'ok'; } catch {}
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, 'Isolated inbox API failed to start');
  const observer = (await db.query(`INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password)
    SELECT 'observer001','消息观察员',password_hash,'admin','retained','主席团',FALSE FROM users WHERE username='command001' RETURNING id`)).rows[0].id;
  await db.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,duty_group,org_unit,account_role)
    SELECT id,$1,'retained','PRESIDIUM','主席团','admin' FROM semesters WHERE is_active=TRUE`, [observer]);
  // The second reviewer needs an active appointment to see the same queue.
  await db.query(`INSERT INTO member_position_assignments(user_id,semester_id,position_code)
    SELECT $1,id,'TEAM_ADMIN' FROM semesters WHERE is_active=TRUE`, [observer]);
  for (const username of ['command001', 'observer001', 'reserve001', 'captain001', 'saber001', 'logistics001', 'logisticslead001', 'publicity001']) {
    tokens[username] = (await request('/auth/login', '', 'POST', { username, password: 'DemoOnly-1234' })).accessToken;
  }
  const category = (await db.query("SELECT id FROM asset_categories WHERE overview_group='礼服' AND allow_partial_return=TRUE ORDER BY name LIMIT 1")).rows[0].id;
  variantId = (await db.query("INSERT INTO asset_variants(category_id,label,total_quantity,available_quantity) VALUES($1,'消息验收专用规格',100,100) RETURNING id", [category])).rows[0].id;
  squadId = (await db.query("SELECT id FROM training_squads WHERE status='ACTIVE' LIMIT 1")).rows[0].id;
});

after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const exited = once(server, 'exit'); server.kill(); await exited; }
  if (db) await db.end();
  if (created) {
    assert.match(databaseName, /^flag_inbox_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});

test('请假审批结果对处理人已读，其他审批人和申请人收到新未读，汇总与筛选一致', async () => {
  const training = await request('/attendance/sessions', 'command001', 'POST', { name: '消息审批测试训练', sessionType: 'TRAINING', endTime: '22:15', sessionDate: '2026-11-23', trainingPeriod: 'WEEKDAY' });
  const leave = await request('/leaves', 'reserve001', 'POST', { trainingSessionId: training.id, leaveType: 'PRIVATE', trainingDate: '2026-11-23', reason: '独立验证处理人已读' });
  await markCurrent('captain001', leave.id, 'LEAVE');
  const old = await markCurrent('saber001', leave.id, 'LEAVE');
  await request(`/leaves/${leave.id}/review`, 'captain001', 'PATCH', { status: 'APPROVED' });
  await assertRead('captain001', leave.id, 'LEAVE', true);
  const updated = await assertRead('saber001', leave.id, 'LEAVE', false);
  assert.notEqual(updated.key, old.key);
  await assertRead('reserve001', leave.id, 'LEAVE', false);
  await assertRead('command001', leave.id, 'LEAVE', false);
  assert.equal((await request('/inbox', 'logistics001')).items.some((item) => item.entityId === leave.id), false);
  const list = await request('/inbox', 'captain001');
  assert.deepEqual(await request('/inbox/summary', 'captain001'), list.counts);
  assert.equal(list.counts.unread, list.items.filter((item) => !item.isRead).length);

  await request(`/leaves/${leave.id}/cancellation-request`, 'reserve001', 'POST');
  const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [leave.id])).rows[0];
  await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'saber001', 'PATCH', { status: 'APPROVED' });
  await assertRead('saber001', cancellation.id, 'LEAVE', true);
  await assertRead('captain001', cancellation.id, 'LEAVE', false);
  await assertRead('reserve001', cancellation.id, 'LEAVE', false);
});

test('礼服审批与出库分人办理：每一步只自动读掉该步骤实际处理人的结果', async () => {
  const application = await uniformRequest();
  await request(`/assets/loan-requests/${application.id}/review`, 'logistics001', 'PATCH', { status: 'APPROVED' });
  await assertRead('logistics001', application.id, 'UNIFORM_REQUEST', true);
  const waiting = await assertRead('logisticslead001', application.id, 'UNIFORM_REQUEST', false);
  assert.equal(waiting.priority, 'ACTION');
  assert.equal(waiting.link, '/asset-borrow');
  await markCurrent('logisticslead001', application.id, 'UNIFORM_REQUEST');
  const dispatched = await request(`/assets/loan-requests/${application.id}/dispatch`, 'logisticslead001', 'PATCH');
  const completed = await assertRead('logisticslead001', application.id, 'UNIFORM_REQUEST', true);
  assert.equal(completed.link, '/asset-borrow?history=borrow');
  await assertRead('logistics001', application.id, 'UNIFORM_REQUEST', false);
  await assertRead('command001', application.id, 'UNIFORM_REQUEST', false);
  await assertRead('reserve001', application.id, 'UNIFORM_REQUEST', false);
  const outstanding = await assertRead('logisticslead001', dispatched.loanId, 'LOAN', false);
  assert.equal(outstanding.priority, 'ACTION');
  assert.equal(outstanding.link, '/asset-return');
});

test('批准人仍需出库时保留未读待办，包括有权限处理本人申请的账号', async () => {
  for (const requester of ['reserve001', 'command001']) {
    const application = await uniformRequest(requester);
    await markCurrent('command001', application.id, 'UNIFORM_REQUEST');
    await request(`/assets/loan-requests/${application.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
    const waiting = await assertRead('command001', application.id, 'UNIFORM_REQUEST', false);
    assert.equal(waiting.actionLabel, '前往出库');
    await request(`/assets/loan-requests/${application.id}/dispatch`, 'command001', 'PATCH');
    await assertRead('command001', application.id, 'UNIFORM_REQUEST', true);
    await assertRead('observer001', application.id, 'UNIFORM_REQUEST', false);
  }
});

test('部分归还继续提醒，重复部分归还更新消息，全部归还仅对最后登记人自动已读', async () => {
  const loan = await request('/assets/loans', 'command001', 'POST', {
    borrowerUsername: 'reserve001', purpose: '分步归还消息验收', items: [{ variantId, quantity: 3 }],
  });
  const part = { items: [{ variantId, quantity: 1 }] };
  await request(`/assets/loans/${loan.id}/return`, 'command001', 'POST', part);
  assert.equal((await assertRead('command001', loan.id, 'LOAN', false)).status, 'PARTIAL');
  const old = await markCurrent('command001', loan.id, 'LOAN');
  await request(`/assets/loans/${loan.id}/return`, 'command001', 'POST', part);
  assert.notEqual((await assertRead('command001', loan.id, 'LOAN', false)).key, old.key);
  await markCurrent('command001', loan.id, 'LOAN');
  await request(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', part);
  const completed = await assertRead('logisticslead001', loan.id, 'LOAN', true);
  assert.equal(completed.link, '/asset-return?history=return');
  await assertRead('logistics001', loan.id, 'LOAN', false);
  await assertRead('command001', loan.id, 'LOAN', false);
  await assertRead('reserve001', loan.id, 'LOAN', false);
});

test('仓库待办处理后由本人已读，其他人再次删除时原处理人会收到新提醒', async () => {
  const note = await request(`/assets/variants/${variantId}/notes`, 'command001', 'POST', { content: '测试独立已读状态' });
  await request(`/assets/notes/${note.id}/resolve`, 'logistics001', 'PATCH');
  await assertRead('logistics001', note.id, 'ASSET_NOTE', true);
  await assertRead('command001', note.id, 'ASSET_NOTE', false);
  await request(`/assets/notes/${note.id}`, 'command001', 'DELETE');
  await assertRead('command001', note.id, 'ASSET_NOTE', true);
  await assertRead('logistics001', note.id, 'ASSET_NOTE', false);
});

test('缺少最后经办记录的历史结果不能误归给借出人或先前部分归还人', async () => {
  const loan = await request('/assets/loans', 'command001', 'POST', {
    borrowerUsername: 'reserve001', purpose: '旧资料缺少经办记录验收', items: [{ variantId, quantity: 2 }],
  });
  await request(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', { items: [{ variantId, quantity: 1 }] });
  // Simulate an imported final return without a recorded final handler.
  await db.query("UPDATE asset_loans SET status='RETURNED',returned_at=NOW()+INTERVAL '1 second' WHERE id=$1", [loan.id]);
  await assertRead('command001', loan.id, 'LOAN', false);
  await assertRead('logisticslead001', loan.id, 'LOAN', false);
});

test('类别提议处理后只对审批人已读', async () => {
  const proposal = await request('/assets/category-proposals', 'logistics001', 'POST', {
    name: '消息验收类别', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, reason: '隔离测试申请类别',
  });
  await request(`/assets/category-proposals/${proposal.id}/review`, 'command001', 'PATCH', { status: 'REJECTED', reviewNote: '测试退回通知' });
  await assertRead('command001', proposal.id, 'CATEGORY_PROPOSAL', true);
  await assertRead('observer001', proposal.id, 'CATEGORY_PROPOSAL', false);
  await assertRead('logistics001', proposal.id, 'CATEGORY_PROPOSAL', false);
});

test('失败的处理不会自动已读，申请人主动撤销只读掉自己的撤销结果', async () => {
  const application = await uniformRequest();
  await request(`/assets/loan-requests/${application.id}/dispatch`, 'logistics001', 'PATCH', undefined, 403);
  assert.equal((await assertRead('logistics001', application.id, 'UNIFORM_REQUEST', false)).status, 'PENDING');
  await request(`/assets/loan-requests/${application.id}/cancel`, 'reserve001', 'PATCH');
  await assertRead('reserve001', application.id, 'UNIFORM_REQUEST', true);
  await assertRead('logistics001', application.id, 'UNIFORM_REQUEST', false);
  const training = await request('/attendance/sessions', 'command001', 'POST', { name: '消息撤销测试训练', sessionType: 'TRAINING', endTime: '22:15', sessionDate: '2026-11-24', trainingPeriod: 'WEEKDAY' });
  const leave = await request('/leaves', 'reserve001', 'POST', { trainingSessionId: training.id, leaveType: 'PRIVATE', trainingDate: '2026-11-24', reason: '取消操作已读验收' });
  await request(`/leaves/${leave.id}/cancel`, 'reserve001', 'PATCH');
  await assertRead('reserve001', leave.id, 'LEAVE', true);
  await assertRead('captain001', leave.id, 'LEAVE', false);
});

test('注册结果按当前版本处理人已读，其他人重置及申请人重提后仍产生新提醒', async () => {
  const profile = { college: '第二书院', displayName: '消息验收申请人', memberType: 'formal', dutyGroup: 'LOGISTICS', positionCodes: [], gradeLabel: '大二' };
  const submitted = await request('/registration', '', 'POST', { ...profile, studentNo: '9909020101', password: 'InboxVerify@9872' });
  const id = submitted.application.id;
  const reviewed = await request(`/registration/admin/${id}/review`, 'command001', 'POST', {
    decision: 'REJECTED', expectedRevision: submitted.application.revision, note: '请补充资料',
  });
  await assertRead('command001', id, 'REGISTRATION', true);
  await assertRead('observer001', id, 'REGISTRATION', false);
  const reset = await request(`/registration/admin/${id}/reset-password`, 'observer001', 'POST', { expectedRevision: reviewed.application.revision });
  await assertRead('observer001', id, 'REGISTRATION', true);
  await assertRead('command001', id, 'REGISTRATION', false);
  await request('/registration/revise', '', 'POST', {
    studentNo: '9909020101', password: reset.temporaryPassword, expectedRevision: reviewed.application.revision + 1, profile,
  });
  await assertRead('command001', id, 'REGISTRATION', false);
  await assertRead('observer001', id, 'REGISTRATION', false);
});

test('分队退出与再次加入的审批结果按实际审批人区分已读', async () => {
  const exit = await request('/squad-memberships/exit-requests', 'reserve001', 'POST', { reason: '消息验收退出分队' });
  await request(`/squad-memberships/exit-requests/${exit.id}/review`, 'captain001', 'PATCH', { decision: 'ACCEPT' });
  await assertRead('captain001', exit.id, 'SQUAD', true);
  await assertRead('saber001', exit.id, 'SQUAD', false);
  await assertRead('reserve001', exit.id, 'SQUAD', false);
  const join = await request(`/squad-memberships/squads/${squadId}/applications`, 'reserve001', 'POST', { note: '消息验收重新申请加入' });
  await request(`/squad-memberships/join-requests/${join.id}/review`, 'saber001', 'PATCH', { decision: 'ACCEPT' });
  await assertRead('saber001', join.id, 'SQUAD', true);
  await assertRead('captain001', join.id, 'SQUAD', false);
  await assertRead('reserve001', join.id, 'SQUAD', false);
});
