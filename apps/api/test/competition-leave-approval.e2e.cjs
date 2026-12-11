// All changes stay in a disposable database; SMTP is restricted to loopback.
const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const apiDirectory = path.resolve(__dirname, '..');
const env = {};
try { for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
} } catch (error) { if (error.code !== 'ENOENT') throw error; }
const databaseName = `flag_competition_leave_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = { host: '127.0.0.1', port: 5432, user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard', password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
const owner = new Pool({ ...connection, database: 'postgres' });
const ids = {}, tokens = {};
let db, server, base, semesterId, created = false, logs = '', sequence = 15;
const day = (offset) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
async function request(endpoint, actor = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const response = await fetch(base + endpoint, { method, headers: { 'Content-Type': 'application/json', ...(tokens[actor] ? { Authorization: 'Bearer ' + tokens[actor] } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
  const result = await response.json();
  assert.equal(response.status, expected, `${endpoint}: ${JSON.stringify(result)}`);
  return result;
}
before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve)); base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['dist/main.js'], { cwd: apiDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo', DATABASE_URL: `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`, JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port),
    MAIL_ENABLED: 'true', MAIL_HOST: '127.0.0.1', MAIL_PORT: '9', MAIL_TEST_INSECURE: 'true', MAIL_USER: 'sender@example.test', MAIL_AUTH_CODE: 'loopback-fixture-only',
  } });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { logs = (logs + chunk).slice(-14000); });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error('Fixture API exited: ' + logs);
    try { ready = (await request('/health')).status === 'ok'; } catch {}
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, logs);
  semesterId = (await db.query('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0].id;
  await db.query('UPDATE semesters SET starts_on=$1,ends_on=$2 WHERE id=$3', [day(-10), day(100), semesterId]);
  const second = (await db.query(`INSERT INTO users(username,password_hash,display_name,role,member_type,must_change_password)
    SELECT 'command002',password_hash,'主席团002','admin','retained',FALSE FROM users WHERE username='command001' RETURNING id`)).rows[0];
  await db.query("INSERT INTO semester_memberships(semester_id,user_id,member_type,duty_group) VALUES($1,$2,'retained','PRESIDIUM')", [semesterId, second.id]);
  // This account is created after migration, so give it the actual position.
  await db.query("INSERT INTO member_position_assignments(semester_id,user_id,position_code) VALUES(NULL,$1,'TEAM_ADMIN')", [second.id]);
  await db.query("UPDATE users SET email=username||'@example.test'");
  for (const username of ['command001', 'command002', 'saber001', 'captain001', 'reserve001', 'logistics001', 'visitor001']) {
    ids[username] = (await db.query('SELECT id FROM users WHERE username=$1', [username])).rows[0].id;
    tokens[username] = (await request('/auth/login', '', 'POST', { username, password: 'DemoOnly-1234' })).accessToken;
  }
  // Keep the two fixture roles distinct so membership changes test routing,
  // rather than a saber who also legitimately remains a squad captain.
  await db.query('UPDATE training_squad_captains SET ended_at=NOW() WHERE user_id=$1 AND ended_at IS NULL', [ids.saber001]);
  const config = await request('/scoring/training-config');
  if (!config.defaults.enabledPeriods.includes('SPECIAL')) config.defaults.enabledPeriods.push('SPECIAL');
  await request(`/scoring/training-config/${semesterId}`, 'command001', 'PATCH', { expectedVersion: config.version, defaults: config.defaults, penalties: config.penalties });
});
after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const exited = once(server, 'exit'); server.kill(); await exited; }
  if (db) await db.end();
  if (created) { assert.match(databaseName, /^flag_competition_leave_test_\d+_[a-f0-9]{6}$/); await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`); }
  await owner.end();
});
async function publish(members, competition = true) {
  const offset = sequence++;
  const draft = { name: '审批权限验收' + offset, sessionType: 'TRAINING', trainingPeriod: competition ? 'SPECIAL' : 'WEEKDAY', sessionDate: day(offset), scheduledTime: '17:15', endTime: '18:15', location: '隔离测试场地' };
  if (competition) {
    const group = await request('/training-groups', 'command001', 'POST', { name: '审批测试小组' + offset, memberIds: members.map((name) => ids[name]) });
    draft.targetGroupId = group.id;
  }
  const preview = await request('/attendance/sessions/preview', 'command001', 'POST', draft);
  return request('/attendance/sessions', 'command001', 'POST', { ...draft, expectedAudienceRevision: preview.audienceRevision, expectedPolicyVersion: preview.policyVersion });
}
const createLeave = (session, actor = 'reserve001') => request('/leaves', actor, 'POST', { trainingSessionId: session.id, leaveType: 'PRIVATE', reason: '参加课程考试申请请假' });
const route = (session, actor = 'reserve001') => request('/leaves/routing-context?trainingSessionId=' + session.id, actor);
const pending = async (leave, actor) => (await request('/leaves', actor)).find((row) => row.id === leave.id);
const admins = () => [ids.command001, ids.command002].sort();
async function storedLegacy(leave, type = 'SQUAD_CAPTAINS', approver = 'captain001') {
  await db.query('UPDATE leave_requests SET routing_type=$2,approver_id=$3 WHERE id=$1', [leave.id, type, ids[approver]]);
  await db.query('DELETE FROM leave_request_approvers WHERE leave_request_id=$1', [leave.id]);
  await db.query('INSERT INTO leave_request_approvers(leave_request_id,approver_id,approver_type) VALUES($1,$2,$3)', [leave.id, ids[approver], type === 'LEGACY_RELATION' ? type : 'SQUAD_CAPTAIN']);
}

