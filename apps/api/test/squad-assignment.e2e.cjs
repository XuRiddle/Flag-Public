// All writes, concurrency checks and failure injection use a uniquely named disposable database.
const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const apiDirectory = path.resolve(__dirname, '..'), settings = {};
try {
  for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) settings[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const databaseName = `flag_squad_assignment_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = { host: '127.0.0.1', port: 5432, user: process.env.POSTGRES_USER ?? settings.POSTGRES_USER ?? 'flag_guard', password: process.env.POSTGRES_PASSWORD ?? settings.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
const owner = new Pool({ ...connection, database: 'postgres' }), tokens = {}, ids = {};
let db, server, base, semesterId, squadronId, squadA, squadB, created = false, logs = '', sequence = 0;
async function response(endpoint, actor = 'command001', method = 'GET', body) {
  const result = await fetch(base + endpoint, { method, headers: { 'Content-Type': 'application/json', ...(tokens[actor] ? { Authorization: 'Bearer ' + tokens[actor] } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
  return { status: result.status, body: await result.json() };
}
async function request(endpoint, actor = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const result = await response(endpoint, actor, method, body);
  assert.equal(result.status, expected, `${endpoint}: ${JSON.stringify(result.body)}\n${result.status >= 500 ? logs.slice(-2500) : ''}`);
  return result.body;
}
async function login(username) { tokens[username] = (await request('/auth/login', '', 'POST', { username, password: 'DemoOnly-1234' })).accessToken; }
async function member(type = 'reserve_first') {
  const username = `assignment${++sequence}`;
  const id = (await db.query(`INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password)
    SELECT $1,$1,password_hash,'member',$2,'预备役',FALSE FROM users WHERE username='reserve001' RETURNING id`, [username, type])).rows[0].id;
  await db.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,account_role,org_unit) VALUES($1,$2,$3,'member','预备役')`, [semesterId, id, type]);
  await db.query('INSERT INTO squadron_memberships(squadron_id,user_id) VALUES($1,$2)', [squadronId, id]);
  ids[username] = id; await login(username); return { id, username };
}
const assign = (squad, user, actor = 'captain001') => request(`/squad-memberships/squads/${squad}/members`, actor, 'POST', { userId: user.id });
const apply = (squad, user) => request(`/squad-memberships/squads/${squad}/applications`, user.username, 'POST', { note: '预备役自主申请' });
const active = async user => (await db.query('SELECT * FROM training_squad_memberships WHERE semester_id=$1 AND user_id=$2 AND ended_at IS NULL', [semesterId, user.id])).rows;

before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening'); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['dist/main.js'], { cwd: apiDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo', DATABASE_URL: `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`,
    JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port), MAIL_ENABLED: 'false' } });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => logs = (logs + chunk).slice(-20000));
  let ready = false;
  for (let i = 0; i < 150; i++) { if (server.exitCode !== null) throw new Error(logs); try { ready = (await request('/health')).status === 'ok'; } catch {} if (ready) break; await new Promise(resolve => setTimeout(resolve, 200)); }
  assert.ok(ready, logs);
  semesterId = (await db.query('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0].id;
  squadronId = (await db.query("SELECT id FROM squadrons WHERE code='26'")).rows[0].id;
  const second = (await db.query(`INSERT INTO users(username,display_name,password_hash,role,member_type,org_unit,must_change_password)
    SELECT 'captain002','第二分队长',password_hash,'member','formal','训练组',FALSE FROM users WHERE username='captain001' RETURNING id`)).rows[0].id;
  await db.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type,duty_group,account_role,org_unit) VALUES($1,$2,'formal','TRAINING','member','训练组')`, [semesterId, second]);
  await db.query("INSERT INTO member_position_assignments(semester_id,user_id,position_code) VALUES($1,$2,'SQUAD_CAPTAIN')", [semesterId, second]);
  for (const username of ['captain001', 'captain002', 'saber001', 'command001', 'reserve001', 'logistics001', 'visitor001']) {
    ids[username] = (await db.query('SELECT id FROM users WHERE username=$1', [username])).rows[0].id; await login(username);
  }
  squadA = (await request('/squads', 'command001', 'POST', { name: '直接配置甲分队', traineeSquadronId: squadronId, captainIds: [ids.captain001] })).id;
  squadB = (await request('/squads', 'command001', 'POST', { name: '直接配置乙分队', traineeSquadronId: squadronId, captainIds: [ids.captain002] })).id;
});
after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const stopped = once(server, 'exit'); server.kill(); await stopped; }
  if (db) await db.end();
  if (created) { assert.match(databaseName, /^flag_squad_assignment_test_\d+_[a-f0-9]{6}$/); await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`); }
  await owner.end();
});

