// Real HTTP regression tests. Only the generated disposable database is written.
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
const databaseName = `flag_workbench_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = { host: '127.0.0.1', port: 5432, user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard', password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {}, ids = {};
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const day = offset => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
const startsOn = day(-10), endsOn = day(100);
let db, server, base, semesterId, created = false, logs = '';
async function call(endpoint, actor = 'command001', method = 'GET', body) {
  const response = await fetch(base + endpoint, {
    method, headers: { 'Content-Type': 'application/json', ...(tokens[actor] ? { Authorization: `Bearer ${tokens[actor]}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000),
  });
  const value = await response.json();
  assert.ok(response.status < 500, `${endpoint}: HTTP ${response.status}: ${logs.slice(-4000)}`);
  return { status: response.status, body: value };
}
async function request(endpoint, actor = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const response = await call(endpoint, actor, method, body);
  assert.equal(response.status, expected, `${endpoint}: ${JSON.stringify(response.body)}`);
  return response.body;
}
before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  base = `http://127.0.0.1:${port}/api`;
  const databaseUrl = `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`;
  server = spawn(process.execPath, ['dist/main.js'], {
    cwd: apiDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo', DATABASE_URL: databaseUrl, JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port) },
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { logs = (logs + chunk.toString()).slice(-20000); });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw new Error(logs);
    try { ready = (await request('/health', '')).status === 'ok'; } catch {}
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.ok(ready, logs);
  semesterId = (await db.query('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0].id;
  await db.query('UPDATE semesters SET starts_on=$1,ends_on=$2 WHERE id=$3', [startsOn, endsOn, semesterId]);
  for (const row of (await db.query('SELECT id,username FROM users')).rows) {
    ids[row.username] = row.id;
    tokens[row.username] = (await request('/auth/login', '', 'POST', { username: row.username, password: 'DemoOnly-1234' })).accessToken;
  }

});
after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const done = once(server, 'exit'); server.kill(); await done; }
  if (db) await db.end();
  if (created) {
    assert.match(databaseName, /^flag_workbench_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});



let trainingId;
test('刀手从当前有效任命获得排期和考勤权限，工作台返回真实岗位', async () => {
  const user = (await request('/auth/me', 'saber001')).user;
  assert.ok(user.capabilities.includes('attendance.read.managed'));
  assert.ok(user.capabilities.includes('attendance.manage'));
  const dashboard = await request('/dashboard', 'saber001');
  assert.equal(dashboard.workbench.dutyGroup, 'TRAINING');
  assert.ok(dashboard.workbench.positionCodes.includes('SABER_BEARER'));
  await request('/dashboard', 'visitor001', 'GET', undefined, 403);
  const observer = await request('/visiting', 'visitor001');
  assert.ok(observer.members.length > 0);
  assert.equal(observer.workbench, undefined);
});