test('备赛训练按场次把预备役、正式役和刀手的请假统一路由给主席团，普通训练不变', async () => {
  const session = await publish(['reserve001', 'logistics001', 'saber001']);
  for (const actor of ['reserve001', 'logistics001', 'saber001']) {
    const context = await route(session, actor);
    assert.equal(context.routingType, 'COMPETITION_PRESIDIUM'); assert.equal(context.available, true);
    assert.equal(context.routingLabel, '主席团级别账号'); assert.equal(context.isLegacyFallback, false);
    const leave = await createLeave(session, actor);
    const assigned = await db.query('SELECT approver_id FROM eligible_leave_request_approvers WHERE leave_request_id=$1', [leave.id]);
    assert.deepEqual(assigned.rows.map((row) => row.approver_id).sort(), admins());
    for (const outsider of ['captain001', 'saber001']) {
      if (outsider !== actor) await request(`/leaves/${leave.id}/review`, outsider, 'PATCH', { status: 'APPROVED' }, 400);
    }
    await request(`/leaves/${leave.id}/review`, 'command002', 'PATCH', { status: 'APPROVED' });
  }
  const ordinary = await publish([], false);
  assert.equal((await route(ordinary)).routingType, 'SQUAD_CAPTAINS');
  const leave = await createLeave(ordinary);
  assert.equal((await pending(leave, 'captain001')).canReview, true);
  await request(`/leaves/${leave.id}/review`, 'captain001', 'PATCH', { status: 'APPROVED' });
  assert.equal((await route(ordinary, 'logistics001')).routingType, 'SABER_BEARERS');
});

test('旧分队及旧兼容关系的待审批备赛请假即时退出非主席团待办，催办同步改发主席团', async () => {
  for (const type of ['SQUAD_CAPTAINS', 'LEGACY_RELATION']) {
    const session = await publish(['reserve001']); const leave = await createLeave(session);
    await storedLegacy(leave, type);
    const before = (await db.query('SELECT to_jsonb(lr) AS record FROM leave_requests lr WHERE id=$1', [leave.id])).rows[0].record;
    assert.equal(await pending(leave, 'captain001'), undefined);
    assert.ok(!JSON.stringify(await request('/inbox', 'captain001')).includes(leave.id));
    assert.equal((await pending(leave, 'command001')).canReview, true);
    assert.equal((await pending(leave, 'reserve001')).routingType, 'COMPETITION_PRESIDIUM');
    const preview = await request('/notifications/preview', 'reserve001', 'POST', { sourceType: 'LEAVE', sourceId: leave.id });
    assert.deepEqual(preview.recipients.map((row) => row.id).sort(), admins());
    await request(`/leaves/${leave.id}/review`, 'captain001', 'PATCH', { status: 'REJECTED' }, 400);
    const after = (await db.query('SELECT to_jsonb(lr) AS record FROM leave_requests lr WHERE id=$1', [leave.id])).rows[0].record;
    assert.deepEqual(after, before, 'Read-time rerouting must not rewrite the original request');
  }
});