test('刀手和主席团可配置全队，分队长仅配置本人分队，其他账号不得拉人', async () => {
  for (const actor of ['command001', 'saber001']) {
    const overview = await request('/squads', actor), context = await request('/squad-memberships/context', actor);
    assert.equal(overview.canConfigure, true); assert.equal(context.canConfigure, true);
    assert.ok(context.managedSquads.some(s => s.id === squadA)); assert.ok(context.managedSquads.some(s => s.id === squadB));
  }
  const captain = await request('/squad-memberships/context', 'captain001');
  assert.equal(captain.canConfigure, false);
  assert.deepEqual(captain.managedSquads.filter(s => [squadA, squadB].includes(s.id)).map(s => s.id), [squadA]);
  assert.ok(captain.managedSquads.every(s => s.captains.some(c => c.id === ids.captain001)));
  await request(`/squad-memberships/squads/${squadB}/candidates`, 'captain001', 'GET', undefined, 403);
  const user = await member();
  for (const actor of ['captain001', 'reserve001', 'logistics001', 'visitor001']) await request(`/squad-memberships/squads/${squadB}/members`, actor, 'POST', { userId: user.id }, 403);
  await request(`/squads/${squadB}`, 'saber001', 'PATCH', { name: '刀手配置后的乙分队', captainIds: [ids.captain002] });
  await request(`/squads/${squadA}`, 'captain001', 'PATCH', { captainIds: [] }, 403);
  await request(`/squads/${squadB}`, 'captain001', 'PATCH', { name: '不得改其他分队' }, 404);
  assert.ok(!(await request('/auth/me', 'saber001')).user.capabilities.includes('organization.structure.manage'));
  await request('/squad-memberships/squads/not-a-uuid/members', 'captain001', 'POST', { userId: user.id }, 400);
});

test('直接加入立即建立归属且重试不重复建关系，旧邀请接口同样立即生效', async () => {
  const user = await member(), first = await assign(squadA, user), repeat = await assign(squadA, user);
  assert.equal(first.id, repeat.id); assert.equal((await active(user)).length, 1); assert.equal((await active(user))[0].source, 'DIRECT');
  assert.equal((await request('/squad-memberships/context', user.username)).myMembership.id, squadA);
  assert.equal(Number((await db.query('SELECT COUNT(*) AS n FROM training_squad_join_requests WHERE user_id=$1', [user.id])).rows[0].n), 0);
  const oldClientUser = await member();
  await request(`/squad-memberships/squads/${squadB}/invitations`, 'captain002', 'POST', { userId: oldClientUser.id });
  assert.equal((await active(oldClientUser))[0].squad_id, squadB);
});

test('预备役仍可申请；直接配置结束同队及其他分队的全部待审请求，旧审批不能覆盖', async () => {
  const user = await member(), own = await apply(squadA, user), other = await apply(squadB, user);
  const legacy = (await db.query(`INSERT INTO training_squad_join_requests(semester_id,squad_id,user_id,request_type,created_by)
    VALUES($1,$2,$3,'INVITATION',$4) RETURNING id`, [semesterId, squadB, user.id, ids.captain002])).rows[0];
  const inbox = await request('/inbox', 'saber001');
  assert.ok(inbox.items.some(item => item.entityId === other.id && item.priority === 'ACTION'));
  await assign(squadA, user);
  const requests = (await db.query('SELECT status,reviewed_by FROM training_squad_join_requests WHERE user_id=$1', [user.id])).rows;
  assert.equal(requests.length, 3); assert.ok(requests.every(row => row.status === 'CANCELLED' && row.reviewed_by === ids.captain001));
  for (const id of [own.id, other.id]) await request(`/squad-memberships/join-requests/${id}/review`, 'saber001', 'PATCH', { decision: 'ACCEPT' }, 409);
  await request(`/squad-memberships/join-requests/${legacy.id}/review`, user.username, 'PATCH', { decision: 'ACCEPT' }, 409);
  assert.equal((await active(user))[0].squad_id, squadA);
});

