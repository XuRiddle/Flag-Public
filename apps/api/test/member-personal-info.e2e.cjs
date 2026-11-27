// All writes in this suite target a disposable database, never the local business database.
const assert = require('node:assert/strict');
const { test, before, after, beforeEach } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes, randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const ExcelJS = require('exceljs');

const directory = path.resolve(__dirname, '..');
const env = {};
try {
  for (const line of readFileSync(path.resolve(directory, '../../.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const connection = { host: '127.0.0.1', port: 5432,
  user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',
  password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
const databaseName = `flag_personal_info_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const owner = new Pool({ ...connection, database: 'postgres' });
let db, server, base, created = false, logs = '', semesterId;
const tokens = {}, ids = {}, scopes = {};
const measurements = { gender: 'MALE', heightCm: 175.5, weightKg: 65.5, clothingSize: '175', trouserSize: '175', shoeSize: '42.5', headCircumferenceCm: 57.5,
  dormitory: '测试楼 101', politicalStatus: '群众', ethnicity: '汉族', shoulderWidthCm: 43.5, sleeveLengthCm: 60,
  chestCircumferenceCm: 95, waistCircumferenceCm: 78, hipCircumferenceCm: 96, trouserLengthCm: 104, calfCircumferenceCm: 35, footLengthCm: 26.5 };

const password = 'SizeVerify@7264';
let studentNo = 8800010000;
const registrationProfile = (extra = {}) => ({ displayName: '尺码验收队员', college: '第二书院', gradeLabel: '大一', memberType: 'reserve_first', dutyGroup: 'TRAINING', positionCodes: [], ...extra });
const exportBody = (extra = {}) => ({ fields: ['displayName', 'studentNo', 'gender', 'phone', 'heightCm', 'clothingSize', 'shoeSize'], scopeType: 'ALL', accountStatus: 'ACTIVE', ...extra });

async function request(endpoint, { username = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200 } = {}) {
  const response = await fetch(`${base}${endpoint}`, { method,
    headers: { ...(tokens[username] ? { Authorization: `Bearer ${tokens[username]}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
  if (response.status >= 500) throw new Error(`HTTP ${response.status} at ${endpoint}: ${logs.slice(-4000)}`);
  const result = response.headers.get('content-type')?.includes('spreadsheetml') ? Buffer.from(await response.arrayBuffer()) : await response.json();
  assert.equal(response.status, expected, `${endpoint}: ${Buffer.isBuffer(result) ? 'xlsx' : JSON.stringify(result)}`);
  return { body: result, headers: response.headers };
}
async function workbook(body) {
  const result = await request('/reports/members/export', { method: 'POST', body });
  const book = new ExcelJS.Workbook(); await book.xlsx.load(result.body);
  assert.equal(book.worksheets.length, 1);
  return { sheet: book.worksheets[0], headers: result.headers };
}
async function register(extra = {}) {
  const number = String(++studentNo);
  const result = await request('/registration', { username: '', method: 'POST', body: { ...registrationProfile(extra), studentNo: number, password } });
  return result.body.application;
}
async function approve(application, extra = {}) {
  return (await request(`/registration/admin/${application.id}/review`, { method: 'POST', body: {
    decision: 'APPROVED', expectedRevision: application.revision, note: '隔离验收',
    profile: registrationProfile({ role: 'member', captainSquadIds: [], ...extra }),
  } })).body.application;
}

before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['dist/main.js'], { cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo',
      DATABASE_URL: `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`,
      JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port) } });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { logs = (logs + chunk.toString()).slice(-14000); });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(`API exited: ${logs}`);
    try { ready = (await request('/health', { username: '' })).body.status === 'ok'; } catch {}
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, `API did not become ready: ${logs}`);
  for (const username of ['command001', 'reserve001', 'captain001', 'saber001', 'logisticslead001', 'visitor001']) {
    const login = await request('/auth/login', { username: '', method: 'POST', body: { username, password: 'DemoOnly-1234' } });
    tokens[username] = login.body.accessToken; ids[username] = login.body.user.id;
  }
  semesterId = (await db.query('SELECT id FROM semesters WHERE is_active=TRUE')).rows[0].id;
  scopes.squadron = (await db.query("INSERT INTO squadrons(code,name,entry_year) VALUES ('size-test','尺码测试中队',2026) RETURNING id")).rows[0].id;
  await db.query('UPDATE squadron_memberships SET ended_at=NOW() WHERE user_id=$1 AND ended_at IS NULL', [ids.reserve001]);
  await db.query('INSERT INTO squadron_memberships(squadron_id,user_id) VALUES ($1,$2)', [scopes.squadron, ids.reserve001]);
  scopes.squad = (await db.query("INSERT INTO training_squads(semester_id,trainee_squadron_id,name) VALUES ($1,$2,'尺码测试分队') RETURNING id", [semesterId, scopes.squadron])).rows[0].id;
  await db.query('UPDATE training_squad_memberships SET ended_at=NOW() WHERE user_id=$1 AND semester_id=$2 AND ended_at IS NULL', [ids.reserve001, semesterId]);
  await db.query('INSERT INTO training_squad_memberships(semester_id,squad_id,user_id) VALUES ($1,$2,$3)', [semesterId, scopes.squad, ids.reserve001]);
  await db.query('INSERT INTO training_squad_captains(squad_id,user_id) VALUES ($1,$2)', [scopes.squad, ids.captain001]);
  await db.query('INSERT INTO training_squad_captains(squad_id,user_id,ended_at) VALUES ($1,$2,NOW())', [scopes.squad, ids.saber001]);
  scopes.group = (await db.query("INSERT INTO competition_groups(semester_id,name) VALUES ($1,'尺码测试小组') RETURNING id", [semesterId])).rows[0].id;
  await db.query('INSERT INTO competition_group_members(group_id,user_id) VALUES ($1,$2),($1,$3)', [scopes.group, ids.reserve001, ids.saber001]);
  scopes.empty = (await db.query("INSERT INTO competition_groups(semester_id,name) VALUES ($1,'尺码空小组') RETURNING id", [semesterId])).rows[0].id;
});
beforeEach(async () => { if (db) await db.query('DELETE FROM registration_rate_limits'); });
after(async () => {
  if (server && server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
  if (db) await db.end();
  if (created) { assert.match(databaseName, /^flag_personal_info_test_[0-9]+_[a-f0-9]{6}$/); await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`); }
  await owner.end();
});

test('旧账号新增字段为空，不影响既有联系方式和组织资料', async () => {
  const before = (await db.query('SELECT student_no,phone,org_unit FROM users WHERE id=$1', [ids.reserve001])).rows[0];
  const own = (await request('/profile', { username: 'reserve001' })).body;
  for (const key of Object.keys(measurements)) assert.equal(own[key], null);
  assert.equal(own.phone, before.phone); assert.equal(own.studentNo, before.student_no); assert.equal(own.orgUnit, before.org_unit);
  assert.equal(own.password_hash, undefined);
});

test('队员即时维护本人尺码，无需审批且不修改他人资料', async () => {
  const previousRequests = (await db.query('SELECT COUNT(*) FROM college_change_requests')).rows[0].count;
  await request('/profile', { username: 'reserve001', method: 'PATCH', body: measurements });
  const own = (await request('/profile', { username: 'reserve001' })).body;
  for (const [key, value] of Object.entries(measurements)) assert.equal(own[key], value);
  assert.equal((await db.query('SELECT COUNT(*) FROM college_change_requests')).rows[0].count, previousRequests);
  assert.equal((await request('/profile')).body.heightCm, null);
  assert.equal((await db.query("SELECT COUNT(*) FROM audit_logs WHERE actor_id=$1 AND action='profile.personal_info.update'", [ids.reserve001])).rows[0].count, '1');
});

test('部分更新与清空不覆盖其他尺码，拒绝非法范围、精度和越权字段', async () => {
  await request('/profile', { username: 'reserve001', method: 'PATCH', body: { clothingSize: '  180  ', headCircumferenceCm: '' } });
  const own = (await request('/profile', { username: 'reserve001' })).body;
  assert.equal(own.clothingSize, '180'); assert.equal(own.heightCm, 175.5); assert.equal(own.headCircumferenceCm, null);
  for (const body of [{ heightCm: 0 }, { weightKg: 301 }, { headCircumferenceCm: 81 }, { heightCm: 175.55 }, { heightCm: 'wrong' }, { clothingSize: 'a'.repeat(31) }, { clothingSize: 'XL' }, { clothingSize: '167' }, { shoeSize: '265' }, { shoeSize: '42.5（欧码）' }, { shoeSize: '42.25' }, { gender: 'INVALID' }, { userId: ids.command001, heightCm: 180 }, { role: 'admin' }, {}]) {
    await request('/profile', { username: 'reserve001', method: 'PATCH', body, expected: 400 });
  }
  assert.equal((await request('/profile', { username: 'reserve001' })).body.heightCm, 175.5);
});

test('系统管理员可代填和清空尺码，保持学期身份和职务', async () => {
  const positions = (await db.query('SELECT id,position_code,ended_at FROM member_position_assignments WHERE user_id=$1 ORDER BY id', [ids.saber001])).rows;
  await request(`/members/${ids.saber001}`, { method: 'PATCH', body: { ...measurements, gender: 'FEMALE' } });
  let members = (await request('/members')).body;
  assert.equal(members.find((member) => member.id === ids.saber001).gender, 'FEMALE');
  assert.equal(members.find((member) => member.id === ids.saber001).headCircumferenceCm, 57.5);
  await request(`/members/${ids.saber001}`, { method: 'PATCH', body: { trouserSize: null } });
  members = (await request('/members')).body;
  assert.equal(members.find((member) => member.id === ids.saber001).trouserSize, null);
  assert.deepEqual((await db.query('SELECT id,position_code,ended_at FROM member_position_assignments WHERE user_id=$1 ORDER BY id', [ids.saber001])).rows, positions);
});

test('普通队员、分队长、后勤组长和参观者不能修改他人或导出人员隐私', async () => {
  for (const username of ['reserve001', 'captain001', 'logisticslead001', 'visitor001']) {
    await request(`/members/${ids.saber001}`, { username, method: 'PATCH', body: { heightCm: 180 }, expected: 403 });
    await request('/reports/members/options', { username, expected: 403 });
    await request('/reports/members/preview', { username, method: 'POST', body: exportBody(), expected: 403 });
    await request('/reports/members/export', { username, method: 'POST', body: exportBody(), expected: 403 });
  }
  await request('/profile', { username: 'visitor001', method: 'PATCH', body: { heightCm: 180 } });
  assert.equal((await request('/profile', { username: 'visitor001' })).body.heightCm, 180);
  await request('/reports/members/options', { username: '', expected: 401 });
});

test('管理员建号支持选填资料，原有建号和首次改密行为兼容', async () => {
  const result = (await request('/members', { method: 'POST', body: { username: 'size-created', displayName: '尺码新建队员', role: 'member', memberType: 'formal', dutyGroup: 'TRAINING', ...measurements } })).body;
  const member = (await request('/members')).body.find((item) => item.id === result.id);
  assert.equal(member.heightCm, 175.5); assert.equal(member.mustChangePassword, true);
});

test('注册全部跳过选填资料可通过，新增字段不变成注册必填项', async () => {
  const application = await register();
  const approved = await approve(application);
  const login = (await request('/auth/login', { username: '', method: 'POST', body: { username: application.studentNo, password } })).body;
  tokens[application.studentNo] = login.accessToken;
  const own = (await request('/profile', { username: application.studentNo })).body;
  assert.equal(approved.approvedUserId, login.user.id); assert.equal(own.heightCm, null); assert.equal(own.phone, null);
});

test('注册查询、重提与审核保留选填资料，旧客户端审核不会丢失申请尺码', async () => {
  const application = await register({ ...measurements, phone: '13800138000', email: 'size@example.org' });
  assert.equal(application.heightCm, 175.5);
  const queried = (await request('/registration/status', { username: '', method: 'POST', body: { studentNo: application.studentNo, password } })).body.application;
  assert.equal(queried.shoeSize, measurements.shoeSize);
  const revised = (await request('/registration/revise', { username: '', method: 'POST', body: { studentNo: application.studentNo, password, expectedRevision: application.revision,
    profile: registrationProfile({ phone: '13900139000', clothingSize: null }) } })).body.application;
  assert.equal(revised.heightCm, 175.5); assert.equal(revised.clothingSize, null); assert.equal(revised.phone, '13900139000');
  const approved = await approve(revised);
  assert.equal(approved.approvedProfile.heightCm, 175.5);
  const row = (await db.query('SELECT height_cm::float8 AS height,clothing_size,phone FROM users WHERE id=$1', [approved.approvedUserId])).rows[0];
  assert.deepEqual(row, { height: 175.5, clothing_size: null, phone: '13900139000' });
});

test('注册中的非法尺码在提交前被拒绝，空字符串可转换为未填写', async () => {
  await request('/registration', { username: '', method: 'POST', body: { ...registrationProfile(), studentNo: String(++studentNo), password, weightKg: 999 }, expected: 400 });
  for (const sizes of [{ clothingSize: 'L / 175/96A' }, { trouserSize: '32' }, { trouserSize: 'L / 32 / 175/80A' }, { shoeSize: '265（mm）' }, { shoeSize: '50.5' }]) {
    await request('/registration', { username: '', method: 'POST', body: { ...registrationProfile(), studentNo: String(++studentNo), password, ...sizes }, expected: 400 });
  }
  const application = await register({ gender: '', heightCm: '', weightKg: '', clothingSize: '', shoeSize: '', headCircumferenceCm: '' });
  assert.equal(application.heightCm, null); assert.equal(application.gender, null); assert.equal(application.shoeSize, null);
});

test('导出选项仅提供白名单字段和本学期组织，不泄露 SQL 或秘密字段', async () => {
  const result = await request('/reports/members/options');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.ok(result.body.fields.some((field) => field.key === 'headCircumferenceCm'));
  assert.equal(result.body.fields.find((field) => field.key === 'trouserSize').label, '裤子尺码');
  for (const field of result.body.fields) assert.deepEqual(Object.keys(field).sort(), ['group', 'key', 'label']);
  assert.doesNotMatch(JSON.stringify(result.body), /password_hash|authentication_hash/);
  assert.ok(result.body.squads.some((scope) => scope.id === scopes.squad));
});

test('只导出所选列及其勾选顺序，学号电话保留文本、空值留空、数值保持数字', async () => {
  await db.query('UPDATE users SET student_no=$2,phone=$3,clothing_size=$4 WHERE id=$1', [ids.reserve001, '000012345678901234567890', '0013800138000', '=1+1']);
  const fields = ['studentNo', 'phone', 'heightCm', 'clothingSize', 'headCircumferenceCm'];
  const { sheet, headers } = await workbook(exportBody({ fields, scopeType: 'SQUADRON', scopeId: scopes.squadron }));
  assert.equal(sheet.columnCount, fields.length); assert.equal(sheet.rowCount, 2);
  assert.deepEqual(sheet.getRow(1).values.slice(1), ['学号', '电话号码', '身高（cm）', '衣服尺码', '头围（cm）']);
  assert.equal(sheet.getCell('A2').value, '000012345678901234567890'); assert.equal(sheet.getCell('A2').numFmt, '@');
  assert.equal(sheet.getCell('B2').value, '0013800138000'); assert.equal(sheet.getCell('C2').value, 175.5);
  assert.equal(sheet.getCell('D2').value, '=1+1'); assert.equal(sheet.getCell('D2').type, ExcelJS.ValueType.String);
  assert.equal(sheet.getCell('E2').value, null);
  assert.match(headers.get('content-disposition'), /^attachment; filename\*=UTF-8''/);
});

test('新增身份与身体尺寸可逐列导出，住宿保留文字、厘米值保留数字', async () => {
  const fields = ['dormitory', 'politicalStatus', 'ethnicity', 'shoulderWidthCm', 'sleeveLengthCm', 'chestCircumferenceCm',
    'waistCircumferenceCm', 'hipCircumferenceCm', 'trouserLengthCm', 'calfCircumferenceCm', 'footLengthCm'];
  const preview = (await request('/reports/members/preview', { method: 'POST', body: exportBody({ fields, scopeType: 'SQUADRON', scopeId: scopes.squadron }) })).body;
  assert.equal(preview.count, 1);
  for (const key of fields) assert.equal(preview.sample[0][key], measurements[key]);
  const { sheet } = await workbook(exportBody({ fields, scopeType: 'SQUADRON', scopeId: scopes.squadron }));
  assert.equal(sheet.columnCount, fields.length);
  for (const [index, key] of fields.entries()) {
    const cell = sheet.getCell(2, index + 1);
    assert.equal(cell.value, measurements[key]);
    assert.equal(cell.numFmt, key.endsWith('Cm') ? '0.#' : '@');
  }
});

test('中队导出只包含当前成员，分队包含队员与现任分队长并排除结束任命', async () => {
  const current = (await request('/reports/members/preview', { method: 'POST', body: exportBody({ scopeType: 'SQUADRON', scopeId: scopes.squadron }) })).body;
  assert.equal(current.count, 1); assert.equal(current.completeness.headCircumferenceCm, undefined); assert.equal(current.completeness.heightCm, 1);
  const { sheet } = await workbook(exportBody({ fields: ['displayName', 'squadNames'], scopeType: 'SQUAD', scopeId: scopes.squad }));
  const expectedNames = (await db.query('SELECT display_name FROM users WHERE id=ANY($1::uuid[])', [[ids.reserve001, ids.captain001]])).rows.map((row) => row.display_name).sort();
  const actual = sheet.getColumn(1).values.slice(2).sort();
  assert.deepEqual(actual, expectedNames);
  for (let row = 2; row <= sheet.rowCount; row++) assert.match(sheet.getCell(row, 2).value, /尺码测试分队/);
});

test('备赛小组只导出组内人员，同人多小组或分队关系不会导致重复行', async () => {
  const extraGroup = (await db.query("INSERT INTO competition_groups(semester_id,name) VALUES ($1,'另一个尺码小组') RETURNING id", [semesterId])).rows[0].id;
  await db.query('INSERT INTO competition_group_members(group_id,user_id) VALUES ($1,$2)', [extraGroup, ids.reserve001]);
  const { sheet } = await workbook(exportBody({ fields: ['displayName', 'groupNames'], scopeType: 'COMPETITION_GROUP', scopeId: scopes.group }));
  assert.equal(sheet.rowCount, 3);
  assert.equal(new Set(sheet.getColumn(1).values.slice(2)).size, 2);
  const reserveName = (await db.query('SELECT display_name FROM users WHERE id=$1', [ids.reserve001])).rows[0].display_name;
  const row = [sheet.getRow(2), sheet.getRow(3)].find((item) => item.getCell(1).value === reserveName);
  assert.match(row.getCell(2).value, /另一个尺码小组/); assert.match(row.getCell(2).value, /尺码测试小组/);
});

test('全员及账号状态筛选符合真实人数，空范围可以生成只有表头的文件', async () => {
  await db.query("UPDATE users SET is_active=FALSE WHERE username='size-created'");
  for (const accountStatus of ['ALL', 'ACTIVE', 'INACTIVE']) {
    const count = Number((await db.query("SELECT COUNT(*) FROM users WHERE $1::text='ALL' OR is_active=($1='ACTIVE')", [accountStatus])).rows[0].count);
    const preview = (await request('/reports/members/preview', { method: 'POST', body: exportBody({ accountStatus }) })).body;
    assert.equal(preview.count, count);
  }
  const { sheet } = await workbook(exportBody({ fields: ['displayName'], scopeType: 'COMPETITION_GROUP', scopeId: scopes.empty }));
  assert.equal(sheet.rowCount, 1); assert.equal(sheet.columnCount, 1);
});

test('拒绝空字段、非法和重复字段、无效范围、其他学期小组及越权参数', async () => {
  for (const extra of [{ fields: [] }, { fields: ['password_hash'] }, { fields: ['displayName', 'displayName'] }, { scopeType: 'INVALID' },
    { scopeType: 'SQUAD' }, { scopeType: 'SQUAD', scopeId: 'invalid' }, { scopeType: 'SQUAD', scopeId: randomUUID() },
    { scopeType: 'COMPETITION_GROUP', scopeId: randomUUID() }, { scopeId: scopes.squad }, { accountStatus: 'INVALID' }, { sql: 'SELECT *' }]) {
    await request('/reports/members/export', { method: 'POST', body: exportBody(extra), expected: 400 });
  }
  const past = (await db.query("SELECT id FROM semesters WHERE is_active=FALSE LIMIT 1")).rows[0]?.id;
  if (past) {
    const group = (await db.query("INSERT INTO competition_groups(semester_id,name) VALUES ($1,'历史尺码小组') RETURNING id", [past])).rows[0].id;
    await request('/reports/members/preview', { method: 'POST', body: exportBody({ scopeType: 'COMPETITION_GROUP', scopeId: group }), expected: 400 });
  }
});

test('导出成功记录操作人、字段、范围和人数，预览不写导出日志', async () => {
  const count = (await db.query("SELECT COUNT(*) FROM audit_logs WHERE action='report.members.export'")).rows[0].count;
  await request('/reports/members/preview', { method: 'POST', body: exportBody({ fields: ['displayName'] }) });
  assert.equal((await db.query("SELECT COUNT(*) FROM audit_logs WHERE action='report.members.export'")).rows[0].count, count);
  await workbook(exportBody({ fields: ['displayName'], scopeType: 'COMPETITION_GROUP', scopeId: scopes.group }));
  const record = (await db.query("SELECT actor_id,details FROM audit_logs WHERE action='report.members.export' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.equal(record.actor_id, ids.command001); assert.deepEqual(record.details.fields, ['displayName']);
  assert.equal(record.details.scopeId, scopes.group); assert.equal(record.details.recordCount, 2);
});

test('旧衣服和鞋码可以原样保留，修改其他资料不重写旧值；新任意格式在管理员入口也被拒绝', async () => {
  const legacy = { clothingSize: 'L / 175/96A', trouserSize: 'L / 32 / 175/80A', shoeSize: '265（mm）' };
  await db.query('UPDATE users SET clothing_size=$2,trouser_size=$3,shoe_size=$4 WHERE id=$1', [ids.reserve001, legacy.clothingSize, legacy.trouserSize, legacy.shoeSize]);
  await request('/profile', { username: 'reserve001', method: 'PATCH', body: { ...legacy, heightCm: 178.5 } });
  await request(`/members/${ids.reserve001}`, { method: 'PATCH', body: { ...legacy, phone: '13800139000' } });
  let own = (await request('/profile', { username: 'reserve001' })).body;
  assert.equal(own.clothingSize, legacy.clothingSize); assert.equal(own.shoeSize, legacy.shoeSize); assert.equal(own.heightCm, 178.5);
  assert.equal(own.trouserSize, legacy.trouserSize);
  for (const body of [{ clothingSize: 'XL' }, { trouserSize: '32' }, { trouserSize: 'XL / 34 / 180/84A' }, { shoeSize: '270（mm）' }]) {
    await request(`/members/${ids.reserve001}`, { method: 'PATCH', body, expected: 400 });
  }
  await request('/members', { method: 'POST', body: { username: 'invalid-size-created', displayName: '非法尺码建号', role: 'member', memberType: 'formal', dutyGroup: 'TRAINING', clothingSize: 'L' }, expected: 400 });
  assert.equal((await db.query("SELECT 1 FROM users WHERE username='invalid-size-created'")).rowCount, 0);
  await request('/profile', { username: 'reserve001', method: 'PATCH', body: { clothingSize: '180', shoeSize: '43.5' } });
  own = (await request('/profile', { username: 'reserve001' })).body;
  assert.equal(own.clothingSize, '180'); assert.equal(own.shoeSize, '43.5'); assert.equal(own.heightCm, 178.5);
  assert.equal(own.trouserSize, legacy.trouserSize);
});

test('旧申请重提和审核建号可以保留原尺码，不能把历史兼容用于新的任意格式', async () => {
  const application = await register(), legacy = { clothingSize: 'L / 175/96A', trouserSize: '32', shoeSize: '265（mm）' };
  await db.query('UPDATE registration_applications SET personal_info=personal_info || $2::jsonb WHERE id=$1', [application.id, JSON.stringify(legacy)]);
  await request('/registration/revise', { username: '', method: 'POST', expected: 400, body: { studentNo: application.studentNo, password, expectedRevision: application.revision,
    profile: registrationProfile({ ...legacy, shoeSize: '270（mm）' }) } });
  const revised = (await request('/registration/revise', { username: '', method: 'POST', body: { studentNo: application.studentNo, password, expectedRevision: application.revision,
    profile: registrationProfile({ ...legacy, phone: '13800139000' }) } })).body.application;
  assert.equal(revised.clothingSize, legacy.clothingSize); assert.equal(revised.shoeSize, legacy.shoeSize);
  assert.equal(revised.trouserSize, legacy.trouserSize);
  const approved = await approve(revised, legacy);
  const stored = (await db.query('SELECT clothing_size,trouser_size,shoe_size FROM users WHERE id=$1', [approved.approvedUserId])).rows[0];
  assert.deepEqual(stored, { clothing_size: legacy.clothingSize, trouser_size: legacy.trouserSize, shoe_size: legacy.shoeSize });
});

test('裤子尺码导出列名、预览与标准值一致，旧文字原样导出，新选择与清空不影响其他资料', async () => {
  const body = exportBody({ fields: ['displayName', 'trouserSize'], scopeType: 'SQUADRON', scopeId: scopes.squadron });
  let result = await workbook(body);
  assert.deepEqual(result.sheet.getRow(1).values.slice(1), ['姓名', '裤子尺码']);
  assert.equal(result.sheet.getCell('B2').value, 'L / 32 / 175/80A');
  await request('/profile', { username: 'reserve001', method: 'PATCH', body: { trouserSize: '180' } });
  const preview = (await request('/reports/members/preview', { method: 'POST', body })).body;
  assert.equal(preview.completeness.trouserSize, 1); assert.equal(preview.sample[0].trouserSize, '180');
  result = await workbook(body); assert.equal(result.sheet.getCell('B2').value, '180'); assert.equal(result.sheet.getCell('B2').type, ExcelJS.ValueType.String);
  const own = (await request('/profile', { username: 'reserve001' })).body;
  assert.equal(own.clothingSize, '180'); assert.equal(own.shoeSize, '43.5');
  await request('/profile', { username: 'reserve001', method: 'PATCH', body: { trouserSize: null } });
  assert.equal((await request('/profile', { username: 'reserve001' })).body.trouserSize, null);
  result = await workbook(body); assert.equal(result.sheet.getCell('B2').value, null);
});

test('政治面貌五类可即时保存、导出与清空，兼容旧名称且数据库拒绝非规范值', async () => {
  const before = (await db.query('SELECT student_no,phone,gender,height_cm,member_type,role FROM users WHERE id=$1', [ids.reserve001])).rows[0];
  for (const politicalStatus of ['群众', '共青团员', '党员', '预备党员', '其他']) {
    await request('/profile', { username: 'reserve001', method: 'PATCH', body: { politicalStatus } });
    assert.equal((await request('/profile', { username: 'reserve001' })).body.politicalStatus, politicalStatus);
    assert.equal((await db.query('SELECT political_status FROM users WHERE id=$1', [ids.reserve001])).rows[0].political_status, politicalStatus);
  }
  await request('/profile', { username: 'reserve001', method: 'PATCH', body: { politicalStatus: ' 中共党员 ' } });
  const { sheet } = await workbook({ fields: ['studentNo', 'politicalStatus'], scopeType: 'ALL', accountStatus: 'ACTIVE' });
  const exported = sheet.getRows(2, sheet.rowCount - 1).find(row => row.getCell(1).value === before.student_no);
  assert.equal(exported.getCell(2).value, '党员');
  await request('/profile', { username: 'reserve001', method: 'PATCH', body: { politicalStatus: '未知类别' }, expected: 400 });
  assert.equal((await request('/profile', { username: 'reserve001' })).body.politicalStatus, '党员');
  for (const politicalStatus of ['中共党员', '民盟盟员', '未知类别']) {
    await assert.rejects(db.query('UPDATE users SET political_status=$2 WHERE id=$1', [ids.reserve001, politicalStatus]), error => error.code === '23514');
  }
  await request('/profile', { username: 'reserve001', method: 'PATCH', body: { politicalStatus: '' } });
  assert.equal((await request('/profile', { username: 'reserve001' })).body.politicalStatus, null);
  assert.deepEqual((await db.query('SELECT student_no,phone,gender,height_cm,member_type,role FROM users WHERE id=$1', [ids.reserve001])).rows[0], before);
});