test('备赛销假包含旧分队分配也仅能由主席团处理，完成记录保留原审批人', async () => {
  const session = await publish(['reserve001']); const leave = await createLeave(session);
  await request(`/leaves/${leave.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
  await storedLegacy(leave);
  await db.query('UPDATE leave_requests SET reviewed_by=$2 WHERE id=$1', [leave.id, ids.captain001]);
  const requestResult = await request(`/leaves/${leave.id}/cancellation-request`, 'reserve001', 'POST');
  const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [leave.id])).rows[0];
  assert.match(requestResult.message, /主席团/);
  await db.query('DELETE FROM leave_cancellation_request_approvers WHERE cancellation_request_id=$1', [cancellation.id]);
  await db.query("INSERT INTO leave_cancellation_request_approvers(cancellation_request_id,approver_id,approver_type) VALUES($1,$2,'SQUAD_CAPTAIN')", [cancellation.id, ids.captain001]);
  const historical = await pending(leave, 'captain001');
  assert.equal(historical.canReviewCancellation, false); assert.equal(historical.approverName, '分队长001');
  assert.equal((await pending(leave, 'command002')).canReviewCancellation, true);
  await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'captain001', 'PATCH', { status: 'APPROVED' }, 400);
  await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'saber001', 'PATCH', { status: 'APPROVED' }, 400);
  await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'command002', 'PATCH', { status: 'APPROVED' });
});

test('主席团申请人不能自批请假或销假，其他主席团可处理', async () => {
  const session = await publish(['command001']);
  const context = await route(session, 'command001'); assert.equal(context.eligibleApproverNames.length, 1);
  const leave = await createLeave(session, 'command001');
  await request(`/leaves/${leave.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' }, 400);
  await request(`/leaves/${leave.id}/review`, 'command002', 'PATCH', { status: 'APPROVED' });
  await request(`/leaves/${leave.id}/cancellation-request`, 'command001', 'POST');
  const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [leave.id])).rows[0];
  await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' }, 400);
  await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'command002', 'PATCH', { status: 'REJECTED', reviewNote: '仍需按时参加训练' });
});

test('无有效主席团时预备役仍可提交等待处理，不回退刀手；账号到期和撤任即时退出审批资格', async () => {
  const session = await publish(['reserve001']);
  const leave = await createLeave(session);
  const waiting = await publish(['reserve001', 'logistics001']);
  try {
    await db.query("UPDATE users SET left_on=$1,account_permanent=FALSE WHERE id=$2", [day(-1), ids.command001]);
    await db.query("UPDATE member_position_assignments SET ended_at=NOW() WHERE user_id=$1 AND position_code='TEAM_ADMIN' AND semester_id IS NULL", [ids.command002]);
    const context = await route(session);
    assert.equal(context.available, true); assert.deepEqual(context.eligibleApproverNames, []); assert.equal(context.blockingReason, null);
    const submitted = await createLeave(waiting);
    assert.match(submitted.message, /已提交.*等待/);
    assert.equal((await db.query('SELECT approver_id FROM leave_requests WHERE id=$1', [submitted.id])).rows[0].approver_id, null);
    assert.equal((await db.query('SELECT count(*)::int n FROM eligible_leave_request_approvers WHERE leave_request_id=$1', [submitted.id])).rows[0].n, 0);
    // The new submission policy is specific to reserve members.
    assert.equal((await route(waiting, 'logistics001')).available, false);
    await request('/leaves', 'logistics001', 'POST', { trainingSessionId: waiting.id, leaveType: 'PRIVATE', reason: '当前没有有效主席团' }, 400);
    assert.equal(await pending(leave, 'command002'), undefined);
    await request(`/leaves/${leave.id}/review`, 'command002', 'PATCH', { status: 'APPROVED' }, 400);
  } finally {
    await db.query('UPDATE users SET left_on=NULL,account_permanent=FALSE WHERE id=$1', [ids.command001]);
    await db.query("UPDATE member_position_assignments SET ended_at=NULL WHERE user_id=$1 AND position_code='TEAM_ADMIN' AND semester_id IS NULL", [ids.command002]);
  }
});