test('已加入其他分队也能直接调整，旧归属保留，旧退队申请不能结束新归属', async () => {
  const user = await member(), old = await assign(squadB, user, 'captain002');
  const exit = await request('/squad-memberships/exit-requests', user.username, 'POST', { reason: '调整前的退队申请' });
  const candidates = await request(`/squad-memberships/squads/${squadA}/candidates?search=${user.username}`, 'captain001');
  assert.equal(candidates[0].currentSquadId, squadB);
  const next = await assign(squadA, user); assert.notEqual(next.id, old.id);
  const history = (await db.query('SELECT * FROM training_squad_memberships WHERE user_id=$1 ORDER BY joined_at', [user.id])).rows;
  assert.equal(history.length, 2); assert.ok(history[0].ended_at); assert.equal(history[0].ended_by, ids.captain001);
  await request(`/squad-memberships/exit-requests/${exit.id}/review`, 'captain002', 'PATCH', { decision: 'ACCEPT' }, 409);
  assert.equal((await active(user))[0].squad_id, squadA);
});

test('两位队长同时拉人均可完成，最终仅保留最后生效的一个分队，不死锁', async () => {
  for (let i = 0; i < 3; i++) {
    const user = await member();
    await Promise.all([assign(squadA, user), assign(squadB, user, 'captain002')]);
    const memberships = await active(user); assert.equal(memberships.length, 1); assert.ok([squadA, squadB].includes(memberships[0].squad_id));
    assert.equal(Number((await db.query('SELECT COUNT(*) AS n FROM training_squad_memberships WHERE user_id=$1', [user.id])).rows[0].n), 2);
  }
});

test('审批与直接配置同时发生，无论先后，直接配置的分队最终生效', async () => {
  for (let i = 0; i < 4; i++) {
    const user = await member(), application = await apply(squadB, user);
    const [review, assignment] = await Promise.all([
      response(`/squad-memberships/join-requests/${application.id}/review`, 'captain002', 'PATCH', { decision: 'ACCEPT' }),
      response(`/squad-memberships/squads/${squadA}/members`, 'captain001', 'POST', { userId: user.id }),
    ]);
    assert.ok([200, 409].includes(review.status), JSON.stringify(review)); assert.equal(assignment.status, 201, JSON.stringify(assignment));
    assert.equal((await active(user)).length, 1); assert.equal((await active(user))[0].squad_id, squadA);
  }
});

test('自主申请与直接配置并发后没有遗留待办，队长配置仍然有效', async () => {
  const user = await member();
  const [application, assignment] = await Promise.all([
    response(`/squad-memberships/squads/${squadB}/applications`, user.username, 'POST', {}),
    response(`/squad-memberships/squads/${squadA}/members`, 'captain001', 'POST', { userId: user.id }),
  ]);
  assert.ok([201, 409].includes(application.status)); assert.equal(assignment.status, 201);
  assert.equal((await active(user))[0].squad_id, squadA);
  assert.equal(Number((await db.query("SELECT COUNT(*) AS n FROM training_squad_join_requests WHERE user_id=$1 AND status='PENDING'", [user.id])).rows[0].n), 0);
});

test('跨中队、无效身份、停用账号和归档分队仍受保护，撤销刀手全队能力即时生效', async () => {
  const formal = await member('formal'), inactive = await member(), mismatch = await member();
  await db.query('UPDATE users SET is_active=FALSE WHERE id=$1', [inactive.id]);
  const otherSquadron = (await db.query("INSERT INTO squadrons(code,name,entry_year,status) VALUES('25','跨中队验收25中队',2025,'ACTIVE') RETURNING id")).rows[0].id;
  await db.query('UPDATE squadron_memberships SET squadron_id=$2 WHERE user_id=$1', [mismatch.id, otherSquadron]);
  for (const user of [formal, inactive, mismatch]) await request(`/squad-memberships/squads/${squadA}/members`, 'captain001', 'POST', { userId: user.id }, 400);
  const archived = (await request('/squads', 'saber001', 'POST', { name: '归档分队验收', traineeSquadronId: squadronId, captainIds: [] })).id;
  await request('/squads/' + archived, 'saber001', 'PATCH', { status: 'ARCHIVED' });
  const ownSquad = (await request('/squads', 'command001', 'POST', {
    name: '兼任刀手验收分队', traineeSquadronId: squadronId, captainIds: [ids.saber001],
  })).id;
  const user = await member(); await request(`/squad-memberships/squads/${archived}/members`, 'saber001', 'POST', { userId: user.id }, 403);
  const deny = (await db.query(`INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type)
    VALUES($1,'organization.squad.configure.all','DENY','GLOBAL') RETURNING id`, [ids.saber001])).rows[0].id;
  try {
    const overview = await request('/squads', 'saber001');
    assert.equal(overview.canConfigure, false);
    assert.ok(overview.squads.some(squad => squad.id === squadB), '独立的分队查看权限仍生效');
    const context = await request('/squad-memberships/context', 'saber001');
    assert.ok(!context.managedSquads.some(squad => squad.id === squadB));
    assert.ok(context.managedSquads.some(squad => squad.id === ownSquad));
    await request(`/squad-memberships/squads/${squadB}/candidates`, 'saber001', 'GET', undefined, 403);
    await request(`/squads/${squadB}`, 'saber001', 'PATCH', { name: '撤销全队权限后不得改名' }, 404);
    await request(`/squad-memberships/squads/${squadB}/members`, 'saber001', 'POST', { userId: user.id }, 403);
    assert.equal((await active(user)).length, 0);
    await assign(ownSquad, user, 'saber001');
    assert.equal((await active(user))[0].squad_id, ownSquad);
  }
  finally { await db.query('DELETE FROM user_capability_overrides WHERE id=$1', [deny]); }
});