test('刀手可新建、编辑训练并保存考勤，保留操作者，封账后生成计分流水', async () => {
  const session = await request('/attendance/sessions', 'saber001', 'POST', {
    name: '刀手工作台回归训练', sessionType: 'TRAINING', sessionDate: day(2), scheduledTime: '06:30', endTime: '07:30', location: '测试操场',
  });
  trainingId = session.id;
  await request(`/attendance/sessions/${trainingId}`, 'saber001', 'PATCH', { location: '测试广场' });
  const detail = await request(`/attendance/sessions/${trainingId}`, 'saber001');
  assert.equal(detail.session.location, '测试广场');
  assert.ok(detail.members.some(member => member.id === ids.reserve001));
  await request(`/attendance/sessions/${trainingId}/records`, 'saber001', 'PUT', {
    records: [{ userId: ids.reserve001, status: 'UNEXCUSED_LATE', notes: '工作台权限回归验证' }], closeSession: true,
  });
  const row = (await db.query(`SELECT ar.status,ar.score_event_id,ar.score_points,ts.created_by FROM attendance_records ar
    JOIN training_sessions ts ON ts.id=ar.session_id WHERE ar.session_id=$1 AND ar.user_id=$2`, [trainingId,ids.reserve001])).rows[0];
  assert.equal(row.status, 'UNEXCUSED_LATE');
  assert.equal(row.created_by, ids.saber001);
  assert.equal(row.score_event_id, null);
  assert.ok(Number(row.score_points) < 0);
  const closed = await request(`/attendance/sessions/${trainingId}`, 'saber001');
  await request(`/attendance/sessions/${trainingId}/records`, 'saber001', 'PUT', {
    records: [{ userId: ids.reserve001, status: 'UNEXCUSED_LATE', notes: '工作台权限回归验证' }],
    finalizeSession: true, expectedRevision: closed.session.revision,
  });
  const finalized = (await db.query('SELECT ar.score_event_id, se.points FROM attendance_records ar JOIN score_events se ON se.id=ar.score_event_id WHERE ar.session_id=$1 AND ar.user_id=$2', [trainingId,ids.reserve001])).rows[0];
  assert.ok(finalized.score_event_id);
  assert.equal(Number(finalized.points), Number(row.score_points));
});

test('刀手可预览、批量发布训练计划并取消未登记场次', async () => {
  const plan = { name: '刀手批量排期', startDate: day(20), endDate: day(23), weekdays: [0,1,2,3,4,5,6], scheduledTime: '06:30', endTime: '07:30', location: '测试操场' };
  const preview = await request('/attendance/sessions/batch-preview', 'saber001', 'POST', plan);
  assert.equal(preview.createCount, 4);
  await request('/attendance/sessions/batch', 'saber001', 'POST', plan);
  const rows = (await db.query('SELECT id FROM training_sessions WHERE name=$1 AND created_by=$2', [plan.name, ids.saber001])).rows;
  assert.equal(rows.length, 4);
  await request(`/attendance/sessions/${rows[0].id}/cancel`, 'saber001', 'POST', { reason: '测试排期取消' });
  assert.equal((await request(`/attendance/sessions/${rows[0].id}`, 'saber001')).session.status, 'CANCELLED');
});

test('普通队员、后勤与活动组没有考勤管理权限，参观者读取公开安排', async () => {
  for (const actor of ['reserve001', 'logistics001', 'logisticslead001', 'publicity001']) {
    const capabilities = (await request('/auth/me', actor)).user.capabilities;
    assert.ok(!capabilities.includes('attendance.manage'), actor);
    await request('/attendance/sessions', actor, 'GET', undefined, 403);
    await request('/attendance/sessions', actor, 'POST', {}, 403);
    await request(`/attendance/sessions/${trainingId}/records`, actor, 'PUT', { records: [] }, 403);
  }
  await request('/attendance/sessions', 'visitor001', 'GET', undefined, 403);
  await request(`/attendance/sessions/${trainingId}`, 'visitor001', 'GET', undefined, 403);
  assert.ok((await request('/visiting', 'visitor001')).trainings.some(item => item.id === trainingId));
  const writes = [
    ['/attendance/sessions','POST'], ['/attendance/sessions/batch-preview','POST'], ['/attendance/sessions/batch','POST'],
    [`/attendance/sessions/${trainingId}`,'PATCH'], [`/attendance/sessions/${trainingId}/cancel`,'POST'], [`/attendance/sessions/${trainingId}/records`,'PUT'],
  ];
  for (const [endpoint,method] of writes) await request(endpoint, 'visitor001', method, {}, 403);
});