async function withoutSquad(callback) {
  const ended = (await db.query('UPDATE training_squad_memberships SET ended_at=NOW() WHERE user_id=$1 AND semester_id=$2 AND ended_at IS NULL RETURNING id', [ids.reserve001, semesterId])).rows.map(row => row.id);
  try { return await callback(); }
  finally { await db.query('UPDATE training_squad_memberships SET ended_at=NULL WHERE id=ANY($1::uuid[])', [ended]); }
}

test('未入分队的预备役可按本人参训名单提交备赛请假与销假，仅主席团可审批', async () => {
  await withoutSquad(async () => {
    const session = await publish(['reserve001']);
    const option = (await request('/leaves/training-options', 'reserve001')).find(item => item.id === session.id);
    assert.ok(option.targetGroupId);
    const context = await route(session); assert.equal(context.available, true); assert.equal(context.routingType, 'COMPETITION_PRESIDIUM');
    const leave = await createLeave(session);
    await request(`/leaves/${leave.id}/review`, 'saber001', 'PATCH', { status: 'APPROVED' }, 400);
    await request(`/leaves/${leave.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' });
    await request(`/leaves/${leave.id}/cancellation-request`, 'reserve001', 'POST');
    const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [leave.id])).rows[0];
    await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'saber001', 'PATCH', { status: 'APPROVED' }, 400);
    await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'command002', 'PATCH', { status: 'APPROVED' });
  });
});

test('未入分队的预备役常规请假和销假仅由刀手处理，管理员不能绕过，待办和催办一致', async () => {
  await withoutSquad(async () => {
    const session = await publish([], false);
    assert.equal((await request('/leaves/training-options', 'reserve001')).find(item => item.id === session.id).targetGroupId, null);
    const context = await route(session);
    assert.equal(context.available, true); assert.equal(context.routingType, 'UNASSIGNED_RESERVE_SABERS'); assert.equal(context.isLegacyFallback, false);
    const beforeCount = (await request('/dashboard')).pendingApprovals;
    const leave = await createLeave(session);
    assert.equal((await pending(leave, 'saber001')).canReview, true);
    assert.equal((await pending(leave, 'command001')).canReview, false);
    assert.equal(await pending(leave, 'captain001'), undefined);
    assert.equal((await request('/dashboard')).pendingApprovals, beforeCount);
    for (const actor of ['command001', 'captain001']) await request(`/leaves/${leave.id}/review`, actor, 'PATCH', { status: 'APPROVED' }, 400);
    const adminInbox = (await request('/inbox?filter=all')).items.find(item => item.entityId === leave.id);
    assert.equal(adminInbox.category, 'NOTICE');
    const saberInbox = (await request('/inbox?filter=all', 'saber001')).items.find(item => item.entityId === leave.id);
    assert.equal(saberInbox.category, 'APPROVAL');
    const preview = await request('/notifications/preview', 'reserve001', 'POST', { sourceType: 'LEAVE', sourceId: leave.id });
    assert.deepEqual(preview.recipients.map(item => item.id), [ids.saber001]);
    await request(`/leaves/${leave.id}/review`, 'saber001', 'PATCH', { status: 'APPROVED' });
    await request(`/leaves/${leave.id}/cancellation-request`, 'reserve001', 'POST');
    const cancellation = (await db.query('SELECT id FROM leave_cancellation_requests WHERE leave_request_id=$1', [leave.id])).rows[0];
    assert.equal((await pending(leave, 'command001')).canReviewCancellation, false);
    assert.equal((await pending(leave, 'saber001')).canReviewCancellation, true);
    await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'command001', 'PATCH', { status: 'APPROVED' }, 400);
    await request(`/leaves/cancellation-requests/${cancellation.id}/review`, 'saber001', 'PATCH', { status: 'APPROVED' });
  });
});

test('未任命刀手仍允许未入分队预备役先提交，任命后自动进入其待办且不发送给旧指定管理员', async () => {
  await withoutSquad(async () => {
    const session = await publish([], false);
    const ended = (await db.query("UPDATE member_position_assignments SET ended_at=NOW() WHERE semester_id=$1 AND position_code='SABER_BEARER' AND ended_at IS NULL RETURNING id", [semesterId])).rows.map(row => row.id);
    let leave;
    try {
      const context = await route(session); assert.equal(context.available, true); assert.deepEqual(context.eligibleApproverNames, []);
      leave = await createLeave(session); assert.match(leave.message, /已提交.*等待/);
      assert.equal((await db.query('SELECT approver_id FROM leave_requests WHERE id=$1', [leave.id])).rows[0].approver_id, null);
      await request('/notifications/preview', 'reserve001', 'POST', { sourceType: 'LEAVE', sourceId: leave.id }, 400);
      assert.equal((await pending(leave, 'command001')).canReview, false);
    } finally { await db.query('UPDATE member_position_assignments SET ended_at=NULL WHERE id=ANY($1::uuid[])', [ended]); }
    assert.equal((await pending(leave, 'saber001')).canReview, true);
    await request(`/leaves/${leave.id}/review`, 'saber001', 'PATCH', { status: 'APPROVED' });
  });
});

test('加入或退出分队时待审常规请假自动在分队长与刀手间切换，申请原文不改写', async () => {
  const session = await publish([], false);
  let leave, snapshot;
  await withoutSquad(async () => {
    leave = await createLeave(session);
    snapshot = (await db.query('SELECT to_jsonb(lr) record FROM leave_requests lr WHERE id=$1', [leave.id])).rows[0].record;
    await db.query("UPDATE users SET member_type='reserve_second' WHERE id=$1", [ids.reserve001]);
    await db.query("UPDATE semester_memberships SET member_type='reserve_second' WHERE semester_id=$1 AND user_id=$2", [semesterId, ids.reserve001]);
    try { assert.equal((await route(session)).routingType, 'UNASSIGNED_RESERVE_SABERS'); }
    finally {
      await db.query("UPDATE users SET member_type='reserve_first' WHERE id=$1", [ids.reserve001]);
      await db.query("UPDATE semester_memberships SET member_type='reserve_first' WHERE semester_id=$1 AND user_id=$2", [semesterId, ids.reserve001]);
    }
  });
  assert.equal((await pending(leave, 'captain001')).canReview, true);
  assert.equal((await pending(leave, 'reserve001')).routingType, 'SQUAD_CAPTAINS');
  assert.equal(await pending(leave, 'saber001'), undefined);
  await withoutSquad(async () => {
    assert.equal((await pending(leave, 'saber001')).canReview, true);
    assert.equal((await pending(leave, 'command001')).canReview, false);
    assert.equal(await pending(leave, 'captain001'), undefined);
  });
  assert.deepEqual((await db.query('SELECT to_jsonb(lr) record FROM leave_requests lr WHERE id=$1', [leave.id])).rows[0].record, snapshot);
});

test('已入分队但暂缺有效分队长的预备役也可先提交，保持分队审批路径', async () => {
  const session = await publish([], false);
  const ended = (await db.query('UPDATE training_squad_captains SET ended_at=NOW() WHERE squad_id IN (SELECT squad_id FROM training_squad_memberships WHERE user_id=$1 AND semester_id=$2 AND ended_at IS NULL) AND ended_at IS NULL RETURNING id', [ids.reserve001, semesterId])).rows.map(row => row.id);
  let leave;
  try {
    const context = await route(session); assert.equal(context.available, true); assert.equal(context.routingType, 'SQUAD_CAPTAINS'); assert.deepEqual(context.eligibleApproverNames, []);
    leave = await createLeave(session); assert.match(leave.message, /已提交.*等待/);
  } finally { await db.query('UPDATE training_squad_captains SET ended_at=NULL WHERE id=ANY($1::uuid[])', [ended]); }
  assert.equal((await pending(leave, 'captain001')).canReview, true);
});

test('不能通过伪造训练场次读取非本人可参加场次的审批上下文', async () => {
  const session = await publish(['reserve001']);
  await request('/leaves/routing-context?trainingSessionId=' + session.id, 'logistics001', 'GET', undefined, 400);
  await request('/leaves/routing-context?trainingSessionId=not-a-uuid', 'reserve001', 'GET', undefined, 400);
});

test('已发布训练在小组和全队之间切换时，待审批权限跟随当前场次范围且原请求不被重写', async () => {
  const session = await publish(['reserve001']); const leave = await createLeave(session);
  const groupId = (await db.query('SELECT target_group_id FROM training_sessions WHERE id=$1', [session.id])).rows[0].target_group_id;
  const before = (await db.query('SELECT to_jsonb(lr) AS record FROM leave_requests lr WHERE id=$1', [leave.id])).rows[0].record;
  const fullTeam = await request(`/attendance/sessions/${session.id}/audience-preview`, 'command001', 'POST', { targetSquadronId: null });
  await request(`/attendance/sessions/${session.id}/audience`, 'command001', 'PATCH', { targetSquadronId: null, impactRevision: fullTeam.impactRevision });
  assert.equal((await pending(leave, 'captain001')).canReview, true);
  assert.equal((await pending(leave, 'reserve001')).routingType, 'SQUAD_CAPTAINS');
  const back = await request(`/attendance/sessions/${session.id}/audience-preview`, 'command001', 'POST', { targetGroupId: groupId });
  await request(`/attendance/sessions/${session.id}/audience`, 'command001', 'PATCH', { targetGroupId: groupId, impactRevision: back.impactRevision });
  assert.equal(await pending(leave, 'captain001'), undefined);
  assert.equal((await pending(leave, 'command001')).canReview, true);
  const after = (await db.query('SELECT to_jsonb(lr) AS record FROM leave_requests lr WHERE id=$1', [leave.id])).rows[0].record;
  assert.deepEqual(after, before);
});

test('自定义部门请假查阅职务可查看范围内备赛记录，且不获得审批权', async () => {
  const session = await publish(['reserve001', 'logistics001']);
  const reserveLeave = await createLeave(session, 'reserve001');
  const logisticsLeave = await createLeave(session, 'logistics001');
  assert.equal(await pending(reserveLeave, 'captain001'), undefined);
  assert.equal(await pending(logisticsLeave, 'captain001'), undefined);

  await db.query(`INSERT INTO organization_positions(code,name,description,sort_order,department_id)
    SELECT 'QA_COMP_READ','测试请假查阅','隔离测试',999,id FROM organization_departments WHERE code='TRAINING'`);
  await db.query(`INSERT INTO organization_position_grants(position_code,capability_code,scope_type)
    VALUES('QA_COMP_READ','leave.read.managed','DEPARTMENT')`);
  await db.query(`INSERT INTO member_position_assignments(semester_id,user_id,position_code)
    VALUES($1,$2,'QA_COMP_READ')`, [semesterId, ids.captain001]);

  const visible = await pending(reserveLeave, 'captain001');
  assert.ok(visible);
  assert.equal(visible.canReview, false);
  assert.equal(await pending(logisticsLeave, 'captain001'), undefined);
  await request(`/leaves/${reserveLeave.id}/review`, 'captain001', 'PATCH', { status: 'APPROVED' }, 400);
});