test('撤销刀手的全队分队配置不撤销独立职务授予的部门管理范围', async () => {
  const inDepartment = await member(), anotherMember = await member();
  const departmentId = (await db.query(`INSERT INTO organization_departments(code,name) VALUES('QA_SQUAD_DEPT','分队权限验收部门') RETURNING id`)).rows[0].id;
  const roleCode = 'QA_SQUAD_DEPT_POSITION';
  await db.query(`INSERT INTO organization_positions(code,name,description,department_id) VALUES($1,'分队部门管理验收职务','隔离测试职务',$2)`, [roleCode,departmentId]);
  await db.query(`INSERT INTO organization_position_grants(position_code,capability_code,scope_type) VALUES($1,'organization.squad.manage','DEPARTMENT')`, [roleCode]);
  const appointment = (await db.query(`INSERT INTO member_position_assignments(semester_id,user_id,position_code) VALUES($1,$2,$3) RETURNING id`, [semesterId,ids.saber001,roleCode])).rows[0].id;
  await db.query(`INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary) VALUES($1,$2,$3,TRUE)`, [semesterId,inDepartment.id,departmentId]);
  const managedSquad = (await request('/squads','command001','POST',{
    name:'部门授权验收分队',traineeSquadronId:squadronId,captainIds:[],
  })).id;
  await assign(managedSquad,inDepartment,'command001');
  const denial = (await db.query(`INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type)
    VALUES($1,'organization.squad.configure.all','DENY','GLOBAL') RETURNING id`, [ids.saber001])).rows[0].id;
  try {
    const context = await request('/squad-memberships/context','saber001');
    assert.equal(context.canConfigure,false);
    assert.ok(context.managedSquads.some(squad=>squad.id===managedSquad));
    await request(`/squads/${managedSquad}`,'saber001','PATCH',{name:'部门管理权限仍然有效'});
    await request(`/squad-memberships/squads/${managedSquad}/members`,'saber001','POST',{userId:anotherMember.id},403);
    assert.equal((await active(anotherMember)).length,0);
  } finally {
    await db.query('UPDATE member_position_assignments SET ended_at=NOW() WHERE id=$1',[appointment]);
    await db.query('DELETE FROM user_capability_overrides WHERE id=$1',[denial]);
  }
});

test('审计失败时归属调整、申请结束和新关系整体回滚', async () => {
  const user = await member(), application = await apply(squadB, user);
  await db.query(`CREATE FUNCTION fail_direct_assignment_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.action='organization.squad.member.assign' THEN RAISE EXCEPTION 'isolated audit failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER fail_direct_assignment_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION fail_direct_assignment_audit()`);
  try {
    await request(`/squad-memberships/squads/${squadA}/members`, 'captain001', 'POST', { userId: user.id }, 500);
    assert.equal((await active(user)).length, 0);
    assert.equal((await db.query('SELECT status FROM training_squad_join_requests WHERE id=$1', [application.id])).rows[0].status, 'PENDING');
  } finally { await db.query('DROP TRIGGER fail_direct_assignment_audit ON audit_logs; DROP FUNCTION fail_direct_assignment_audit()'); }
});