test('刀手兼任独立于主部门，明确终止任职后现有登录立即失去考勤权限', async () => {
  const catalog = await request('/organization/catalog');
  const otherDepartment = catalog.departments.find(department=>department.code==='PUBLICITY');
  const current = async () => (await request('/organization/appointments')).members.find(member=>member.id===ids.saber001);
  const original = await current();
  const update = async values => {
    const live = await current();
    return request(`/organization/members/${ids.saber001}/appointments`, 'command001', 'PATCH', {
      expectedSchemaRevision:catalog.revision,expectedUpdatedAt:live.updatedAt,...values,
    });
  };
  const retained = { primaryDepartmentId:original.primaryDepartmentId,departmentIds:original.departmentIds,positionCodes:original.positionCodes };
  try {
    const transfer = { ...retained,primaryDepartmentId:otherDepartment.id,
      departmentIds:[...new Set([...original.departmentIds,otherDepartment.id])] };
    await update(transfer);
    assert.equal((await current()).primaryDepartmentId,otherDepartment.id);
    assert.ok((await request('/auth/me','saber001')).user.capabilities.includes('attendance.manage'));
    await request('/attendance/sessions','saber001');

    await update({ ...transfer,positionCodes:original.positionCodes.filter(code=>code!=='SABER_BEARER') });
    await request('/attendance/sessions','saber001','GET',undefined,403);
    assert.ok(!(await request('/auth/me','saber001')).user.capabilities.includes('attendance.manage'));
  } finally {
    await update(retained);
  }
});

test('明确拒绝考勤写权限优先于刀手任命，读取权限仍独立生效', async () => {
  const override = (await db.query(`INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type)
    VALUES ($1,'attendance.manage','DENY','GLOBAL') RETURNING id`, [ids.saber001])).rows[0].id;
  try {
    await request('/attendance/sessions', 'saber001');
    await request('/attendance/sessions/batch-preview', 'saber001', 'POST', {}, 403);
    await request(`/attendance/sessions/${trainingId}/records`, 'saber001', 'PUT', { records: [] }, 403);
    assert.ok(!(await request('/auth/me','saber001')).user.capabilities.includes('attendance.manage'));
  } finally { await db.query('DELETE FROM user_capability_overrides WHERE id=$1', [override]); }
});

test('分队长对训练和任务按本分队逐人登记，混合名单整笔拒绝，转队和卸任后立即收回权限', async () => {
  const captain = 'captain001';
  const current = (await db.query(`SELECT roster.id,roster.squad_id,squad.trainee_squadron_id
    FROM training_squad_memberships roster JOIN training_squads squad ON squad.id=roster.squad_id
    WHERE roster.user_id=$1 AND roster.semester_id=$2 AND roster.ended_at IS NULL`, [ids.reserve001, semesterId])).rows[0];
  const outside = (await db.query(`INSERT INTO users(username,password_hash,display_name,role,member_type,must_change_password)
    SELECT 'other_reserve',password_hash,'其他分队测试队员','member','reserve_first',FALSE FROM users WHERE id=$1 RETURNING id`, [ids.reserve001])).rows[0].id;
  const otherSquad = (await db.query(`INSERT INTO training_squads(semester_id,trainee_squadron_id,name)
    VALUES($1,$2,'其他测试分队') RETURNING id`, [semesterId, current.trainee_squadron_id])).rows[0].id;
  await db.query(`INSERT INTO semester_memberships(semester_id,user_id,member_type) VALUES($1,$2,'reserve_first')`, [semesterId, outside]);
  await db.query('INSERT INTO training_squad_memberships(semester_id,squad_id,user_id) VALUES($1,$2,$3)', [semesterId, otherSquad, outside]);

  const capability = 'attendance.records.manage.squad';
  const user = (await request('/auth/me', captain)).user;
  assert.ok(user.capabilities.includes(capability));
  assert.ok(!user.capabilities.includes('attendance.manage'));
  assert.ok(!user.globalCapabilities.includes(capability));
  const catalog = await request('/organization/catalog');
  assert.deepEqual(catalog.capabilityOptions.find(item => item.code === capability).scopeTypes, ['ASSIGNED_SQUADS']);
  await request('/attendance/scheduling-context', captain, 'GET', undefined, 403);
  await request('/attendance/sessions', captain, 'POST', {}, 403);
  await request('/calendar?from=' + day(5) + '&to=' + day(7), captain, 'GET', undefined, 403);

  const training = await request('/attendance/sessions', 'saber001', 'POST', {
    name: '分队考勤混合训练', sessionType: 'TRAINING', sessionDate: day(7), scheduledTime: '06:30', endTime: '07:30', location: '测试操场',
  });
  async function createTask(offset, participantIds) {
    const body = { name: `分队考勤测试任务${offset}`, sessionType: 'TASK', taskSize: 'SMALL',
      sessionDate: day(offset), scheduledTime: '06:30', endTime: '07:30', participantIds };
    const preview = await request('/attendance/sessions/preview', 'saber001', 'POST', body);
    return request('/attendance/sessions', 'saber001', 'POST', {
      ...body, expectedAudienceRevision: preview.audienceRevision, expectedPolicyVersion: preview.policyVersion,
    });
  }
  const task = await createTask(8, [ids.reserve001, outside]);
  const otherTask = await createTask(9, [outside]);
  const ownTask = await createTask(10, [ids.reserve001]);
  const sessionPath = (id) => '/attendance/sessions/' + id;
  const enrolled = (await request('/attendance/sessions', captain)).map(item => item.id);
  for (const visible of [training.id, task.id, ownTask.id]) assert.ok(enrolled.includes(visible));
  assert.ok(!enrolled.includes(otherTask.id));
  const captainTasks = await request('/attendance/sessions?sessionType=TASK', captain);
  assert.deepEqual(captainTasks.map(item => item.id), [task.id, ownTask.id]);
  assert.ok(captainTasks.every(item => item.sessionType === 'TASK'));
  assert.ok((await request('/attendance/sessions?sessionType=TRAINING', captain)).some(item => item.id === training.id));
  await request('/attendance/sessions?sessionType=UNKNOWN', captain, 'GET', undefined, 400);
  const summary = (id) => sessionPath(id) + '/summary';
  assert.deepEqual(await request(summary(task.id), captain), {
    id: task.id, sessionType: 'TASK', status: 'OPEN', finalizedAt: null,
  });
  await request(summary(otherTask.id), captain, 'GET', undefined, 404);
  await request(sessionPath(otherTask.id), captain, 'GET', undefined, 403);
  const otherRevision = (await request(sessionPath(otherTask.id))).session.revision;
  await request(sessionPath(otherTask.id) + '/records', captain, 'PUT', {
    records: [{ userId: ids.reserve001, status: 'PRESENT' }], expectedRevision: otherRevision,
  }, 400);

  const records = async (id) => (await db.query(`SELECT user_id,status,notes,recorded_by,score_event_id FROM attendance_records
    WHERE session_id=$1 ORDER BY user_id`, [id])).rows;
  for (const [id, status] of [[training.id, 'EXPLAINED_LATE'], [task.id, 'TASK_LATE']]) {
    const path = sessionPath(id);
    await request(path+'/records', 'saber001', 'PUT', { records: [{ userId: outside, status: 'PRESENT', notes: '其他分队已登记' }] });
    const detail = await request(path, captain);
    assert.equal(detail.session.memberScopeLimited, true);
    assert.equal(detail.session.canManageEntireAudience, false);
    assert.equal(detail.session.recordedCount, 0);
    assert.deepEqual(detail.members.map(m => [m.id, m.canEditAttendance]), [[ids.reserve001, true]]);
    if (id === task.id) assert.deepEqual(detail.session.participantIds, [ids.reserve001]);
    const own = { userId: ids.reserve001, status, notes: '本分队已核对' };
    const before = await records(id);
    const expectedRevision = detail.session.revision;
    await request(path+'/records', captain, 'PUT', { records: [own] }, 409);
    await request(path+'/records', captain, 'PUT', {
      records: [own, { userId: outside, status: 'ABSENT' }], expectedRevision,
    }, 403);
    assert.deepEqual(await records(id), before);
    await request(path+'/records', captain, 'PUT', { records: [own], expectedRevision });
    const actual = await records(id);
    assert.deepEqual(actual.filter(item => item.user_id === outside), before);
    assert.deepEqual(actual.find(item => item.user_id === ids.reserve001), {
      user_id: ids.reserve001, status, notes: own.notes, recorded_by: ids.captain001, score_event_id: null,
    });
    await request(path+'/records', captain, 'PUT', { records: [own], expectedRevision }, 409);
  }

  const ownDetail = await request(sessionPath(ownTask.id), captain);
  const onlyOwn = { records: [{ userId: ids.reserve001, status: 'PRESENT' }], expectedRevision: ownDetail.session.revision };
  for (const field of ['closeSession','finalizeSession']) await request(sessionPath(ownTask.id)+'/records', captain, 'PUT', { ...onlyOwn, [field]: true }, 403);
  for (const [suffix, method, body] of [['', 'PATCH', { location: '替换地点' }], ['/cancel', 'POST', { reason: '测试整场权限' }],
    ['/deletion-preview', 'GET', undefined], ['', 'DELETE', undefined]]) {
    await request(sessionPath(ownTask.id)+suffix, captain, method, body, 403);
  }
  await request(sessionPath(ownTask.id)+'/records', 'saber001', 'PUT', { records: onlyOwn.records, closeSession: true });
  const closed = await request(sessionPath(ownTask.id), captain);
  await request(sessionPath(ownTask.id)+'/records', captain, 'PUT', {
    records: [{ userId: ids.reserve001, status: 'TASK_LATE' }], expectedRevision: closed.session.revision,
  });
  const ready = await request(sessionPath(ownTask.id), 'saber001');
  await request(sessionPath(ownTask.id)+'/records', 'saber001', 'PUT', {
    records: [{ userId: ids.reserve001, status: 'TASK_LATE' }], expectedRevision: ready.session.revision, finalizeSession: true,
  });
  assert.equal((await request(sessionPath(ownTask.id), captain)).members[0].canEditAttendance, false);
  const sealedSummary = await request(summary(ownTask.id), captain);
  assert.ok(sealedSummary.finalizedAt);
  const taskHistory = await request('/attendance/sessions/history?sessionType=TASK', captain);
  assert.equal(taskHistory.find(item => item.id === ownTask.id)?.recordedCount, 1);
  assert.ok((await request('/attendance/sessions/history?sessionType=TRAINING', captain)).every(item => item.sessionType === 'TRAINING'));
  await request(sessionPath(ownTask.id)+'/records', captain, 'PUT', onlyOwn, 400);

  const beforeTransfer = await request(sessionPath(task.id), captain);
  await db.query('UPDATE training_squad_memberships SET ended_at=NOW() WHERE id=$1', [current.id]);
  await db.query('INSERT INTO training_squad_memberships(semester_id,squad_id,user_id) VALUES($1,$2,$3)', [semesterId, otherSquad, ids.reserve001]);
  await request(sessionPath(task.id)+'/records', captain, 'PUT', {
    records: [{ userId: ids.reserve001, status: 'PRESENT' }], expectedRevision: beforeTransfer.session.revision,
  }, 403);
  assert.ok(!(await request('/attendance/sessions', captain)).some(item => item.id === task.id));
  await db.query('UPDATE training_squad_captains SET ended_at=NOW() WHERE user_id=$1 AND squad_id=$2 AND ended_at IS NULL', [ids.captain001, current.squad_id]);
  await request('/attendance/sessions', captain, 'GET', undefined, 403);
  assert.ok(!(await request('/auth/me', captain)).user.capabilities.includes(capability));
});

test('当前任职人数排除停用和退队账号，兼有长期和本学期任命只计一人', async () => {
  const schema = '/developer/organization-schema';
  const developer = 'developer001';
  let catalog = await request(schema, developer);
  const departmentId = catalog.departments.find(department => department.code === 'LOGISTICS').id;
  const otherDepartmentId = catalog.departments.find(department => department.code === 'TRAINING').id;
  const originalDepartment = catalog.departments.find(department => department.id === departmentId);
  catalog = await request(schema + '/positions', developer, 'POST', {
    expectedRevision: catalog.revision, departmentId, name: '职务人数统计测试', grants: [],
  });
  const code = catalog.createdPositionCode;
  assert.ok(code);
  const positionPath = `${schema}/positions/${code}`;
  await db.query(`INSERT INTO member_position_assignments(user_id,position_code,semester_id)
    VALUES($1,$2,NULL),($1,$2,$3)`, [ids.logistics001, code, semesterId]);
  const excluded = [];
  for (const [kind, memberType, termType, active, leftOn, permanent] of [
    ['disabled','formal','formal',false,null,true],
    ['departed','formal','formal',true,null,true],
    ['retired','retired','retired',true,null,true],
    ['term_retired','formal','retired',true,null,true],
    ['expired','formal','formal',true,day(-1),false],
  ]) {
    const { id } = (await db.query(`INSERT INTO users(username,password_hash,display_name,role,member_type,is_active,left_on,account_permanent,must_change_password)
      SELECT $1,password_hash,$1,'member',$2,$3,$4,$5,FALSE FROM users WHERE id=$6 RETURNING id`,
    [`holder_${kind}`, memberType, active, leftOn, permanent, ids.logistics001])).rows[0];
    excluded.push(id);
    await db.query('INSERT INTO semester_memberships(semester_id,user_id,member_type) VALUES($1,$2,$3)', [semesterId,id,termType]);
    await db.query('INSERT INTO member_department_memberships(semester_id,user_id,department_id,is_primary) VALUES($1,$2,$3,TRUE)', [semesterId,id,departmentId]);
    await db.query('INSERT INTO member_position_assignments(user_id,position_code) VALUES($1,$2)', [id,code]);
    if (kind === 'departed') await db.query('INSERT INTO member_departures(user_id,semester_id,departed_by) VALUES($1,$2,$3)', [id,semesterId,ids.command001]);
  }

  async function counts(activeMemberCount, openAppointmentCount) {
    const latest = await request('/organization/catalog', developer);
    const department = latest.departments.find(item => item.id === departmentId);
    assert.equal(department.activeMemberCount, originalDepartment.activeMemberCount);
    assert.equal(department.openMembershipCount, originalDepartment.openMembershipCount + excluded.length);
    const position = latest.positions.find(item => item.code === code);
    assert.equal(position.activeMemberCount, activeMemberCount);
    assert.equal(position.openAppointmentCount, openAppointmentCount);
    return latest.revision;
  }
  await counts(1, 2 + excluded.length);
  const members = (await request('/organization', developer)).members;
  assert.deepEqual(members.filter(member => member.currentPositionCodes.includes(code)).map(member => member.id), [ids.logistics001]);
  assert.ok(members.some(member => excluded.includes(member.id) && member.positionCodes.includes(code)));

  await db.query('UPDATE member_position_assignments SET ended_at=NOW() WHERE user_id=$1 AND position_code=$2', [ids.logistics001,code]);
  const expectedRevision = await counts(0, excluded.length);
  const moveConflict = await request(positionPath, developer, 'PATCH', { expectedRevision, departmentId: otherDepartmentId }, 409);
  assert.equal(moveConflict.openAppointmentCount, excluded.length);
  const disableConflict = await request(positionPath, developer, 'PATCH', { expectedRevision, isActive: false }, 409);
  assert.equal(disableConflict.requiresEndAppointments, true);
  assert.equal(disableConflict.activeMemberCount, 0);
  await request(positionPath, developer, 'PATCH', { expectedRevision, isActive: false, endAppointments: true });
  await counts(0, 0);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM member_position_assignments WHERE position_code=$1', [code])).rows[0].count, 2 + excluded.length);
});
