// 使用临时数据库和真实 Nest HTTP 服务；绝不在现有业务库上生成测试记录。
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

const apiDirectory = path.resolve(__dirname, '..');
const root = path.resolve(apiDirectory, '../..');
const env = {};
try {
  for (const line of readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const databaseName = `flag_registration_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = {
  host: process.env.REGISTRATION_TEST_DB_HOST ?? '127.0.0.1',
  port: Number(process.env.REGISTRATION_TEST_DB_PORT ?? 5432),
  user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',
  password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev',
};
const owner = new Pool({ ...connection, database: 'postgres' });
let db, server, base, adminToken, memberToken, context, created = false, serverLogs = '';
let sequence = 8800001000;
const password = 'RegVerify@7264';
const nextNo = () => String(++sequence);
const profile = (extra = {}) => ({ college: '第二书院', displayName: '注册验收队员', memberType: 'formal', dutyGroup: 'LOGISTICS', positionCodes: ['LOGISTICS_LEAD'], gradeLabel: '大二', organizationNote: '本地隔离验收', notes: '', ...extra });
const approvedProfile = (extra = {}) => ({ ...profile(), role: 'member', captainSquadIds: [], ...extra });

async function request(endpoint, { token, method = 'GET', body } = {}) {
  const multipart = body instanceof FormData;
  const response = await fetch(`${base}${endpoint}`, {
    method, headers: { ...(body === undefined || multipart ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) }), signal: AbortSignal.timeout(15000),
  });
  if (response.status >= 500) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    throw new Error(`HTTP ${response.status} at ${endpoint}: ${serverLogs.slice(-4500)}`);
  }
  return { status: response.status, body: await response.json(), headers: response.headers };
}
async function submit(extra = {}) {
  const studentNo = nextNo();
  const response = await request('/registration', { method: 'POST', body: { ...profile(extra), studentNo, password } });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return { ...response.body.application, password };
}
async function lookup(application, secret = application.password) {
  return request('/registration/status', { method: 'POST', body: { studentNo: application.studentNo, password: secret } });
}
async function review(application, overrides = {}, token = adminToken) {
  return request(`/registration/admin/${application.id}/review`, { method: 'POST', token,
    body: { decision: 'APPROVED', expectedRevision: application.revision, note: '已在隔离测试中核验', profile: approvedProfile(), ...overrides } });
}
async function previewRoster(rows, memberType) {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('花名册').addRows(rows);
  const body = new FormData();
  body.append('file', new Blob([await workbook.xlsx.writeBuffer()]), 'roster.xlsx');
  if (memberType !== undefined) body.append('memberType', memberType);
  return request('/members/import/preview', { method: 'POST', token: adminToken, body });
}
function noSecrets(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    assert.doesNotMatch(key, /password_hash|authentication_hash|^accessToken$|^password$/i);
    noSecrets(entry);
  }
}

before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  const databaseUrl = `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@${connection.host}:${connection.port}/${databaseName}`;
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['dist/main.js'], { cwd: apiDirectory, windowsHide: true,
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: databaseUrl, JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { serverLogs = (serverLogs + chunk.toString()).slice(-12000); });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(`API exited: ${serverLogs}`);
    try { ready = (await request('/health')).status === 200; } catch {}
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, `API did not become ready: ${serverLogs}`);
  const admin = await request('/auth/login', { method: 'POST', body: { username: 'command001', password: 'DemoOnly-1234' } });
  assert.equal(admin.status, 201); adminToken = admin.body.accessToken;
  const member = await request('/auth/login', { method: 'POST', body: { username: 'reserve001', password: 'DemoOnly-1234' } });
  assert.equal(member.status, 201); memberToken = member.body.accessToken;
  context = (await request('/registration/admin/context', { token: adminToken })).body;
});

beforeEach(async () => { if (db) await db.query('DELETE FROM registration_rate_limits'); });
after(async () => {
  if (server && server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
  if (db) await db.end();
  if (created) {
    assert.match(databaseName, /^flag_registration_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});

test('花名册必须明确选择类型，只有姓名与学号也可按所选类型创建账号', async () => {
  const studentNo = nextNo();
  const rows = [['姓名', '学号'], ['花名册验收队员', studentNo]];
  for (const type of [undefined, '', 'INVALID']) {
    const rejected = await previewRoster(rows, type);
    assert.equal(rejected.status, 400); assert.match(rejected.body.message, /选择.*队员类型/);
  }
  const preview = await previewRoster(rows, 'retained');
  assert.equal(preview.status, 201, JSON.stringify(preview.body));
  assert.equal(preview.body.rows[0].memberType, 'retained');
  const confirmed = await request('/members/import/confirm', { method: 'POST', token: adminToken, body: { rows: preview.body.rows } });
  assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body)); assert.equal(confirmed.body.created, 1);
  const login = await request('/auth/login', { method: 'POST', body: { username: studentNo, password: studentNo.slice(-6) } });
  assert.equal(login.status, 201); assert.equal(login.body.user.memberType, 'retained'); assert.equal(login.body.mustChangePassword, true);
});

test('花名册缺少姓名或学号表头时拒绝预检，行内缺失必需信息时标为无效', async () => {
  for (const rows of [[['姓名'], ['测试队员']], [['学号'], [nextNo()]]]) {
    const rejected = await previewRoster(rows, 'formal');
    assert.equal(rejected.status, 400); assert.match(rejected.body.message, /姓名.*学号/);
  }
  const preview = await previewRoster([['姓名', '学号'], ['缺少学号', ''], ['', nextNo()]], 'formal');
  assert.equal(preview.status, 201); assert.equal(preview.body.summary.invalid, 2);
  assert.ok(preview.body.rows.every((row) => row.status === 'INVALID'));
});

test('Excel 自动识别基础信息与原有组织列，读取富文本和公式缓存，并保存匹配后的选项', async () => {
  const studentNo = nextNo();
  const preview = await previewRoster([
    ['本行只是花名册标题'],
    ['姓名', '学号', '部门', '所属中队', '性别', '手机号码', '电子邮箱', '身高（cm）', '体重（kg）', '服装号型', '裤子尺码', '鞋码（EU）', '头围（cm）', '所属书院'],
    [{ richText: [{ text: '基础信息' }, { text: '导入队员' }] }, studentNo, '训练组', '26', '女', 13800000000,
      { text: 'roster@example.org', hyperlink: 'mailto:roster@example.org' }, { formula: '175+0.5', result: 175.5 }, '65.5 kg', '185 / XXL（2XL）', 'L / 32 / 175/80A', 'EU 42.5', '57.5厘米', '第二书院'],
  ], 'formal');
  assert.equal(preview.status, 201, JSON.stringify(preview.body));
  const row = preview.body.rows[0];
  assert.equal(row.rowNumber, 3); assert.equal(row.displayName, '基础信息导入队员'); assert.equal(row.orgUnit, '训练组'); assert.equal(row.gradeLabel, '2026级');
  const expected = { gender: 'FEMALE', phone: '13800000000', email: 'roster@example.org', heightCm: 175.5, weightKg: 65.5, clothingSize: '185', trouserSize: '175', shoeSize: '42.5', headCircumferenceCm: 57.5, college: '第二书院' };
  for (const [key, value] of Object.entries(expected)) assert.equal(row[key], value, key);
  assert.deepEqual(row.warnings, []); assert.equal(preview.body.matchedColumns.length, 14);
  const confirmed = await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } });
  assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body)); assert.equal(confirmed.body.created, 1);
  const member = (await request('/members', { token: adminToken })).body.find((item) => item.studentNo === studentNo);
  for (const [key, value] of Object.entries(expected)) assert.equal(member[key], value, key);
  assert.equal(member.role, 'member'); assert.equal(member.memberType, 'formal');
  const login = await request('/auth/login', { method: 'POST', body: { username: studentNo, password: studentNo.slice(-6) } });
  assert.equal(login.status, 201); assert.equal(login.body.mustChangePassword, true);
});

test('Excel 选填值格式错误仅逐项留空，其他信息和有效账号照常导入', async () => {
  const studentNo = nextNo();
  const preview = await previewRoster([
    ['姓名', '学号', '性别', '手机号', '邮箱', '身高', '体重', '衣服尺码', '鞋码', '头围'],
    ['部分格式错误队员', studentNo, '未知', '13900000000', 'not-mail', '175.55', '65.5', '175/XL', '265mm', 81],
  ], 'reserve_first');
  assert.equal(preview.status, 201); assert.equal(preview.body.summary.invalid, 0); assert.equal(preview.body.summary.warningRows, 1);
  const row = preview.body.rows[0];
  for (const key of ['gender', 'email', 'heightCm', 'clothingSize', 'shoeSize', 'headCircumferenceCm']) assert.equal(row[key], null, key);
  assert.equal(row.phone, '13900000000'); assert.equal(row.weightKg, 65.5); assert.equal(row.warnings.length, 6);
  const confirmed = await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } });
  assert.equal(confirmed.status, 201); assert.equal(confirmed.body.created, 1);
  const member = (await request('/members', { token: adminToken })).body.find((item) => item.studentNo === studentNo);
  assert.equal(member.phone, '13900000000'); assert.equal(member.weightKg, 65.5);
  for (const key of ['gender', 'email', 'heightCm', 'clothingSize', 'shoeSize', 'headCircumferenceCm']) assert.equal(member[key], null, key);
});

test('带序号的问卷 Excel 批量创建账号并保存全部新增个人资料，导出后可再次匹配', async () => {
  const studentNo = nextNo(), optionalNo = nextNo();
  const headers = ['*1. 姓名', '*2. 性别', '3. 书院', '*4. 宿舍（具体到宿舍门牌号）', '*5. 政治面貌', '*6. 学号',
    '*7. 手机号', '8. 民族', '9. 身高（cm）', '10. 体重（kg）', '11. 头围（cm）', '12. 肩宽（cm）',
    '13. 袖长（cm）\n（不分左右）', '14. 胸围（cm）', '15. 腰围（cm）', '16. 臀围（cm）', '17. 裤长（cm）',
    '18. 小腿围（cm）', '19. 脚长（cm）', '20. 鞋码', '21. 衣服尺码（两种规格）', '裤子尺码', 'Email', '部门', '所属中队'];
  const preview = await previewRoster([
    ['本行是问卷导出标题'], headers,
    ['全资料导入队员', '男', '第二书院', { richText: [{ text: '测试楼 ' }, { text: '101' }] }, '共青团员', studentNo,
      '13800000000', '汉族', '175.5 cm', '65.5kg', 57.5, '43.5厘米', '60cm', 95, '78.5', 96, '104厘米', 35.5,
      '２６．５ cm', '42.5', 'L / 175/96A', '175/80A', 'measurements@example.org', '后勤组', '26'],
    ['仅填必需信息队员', '', '', '', '', optionalNo],
  ], 'formal');
  assert.equal(preview.status, 201, JSON.stringify(preview.body));
  assert.deepEqual(preview.body.summary, { total: 2, create: 2, update: 0, invalid: 0, warningRows: 0 });
  assert.equal(preview.body.matchedColumns.length, headers.length);
  const expected = { dormitory: '测试楼 101', politicalStatus: '共青团员', ethnicity: '汉族', shoulderWidthCm: 43.5,
    sleeveLengthCm: 60, chestCircumferenceCm: 95, waistCircumferenceCm: 78.5, hipCircumferenceCm: 96,
    trouserLengthCm: 104, calfCircumferenceCm: 35.5, footLengthCm: 26.5, gender: 'MALE', phone: '13800000000',
    email: 'measurements@example.org', college: '第二书院', heightCm: 175.5, weightKg: 65.5,
    headCircumferenceCm: 57.5, clothingSize: '175', trouserSize: '175', shoeSize: '42.5' };
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(preview.body.rows[0][key], value, key); assert.equal(preview.body.rows[1][key], null, key);
  }
  const confirmed = await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } });
  assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body)); assert.equal(confirmed.body.created, 2);
  const members = (await request('/members', { token: adminToken })).body;
  const member = members.find((item) => item.studentNo === studentNo), optional = members.find((item) => item.studentNo === optionalNo);
  for (const [key, value] of Object.entries(expected)) { assert.equal(member[key], value, key); assert.equal(optional[key], null, key); }
  assert.equal(member.memberType, 'formal'); assert.equal(member.orgUnit, '后勤组'); assert.equal(member.gradeLabel, '2026级');
  const login = await request('/auth/login', { method: 'POST', body: { username: studentNo, password: studentNo.slice(-6) } });
  assert.equal(login.status, 201); assert.equal(login.body.mustChangePassword, true);

  const exportKeys = ['dormitory', 'politicalStatus', 'ethnicity', 'shoulderWidthCm', 'sleeveLengthCm', 'chestCircumferenceCm',
    'waistCircumferenceCm', 'hipCircumferenceCm', 'trouserLengthCm', 'calfCircumferenceCm', 'footLengthCm'];
  const exportedResponse = await fetch(`${base}/reports/members/export`, { method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: ['displayName', 'studentNo', ...exportKeys], scopeType: 'ALL', accountStatus: 'ACTIVE' }),
    signal: AbortSignal.timeout(15000) });
  assert.equal(exportedResponse.status, 201);
  const exported = new ExcelJS.Workbook(); await exported.xlsx.load(Buffer.from(await exportedResponse.arrayBuffer()));
  const sheet = exported.getWorksheet('人员信息'), roundTripRows = [sheet.getRow(1).values.slice(1)];
  sheet.eachRow((row, index) => {
    if (index > 1 && row.getCell(2).value === studentNo) roundTripRows.push(Array.from({ length: exportKeys.length + 2 }, (_, column) => row.getCell(column + 1).value));
  });
  assert.equal(roundTripRows.length, 2);
  const roundTrip = await previewRoster(roundTripRows, 'formal');
  assert.equal(roundTrip.status, 201); assert.equal(roundTrip.body.rows[0].status, 'UPDATE');
  for (const key of exportKeys) assert.equal(roundTrip.body.rows[0][key], expected[key], key);
  assert.deepEqual(roundTrip.body.rows[0].warnings, []);
});

test('重复导入新增资料只更新有效项，空白、缺列、错误单位与重复表头保留原值及密码', async () => {
  const studentNo = nextNo();
  const expected = { dormitory: '测试楼 101', politicalStatus: '群众', ethnicity: '汉族', shoulderWidthCm: 43.5, sleeveLengthCm: 60,
    chestCircumferenceCm: 95, waistCircumferenceCm: 78, hipCircumferenceCm: 96, trouserLengthCm: 104, calfCircumferenceCm: 35, footLengthCm: 26.5 };
  let preview = await previewRoster([['姓名', '学号', ...Object.keys(expected)], ['新增资料更新验收', studentNo, ...Object.values(expected)]], 'formal');
  assert.equal(preview.status, 201); assert.deepEqual(preview.body.rows[0].warnings, []);
  assert.equal((await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } })).status, 201);
  const passwordHash = (await db.query('SELECT password_hash FROM users WHERE student_no=$1', [studentNo])).rows[0].password_hash;
  preview = await previewRoster([
    ['姓名', '学号', '宿舍（具体到门牌号）', '政治面貌', '民族', '肩宽（厘米）', '袖长（厘米）', '胸围（cm）', '胸围（厘米）', '腰围', '裤长', '小腿围（厘米）', '脚长（厘米）'],
    ['新增资料更新验收', studentNo, '测试楼 202', '共青团员', '', '43.55cm', '0.6m', 92, 93, 260, '', '36.5cm', '265mm'],
  ], 'formal');
  assert.equal(preview.status, 201); assert.equal(preview.body.rows[0].status, 'UPDATE');
  assert.equal(preview.body.rows[0].warnings.length, 4); assert.match(preview.body.columnWarnings[0], /胸围.*多列/);
  const confirmed = await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } });
  assert.equal(confirmed.status, 201); assert.equal(confirmed.body.updated, 1); assert.equal(confirmed.body.created, 0);
  const member = (await request('/members', { token: adminToken })).body.find((item) => item.studentNo === studentNo);
  for (const [key, value] of Object.entries({ ...expected, dormitory: '测试楼 202', politicalStatus: '共青团员', calfCircumferenceCm: 36.5 })) assert.equal(member[key], value, key);
  assert.equal((await db.query('SELECT password_hash FROM users WHERE student_no=$1', [studentNo])).rows[0].password_hash, passwordHash);
});

test('重复选填表头和不支持的单位整栏留空，保留其他可识别列', async () => {
  const studentNo = nextNo();
  const preview = await previewRoster([
    ['姓名', '学号', '电话', '手机号', '身高（米）', '体重（斤）', '鞋码（mm）', '衣服尺码', '邮箱'],
    ['栏目格式验收队员', studentNo, '13800000000', '13900000000', 1.75, 120, 265, 'XL', 'valid@example.org'],
  ], 'retained');
  assert.equal(preview.status, 201); assert.match(preview.body.columnWarnings[0], /手机号.*多列/);
  const row = preview.body.rows[0];
  for (const key of ['phone', 'heightCm', 'weightKg', 'shoeSize']) assert.equal(row[key], null);
  assert.equal(row.clothingSize, '180'); assert.equal(row.email, 'valid@example.org');
  const confirmed = await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } });
  assert.equal(confirmed.status, 201);
  assert.equal((await db.query('SELECT phone FROM users WHERE student_no=$1', [studentNo])).rows[0].phone, null);
});

test('重复导入已有账号时空白或错误基础信息不覆盖旧值，有效新值更新且密码不重置', async () => {
  const studentNo = nextNo();
  let preview = await previewRoster([['姓名', '学号'], ['旧资料保留验收', studentNo]], 'formal');
  assert.equal((await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } })).status, 201);
  await db.query("UPDATE users SET gender='MALE',phone='13800000000',email='old@example.org',height_cm=181.5,weight_kg=72,clothing_size='L / 175/96A',trouser_size='L / 32 / 175/80A',shoe_size='265（mm）',head_circumference_cm=58,college='第二书院' WHERE student_no=$1", [studentNo]);
  const before = (await db.query('SELECT phone,email,gender,height_cm,weight_kg,clothing_size,trouser_size,shoe_size,head_circumference_cm,college,password_hash FROM users WHERE student_no=$1', [studentNo])).rows[0];
  preview = await previewRoster([
    ['姓名', '学号', '性别', '手机号', '邮箱', '身高', '体重', '衣服尺码', '裤子尺码', '鞋码', '头围', '书院'],
    ['旧资料保留验收', studentNo, '', 'bad', 'wrong', '', 'bad', '175/XL', '32', 'wrong', '', '未知书院'],
  ], 'formal');
  assert.equal(preview.body.rows[0].status, 'UPDATE');
  const update = await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } });
  assert.equal(update.status, 201); assert.equal(update.body.updated, 1); assert.equal(update.body.created, 0);
  assert.deepEqual((await db.query('SELECT phone,email,gender,height_cm,weight_kg,clothing_size,trouser_size,shoe_size,head_circumference_cm,college,password_hash FROM users WHERE student_no=$1', [studentNo])).rows[0], before);
  preview = await previewRoster([['姓名', '学号', '衣服尺码', '裤码', '鞋码', '身高'], ['旧资料保留验收', studentNo, '4XL', 'XXL / 34 / 185/88A', 'EU 43.5', 183]], 'formal');
  assert.equal((await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } })).status, 201);
  const after = (await db.query('SELECT clothing_size,trouser_size,shoe_size,height_cm,password_hash FROM users WHERE student_no=$1', [studentNo])).rows[0];
  assert.equal(after.clothing_size, '195'); assert.equal(after.trouser_size, '185'); assert.equal(after.shoe_size, '43.5'); assert.equal(Number(after.height_cm), 183); assert.equal(after.password_hash, before.password_hash);
});

test('确认导入重新校验基础信息，篡改预检载荷不能写入错误格式或创建管理员', async () => {
  const studentNo = nextNo();
  const preview = await previewRoster([['姓名', '学号'], ['确认校验队员', studentNo]], 'formal');
  const invalidExtra = { dormitory: 'x'.repeat(121), politicalStatus: '未知类别', ethnicity: 'x'.repeat(31), shoulderWidthCm: false,
    sleeveLengthCm: '0.6m', chestCircumferenceCm: 0, waistCircumferenceCm: 260, hipCircumferenceCm: 96.55,
    trouserLengthCm: {}, calfCircumferenceCm: 'bad', footLengthCm: '265mm' };
  const row = { ...preview.body.rows[0], role: 'admin', heightCm: {}, weightKg: false, clothingSize: 'not-size', trouserSize: '32', shoeSize: '265', email: 'not-mail', ...invalidExtra };
  const confirmed = await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: [row] } });
  assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body));
  const member = (await request('/members', { token: adminToken })).body.find((item) => item.studentNo === studentNo);
  assert.equal(member.role, 'member');
  for (const key of ['heightCm', 'weightKg', 'clothingSize', 'trouserSize', 'shoeSize', 'email', ...Object.keys(invalidExtra)]) assert.equal(member[key], null, key);
  const malformed = await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: [{ ...row, studentNo: {} }] } });
  assert.equal(malformed.status, 400);
});

test('旧裤码表头与组合尺码匹配预设，未知值逐项留空，导出的新列可再次导入', async () => {
  const inputs = ['L', 'L / 32 / 175/80A', '32 / 180/84A', '32', '175 / XL', '167'];
  const expected = ['175', '175', '180', null, null, null];
  const studentNos = inputs.map(() => nextNo());
  const preview = await previewRoster([
    ['姓名', '学号', '衣服尺码', '裤码'],
    ...inputs.map((value, index) => [`裤子导入验收${index}`, studentNos[index], 'XL', value]),
  ], 'formal');
  assert.equal(preview.status, 201); assert.equal(preview.body.summary.invalid, 0);
  assert.equal(preview.body.matchedColumns.find((column) => column.header === '裤码').label, '裤子尺码');
  preview.body.rows.forEach((row, index) => {
    assert.equal(row.trouserSize, expected[index]); assert.equal(row.clothingSize, '180');
    assert.equal(row.warnings.length, expected[index] === null ? 1 : 0);
    if (expected[index] === null) assert.match(row.warnings[0], /裤子尺码.*留空/);
  });
  const confirmed = await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } });
  assert.equal(confirmed.status, 201); assert.equal(confirmed.body.created, inputs.length);
  const exportResponse = await fetch(`${base}/reports/members/export`, {
    method: 'POST', headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: ['displayName', 'studentNo', 'clothingSize', 'trouserSize'], scopeType: 'ALL', accountStatus: 'ACTIVE' }),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(exportResponse.status, 201);
  const exported = new ExcelJS.Workbook(); await exported.xlsx.load(Buffer.from(await exportResponse.arrayBuffer()));
  const sheet = exported.getWorksheet('人员信息');
  assert.deepEqual(sheet.getRow(1).values.slice(1), ['姓名', '学号', '衣服尺码', '裤子尺码']);
  const roundTripRows = [sheet.getRow(1).values.slice(1)];
  sheet.eachRow((row, index) => {
    const number = row.getCell(2).value;
    if (index === 1 || !studentNos.includes(number)) return;
    const inputIndex = studentNos.indexOf(number);
    assert.equal(row.getCell(4).value, expected[inputIndex]);
    roundTripRows.push(Array.from({ length: 4 }, (_, column) => row.getCell(column + 1).value));
  });
  assert.equal(roundTripRows.length, inputs.length + 1);
  const roundTrip = await previewRoster(roundTripRows, 'formal');
  assert.equal(roundTrip.status, 201); assert.equal(roundTrip.body.summary.update, inputs.length);
  roundTrip.body.rows.forEach((row) => {
    assert.equal(row.trouserSize, expected[studentNos.indexOf(row.studentNo)]); assert.deepEqual(row.warnings, []);
  });
});

test('新旧裤子尺码表头重复时整栏留空，已有裤子尺码不被清空且其他列正常更新', async () => {
  const studentNo = nextNo();
  let preview = await previewRoster([['姓名', '学号', '裤子尺码'], ['重复裤子列验收', studentNo, '180']], 'formal');
  assert.equal((await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } })).status, 201);
  preview = await previewRoster([
    ['姓名', '学号', '裤码', '裤子尺码', '衣服尺码'], ['重复裤子列验收', studentNo, 'L', 'XL', 'XXL'],
  ], 'formal');
  assert.equal(preview.status, 201); assert.equal(preview.body.rows[0].trouserSize, null);
  assert.equal(preview.body.rows[0].clothingSize, '185'); assert.match(preview.body.columnWarnings[0], /裤子尺码.*多列/);
  assert.equal((await request('/members/import/confirm', { token: adminToken, method: 'POST', body: { rows: preview.body.rows } })).status, 201);
  const saved = (await db.query('SELECT trouser_size,clothing_size FROM users WHERE student_no=$1', [studentNo])).rows[0];
  assert.deepEqual(saved, { trouser_size: '180', clothing_size: '185' });
});

test('公开入口不暴露名单，申请不创建正式用户或业务令牌', async () => {
  const options = await request('/registration/options');
  assert.equal(options.status, 200); assert.equal(options.body.accepting, true);
  assert.deepEqual(options.body.allowedCategories, ['PRESIDIUM', 'FORMAL', 'RESERVE']);
  assert.equal(options.body.squadrons, undefined); assert.equal(options.body.members, undefined);
  const application = await submit();
  const status = await lookup(application);
  assert.equal(status.status, 201); noSecrets(status.body);
  assert.equal(status.headers.get('cache-control'), 'no-store');
  assert.equal((await db.query('SELECT COUNT(*) FROM users WHERE username=$1', [application.studentNo])).rows[0].count, '0');
  assert.equal((await request('/auth/login', { method: 'POST', body: { username: application.studentNo, password } })).status, 401);
  assert.equal((await request('/registration/admin')).status, 401);
  assert.equal((await request('/registration/admin', { token: memberToken })).status, 403);
  assert.equal((await request(`/registration/${application.id}`)).status, 404);
});

test('拒绝客户端自设角色、非法职务组合、空白姓名和弱密码', async () => {
  for (const extra of [{ role: 'admin' }, { capabilities: ['member.manage'] }, { isActive: true },
    { dutyGroup: 'TRAINING' }, { displayName: '   ' }, { password: 'DemoOnly-1234' }, { password: `Aa1${'中'.repeat(30)}` }, { memberType: 'retired' }]) {
    const result = await request('/registration', { method: 'POST', body: { ...profile(), studentNo: nextNo(), password, ...extra } });
    assert.equal(result.status, 400, JSON.stringify(result.body));
  }
});

test('重复申请不覆盖原密码，已有手建账号也不会被接管', async () => {
  const application = await submit();
  const duplicate = await request('/registration', { method: 'POST', body: { ...profile(), studentNo: application.studentNo, password: 'AnotherSafe@234' } });
  assert.equal(duplicate.status, 409); assert.equal((await lookup(application)).status, 201);
  const existingNo = nextNo();
  await db.query(`INSERT INTO users(username,student_no,password_hash,display_name,role,member_type)
    SELECT $1,$1,password_hash,'既有队员','member','formal' FROM users WHERE username='command001'`, [existingNo]);
  const beforeHash = (await db.query('SELECT password_hash FROM users WHERE username=$1', [existingNo])).rows[0].password_hash;
  assert.equal((await request('/registration', { method: 'POST', body: { ...profile(), studentNo: existingNo, password } })).status, 409);
  assert.equal((await db.query('SELECT password_hash FROM users WHERE username=$1', [existingNo])).rows[0].password_hash, beforeHash);
});

test('密码查询隔离他人申请，失败锁定可由管理员恢复', async () => {
  const application = await submit();
  for (let attempt = 0; attempt < 5; attempt++) assert.equal((await lookup(application, 'WrongPassword123')).status, 401);
  assert.equal((await lookup(application)).status, 401);
  const reset = await request(`/registration/admin/${application.id}/reset-password`, { token: adminToken, method: 'POST', body: { expectedRevision: application.revision } });
  assert.equal(reset.status, 201); assert.ok(reset.body.temporaryPassword.length >= 16);
  assert.equal((await lookup(application)).status, 401);
  const recovered = await lookup(application, reset.body.temporaryPassword);
  assert.equal(recovered.status, 201); assert.equal(recovered.body.application.mustChangePassword, true);
  assert.equal((await review(application)).status, 409);
});

test('管理员可纠正职位，审批后按确认的后勤组职务赋权且仍无账号管理权', async () => {
  const application = await submit({ dutyGroup: 'TRAINING', positionCodes: ['SABER_BEARER'] });
  const response = await review(application);
  assert.equal(response.status, 201, JSON.stringify(response.body)); noSecrets(response.body);
  assert.equal(response.body.application.approvedProfile.dutyGroup, 'LOGISTICS');
  const login = await request('/auth/login', { method: 'POST', body: { username: application.studentNo, password } });
  assert.equal(login.status, 201); assert.equal(login.body.user.role, 'member');
  assert.ok(login.body.user.capabilities.includes('asset.uniform.dispatch'));
  assert.ok(login.body.user.capabilities.includes('asset.uniform.review'));
  assert.ok(!login.body.user.capabilities.includes('member.manage'));
  assert.equal((await request('/registration/admin', { token: login.body.accessToken })).status, 403);
  assert.equal((await db.query('SELECT password_hash FROM registration_applications WHERE id=$1', [application.id])).rows[0].password_hash, null);
  const changed = await request('/auth/password', { method: 'PATCH', token: login.body.accessToken, body: { currentPassword: password, newPassword: 'ChangedReg@3971' } });
  assert.equal(changed.status, 200);
  assert.equal((await lookup(application)).status, 401);
  assert.equal((await lookup(application, 'ChangedReg@3971')).status, 201);
});

test('资料重提会使旧审核版本失效，退回原因可以查询并重新提交', async () => {
  const application = await submit();
  assert.equal((await review(application, { decision: 'REJECTED', note: '' })).status, 400);
  const rejection = await review(application, { decision: 'REJECTED', note: '请确认所属组别' });
  assert.equal(rejection.status, 201);
  const checked = (await lookup(application)).body.application;
  assert.equal(checked.reviewNote, '请确认所属组别');
  const resubmitted = await request('/registration/revise', { method: 'POST', body: { studentNo: application.studentNo, password,
    expectedRevision: checked.revision, profile: profile({ displayName: '修正后的姓名' }) } });
  assert.equal(resubmitted.status, 201); assert.equal(resubmitted.body.application.status, 'PENDING');
  assert.equal((await review(application)).status, 409);
  const latest = { ...application, revision: resubmitted.body.application.revision };
  assert.equal((await review(latest)).status, 201);
});

test('同一版本并发审核只创建一次账号及任职关系', async () => {
  const application = await submit();
  const responses = await Promise.all([review(application), review(application)]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
  const users = await db.query('SELECT id FROM users WHERE student_no=$1', [application.studentNo]);
  assert.equal(users.rowCount, 1);
  assert.equal((await db.query('SELECT COUNT(*) FROM member_position_assignments WHERE user_id=$1', [users.rows[0].id])).rows[0].count, '1');
  assert.equal((await db.query("SELECT COUNT(*) FROM audit_logs WHERE entity_id=$1 AND action='registration.approve'", [application.id])).rows[0].count, '1');
});

test('分队任命验证真实归属；失败时不留下半个账号', async () => {
  const application = await submit({ dutyGroup: 'TRAINING', positionCodes: ['SQUAD_CAPTAIN'] });
  const captainProfile = approvedProfile({ dutyGroup: 'TRAINING', positionCodes: ['SQUAD_CAPTAIN'] });
  assert.equal((await review(application, { profile: { ...captainProfile, captainSquadIds: [randomUUID()] } })).status, 400);
  assert.equal((await db.query('SELECT COUNT(*) FROM users WHERE username=$1', [application.studentNo])).rows[0].count, '0');
  assert.equal((await review(application, { profile: { ...captainProfile, captainSquadIds: [context.squads[0].id] } })).status, 201);
  const login = await request('/auth/login', { method: 'POST', body: { username: application.studentNo, password } });
  assert.ok(login.body.user.capabilities.includes('organization.squad.manage'));
  assert.ok(login.body.user.capabilities.includes('leave.review.squad'));
});

test('预备役可以在审核时加入匹配中队和分队', async () => {
  const application = await submit({ memberType: 'reserve_first', dutyGroup: null, positionCodes: [] });
  const reserveProfile = approvedProfile({ memberType: 'reserve_first', dutyGroup: null, positionCodes: [], squadId: context.squads[0].id });
  assert.equal((await review(application, { profile: reserveProfile })).status, 400);
  assert.equal((await review(application, { profile: { ...reserveProfile, squadronId: context.squads[0].squadronId } })).status, 201);
  const result = await db.query('SELECT COUNT(*) FROM training_squad_memberships m JOIN users u ON u.id=m.user_id WHERE u.student_no=$1', [application.studentNo]);
  assert.equal(result.rows[0].count, '1');
});

test('高职位必须由全权管理员显式确认管理员级账号', async () => {
  const application = await submit({ memberType: 'retained', dutyGroup: 'PRESIDIUM', positionCodes: ['CAPTAIN'] });
  assert.equal((await review(application, { profile: approvedProfile({ memberType: 'retained', dutyGroup: 'PRESIDIUM', positionCodes: ['CAPTAIN'] }) })).status, 400);
  const approval = { profile: approvedProfile({ role: 'admin', memberType: 'retained', dutyGroup: 'PRESIDIUM', positionCodes: ['CAPTAIN'] }) };
  const { body: { user: admin } } = await request('/auth/me', { token: adminToken });
  assert.ok(!admin.capabilities.includes('score.workspace.read'));
  assert.ok(!admin.capabilities.includes('score.workspace.read.squad'));
  const developer = await request('/auth/login', { method: 'POST', body: { username: 'developer001', password: 'DemoOnly-1234' } });
  assert.equal(developer.status, 201);
  assert.equal(developer.body.user.systemAccessLevel, 'DEVELOPER');
  assert.equal(developer.body.user.role, 'member');
  assert.equal((await review(application, approval, developer.body.accessToken)).status, 403);
  const { rows: [override] } = await db.query(
    `INSERT INTO user_capability_overrides (user_id, capability_code, effect, scope_type)
     VALUES ($1, 'report.export', 'DENY', 'GLOBAL') RETURNING id`, [admin.id],
  );
  try {
    const denied = await review(application, approval);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.message, '只有拥有完整管理权限的管理员可以批准管理员级账号');
    const { body: { application: pending } } = await lookup(application);
    assert.equal(pending.status, 'PENDING');
    assert.equal(pending.revision, application.revision);
    assert.equal((await db.query('SELECT id FROM users WHERE username = $1', [application.studentNo])).rowCount, 0);
  } finally {
    await db.query('DELETE FROM user_capability_overrides WHERE id = $1', [override.id]);
  }
  assert.equal((await review(application, approval)).status, 201);
  const login = await request('/auth/login', { method: 'POST', body: { username: application.studentNo, password } });
  assert.equal(login.body.user.role, 'admin');
});

test('已被导入另建账号的待审核申请不能覆盖认证数据', async () => {
  const application = await submit();
  await db.query(`INSERT INTO users(username,student_no,password_hash,display_name,role,member_type)
    SELECT $1,$1,password_hash,'同期导入队员','member','formal' FROM users WHERE username='command001'`, [application.studentNo]);
  assert.equal((await review(application)).status, 409);
  assert.equal((await db.query('SELECT status FROM registration_applications WHERE id=$1', [application.id])).rows[0].status, 'PENDING');
});

test('暂停注册阻止新申请与重提，但允许查询、处理既有申请', async () => {
  const application = await submit();
  await request('/registration/admin/settings', { method: 'PATCH', token: adminToken, body: { isOpen: false } });
  try {
    assert.equal((await request('/registration/options')).body.accepting, false);
    assert.equal((await request('/registration', { method: 'POST', body: { ...profile(), studentNo: nextNo(), password } })).status, 403);
    assert.equal((await lookup(application)).status, 201);
    assert.equal((await request('/registration/revise', { method: 'POST', body: { studentNo: application.studentNo, password, expectedRevision: application.revision, profile: profile() } })).status, 403);
    assert.equal((await review(application)).status, 201);
  } finally { await request('/registration/admin/settings', { method: 'PATCH', token: adminToken, body: { isOpen: true } }); }
});

const allCategories = ['PRESIDIUM', 'FORMAL', 'RESERVE'];
async function settings(body) {
  const result = await request('/registration/admin/settings', { method: 'PATCH', token: adminToken, body });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}

for (const allowed of allCategories) {
  test(`仅开放 ${allowed} 时只接受对应分类，留队和两种预备役也受限制`, async () => {
    try {
      await settings({ allowedCategories: [allowed] });
      const options = (await request('/registration/options')).body;
      assert.equal(options.isOpen, true); assert.equal(options.accepting, true);
      assert.deepEqual(options.allowedCategories, [allowed]);
      assert.deepEqual((await request('/registration/admin/context', { token: adminToken })).body.allowedCategories, [allowed]);
      const cases = [
        ['FORMAL', profile()],
        ['FORMAL', profile({ memberType: 'retained', positionCodes: [] })],
        ['RESERVE', profile({ memberType: 'reserve_first', dutyGroup: 'TRAINING', positionCodes: [] })],
        ['RESERVE', profile({ memberType: 'reserve_second', dutyGroup: null, positionCodes: [] })],
        ['PRESIDIUM', profile({ memberType: 'retained', dutyGroup: 'PRESIDIUM', positionCodes: ['CAPTAIN'] })],
        ['PRESIDIUM', profile({ dutyGroup: 'PRESIDIUM', positionCodes: ['COACH', 'SECRETARY_GENERAL', 'POLITICAL_COMMISSAR'] })],
        ['PRESIDIUM', profile({ memberType: 'reserve_first', dutyGroup: 'PRESIDIUM', positionCodes: ['COACH'] })],
        ['PRESIDIUM', profile({ dutyGroup: 'PRESIDIUM', positionCodes: [] })],
      ];
      for (const [category, input] of cases) {
        const studentNo = nextNo();
        const result = await request('/registration', { method: 'POST', body: { ...input, studentNo, password } });
        assert.equal(result.status, category === allowed ? 201 : 403, JSON.stringify({ category, result: result.body }));
        assert.equal((await db.query('SELECT COUNT(*)::int n FROM registration_applications WHERE student_no=$1', [studentNo])).rows[0].n, category === allowed ? 1 : 0);
      }
    } finally { await settings({ isOpen: true, allowedCategories: allCategories }); }
  });
}

test('关闭分类阻止原类别重提但保留查询和审核，申请人可改为已开放类别', async () => {
  const application = await submit();
  try {
    await settings({ allowedCategories: ['RESERVE'] });
    assert.equal((await lookup(application)).status, 201);
    for (const nextProfile of [profile(), profile({ dutyGroup: 'PRESIDIUM', positionCodes: ['CAPTAIN'] })]) {
      const result = await request('/registration/revise', { method: 'POST', body: { studentNo: application.studentNo, password,
        expectedRevision: application.revision, profile: nextProfile } });
      assert.equal(result.status, 403);
    }
    const unchanged = (await lookup(application)).body.application;
    assert.equal(unchanged.revision, application.revision); assert.deepEqual(unchanged.positionCodes, application.positionCodes);
    const updated = await request('/registration/revise', { method: 'POST', body: { studentNo: application.studentNo, password,
      expectedRevision: application.revision, profile: profile({ memberType: 'reserve_second', dutyGroup: 'TRAINING', positionCodes: [] }) } });
    assert.equal(updated.status, 201);
    await settings({ allowedCategories: [] });
    assert.equal((await lookup(application)).status, 201);
    assert.equal((await review(updated.body.application)).status, 201, 'Existing applications remain reviewable even when their category is closed');
  } finally { await settings({ isOpen: true, allowedCategories: allCategories }); }
});

test('分类可全部关闭；暂停和重开保留分类，独立字段的并发更新不会互相覆盖', async () => {
  try {
    await settings({ allowedCategories: [] });
    const options = (await request('/registration/options')).body;
    assert.equal(options.isOpen, true); assert.equal(options.accepting, false); assert.match(options.message, /未开放任何/);
    assert.equal((await request('/registration', { method: 'POST', body: { ...profile(), studentNo: nextNo(), password } })).status, 403);
    await Promise.all([settings({ isOpen: false }), settings({ allowedCategories: ['RESERVE'] })]);
    const paused = (await request('/registration/options')).body;
    assert.equal(paused.isOpen, false); assert.equal(paused.accepting, false); assert.deepEqual(paused.allowedCategories, ['RESERVE']);
    assert.equal((await request('/registration', { method: 'POST', body: { ...profile({ memberType: 'reserve_first', positionCodes: [] }), studentNo: nextNo(), password } })).status, 403);
    await settings({ isOpen: true });
    assert.deepEqual((await request('/registration/options')).body.allowedCategories, ['RESERVE']);
    assert.equal((await request('/registration', { method: 'POST', body: { ...profile(), studentNo: nextNo(), password } })).status, 403);
    await submit({ memberType: 'reserve_first', positionCodes: [] });
    const audit = (await db.query("SELECT details FROM audit_logs WHERE action='registration.settings' ORDER BY created_at DESC LIMIT 1")).rows[0].details;
    assert.deepEqual(audit.allowedCategories, ['RESERVE']); assert.equal(audit.isOpen, true);
  } finally { await settings({ isOpen: true, allowedCategories: allCategories }); }
});

test('非法分类、空设置和无管理权限的请求不修改注册配置', async () => {
  for (const body of [{}, { isOpen: null }, { allowedCategories: null }, { allowedCategories: 'FORMAL' },
    { allowedCategories: ['OTHER'] }, { allowedCategories: ['FORMAL', 'FORMAL'] }, { allowedCategories: [null] }]) {
    assert.equal((await request('/registration/admin/settings', { method: 'PATCH', token: adminToken, body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await request('/registration/admin/settings', { method: 'PATCH', token: memberToken, body: { allowedCategories: [] } })).status, 403);
  assert.equal((await request('/registration/admin/settings', { method: 'PATCH', body: { allowedCategories: [] } })).status, 401);
  assert.deepEqual((await request('/registration/options')).body.allowedCategories, allCategories);
});

test('学期切换后旧申请不能直接批准，重提后才可进入新学期', async () => {
  const application = await submit();
  const oldSemester = context.semester.id;
  let newSemester;
  try {
    await db.query('UPDATE semesters SET is_active=FALSE WHERE id=$1', [oldSemester]);
    newSemester = (await db.query("INSERT INTO semesters(name,starts_on,ends_on,is_active,status) VALUES ('注册验收新学期','2027-02-01','2027-07-01',TRUE,'ACTIVE') RETURNING id")).rows[0].id;
    assert.equal((await review(application)).status, 409);
    const revised = await request('/registration/revise', { method: 'POST', body: { studentNo: application.studentNo, password, expectedRevision: application.revision, profile: profile() } });
    assert.equal(revised.status, 201); assert.equal(revised.body.application.semesterId, newSemester);
    assert.equal((await review({ ...application, revision: revised.body.application.revision })).status, 201);
  } finally {
    if (newSemester) await db.query('UPDATE semesters SET is_active=FALSE WHERE id=$1', [newSemester]);
    await db.query('UPDATE semesters SET is_active=TRUE WHERE id=$1', [oldSemester]);
  }
});

test('申请临时密码在正式账号上强制首次改密，申请旧凭据失效', async () => {
  const application = await submit();
  const reset = await request(`/registration/admin/${application.id}/reset-password`, { token: adminToken, method: 'POST', body: { expectedRevision: application.revision } });
  const checked = await lookup(application, reset.body.temporaryPassword);
  assert.equal((await review({ ...application, revision: checked.body.application.revision })).status, 201);
  const login = await request('/auth/login', { method: 'POST', body: { username: application.studentNo, password: reset.body.temporaryPassword } });
  assert.equal(login.body.mustChangePassword, true);
  assert.equal((await request('/inbox', { token: login.body.accessToken })).status, 403);
  const changed = await request('/auth/password', { token: login.body.accessToken, method: 'PATCH', body: { currentPassword: reset.body.temporaryPassword, newPassword: 'OwnerSelected@2874' } });
  assert.equal(changed.status, 200);
  assert.equal((await lookup(application, reset.body.temporaryPassword)).status, 401);
  const progress = await lookup(application, 'OwnerSelected@2874');
  assert.equal(progress.status, 201);
  assert.equal(progress.body.application.mustChangePassword, false);
  assert.equal((await request('/inbox', { token: changed.body.accessToken })).status, 200);
});

test('消息待办仅向管理员显示，重提生成新提醒，响应不含密码摘要', async () => {
  const application = await submit();
  const adminInbox = await request('/inbox?type=REGISTRATION', { token: adminToken });
  assert.equal(adminInbox.status, 200); const item = adminInbox.body.items.find((entry) => entry.entityId === application.id); assert.ok(item);
  await request('/inbox/read', { method: 'POST', token: adminToken, body: { itemKeys: [item.key] } });
  await request('/registration/revise', { method: 'POST', body: { studentNo: application.studentNo, password, expectedRevision: application.revision, profile: profile({ notes: '已补充信息' }) } });
  const updated = (await request('/inbox?type=REGISTRATION', { token: adminToken })).body.items.find((entry) => entry.entityId === application.id);
  assert.notEqual(updated.key, item.key); assert.equal(updated.isRead, false);
  assert.equal((await request('/inbox?type=REGISTRATION', { token: memberToken })).body.items.length, 0);
  const list = await request('/registration/admin?status=ALL', { token: adminToken }); noSecrets(list.body);
  const audit = (await db.query("SELECT details FROM audit_logs WHERE action LIKE 'registration.%'")).rows;
  noSecrets(audit);
});

test('注册写入限流在数据库中生效，普通队员不能修改开关或重置申请密码', async () => {
  const application = await submit();
  assert.equal((await request('/registration/admin/settings', { token: memberToken, method: 'PATCH', body: { isOpen: false } })).status, 403);
  assert.equal((await request(`/registration/admin/${application.id}/reset-password`, { token: memberToken, method: 'POST', body: { expectedRevision: application.revision } })).status, 403);
  let last;
  for (let index = 0; index < 12; index++) last = await request('/registration', { method: 'POST', body: { ...profile(), studentNo: application.studentNo, password } });
  assert.equal(last.status, 429);
  assert.equal((await db.query('SELECT MAX(attempts) AS attempts FROM registration_rate_limits')).rows[0].attempts, 13);
});


test('分队和分队长可以分别创建，再任命、调配和撤任', async () => {
  const empty=await request('/squads',{token:adminToken,method:'POST',body:{name:'无队长分队',traineeSquadronId:context.squadrons[0].id,captainIds:[]}});
  assert.equal(empty.status,201,JSON.stringify(empty.body));
  const application=await submit({dutyGroup:'TRAINING',positionCodes:['SQUAD_CAPTAIN']});
  const approved=await review(application,{profile:approvedProfile({dutyGroup:'TRAINING',positionCodes:['SQUAD_CAPTAIN']})});
  assert.equal(approved.status,201,JSON.stringify(approved.body));
  const id=approved.body.application.approvedUserId;
  const login=await request('/auth/login',{method:'POST',body:{username:application.studentNo,password}});
  const token=login.body.accessToken;
  assert.ok(!login.body.user.capabilities.includes('organization.squad.manage'));
  assert.ok((await request('/squads',{token:adminToken})).body.captainCandidates.some((item)=>item.id===id));
  assert.equal((await request(`/squads/${empty.body.id}`,{token:adminToken,method:'PATCH',body:{captainIds:[id]}})).status,200);
  assert.equal((await request(`/squads/${empty.body.id}`,{token,method:'PATCH',body:{name:'由真正分队长修改'}})).status,200);
  assert.equal((await request(`/squads/${context.squads[0].id}`,{token,method:'PATCH',body:{name:'不得跨队修改'}})).status,404);
  const visible=await request('/squads',{token}); assert.equal(visible.body.squads.length,1);
  assert.equal((await request(`/members/${id}`,{token:adminToken,method:'PATCH',body:{positionCodes:[]}})).status,200);
  assert.equal((await request(`/squads/${empty.body.id}`,{token,method:'PATCH',body:{name:'撤任后不能修改'}})).status,403);
  assert.equal((await db.query('SELECT COUNT(*) FROM training_squad_captains WHERE user_id=$1 AND ended_at IS NULL',[id])).rows[0].count,'0');
  assert.equal((await request(`/members/${id}`,{token:adminToken,method:'PATCH',body:{positionCodes:['SABER_BEARER']}})).status,200);
  assert.equal((await request(`/squads/${empty.body.id}`,{token:adminToken,method:'PATCH',body:{captainIds:[id]}})).status,200);
  assert.equal((await request(`/squads/${empty.body.id}`,{token:adminToken,method:'PATCH',body:{captainIds:[]}})).status,200);
  const saber=(await request('/auth/me',{token})).body.user;
  assert.ok(saber.capabilities.includes('organization.squad.configure.all'));
  assert.ok(!saber.capabilities.includes('organization.structure.manage'));
  const globalSquads=(await request('/squads',{token})).body;
  assert.equal(globalSquads.canConfigure,true);
  assert.ok(globalSquads.squads.some(squad=>squad.id===empty.body.id));
  assert.ok(globalSquads.squads.some(squad=>squad.id===context.squads[0].id));
  assert.equal((await request(`/squads/${empty.body.id}`,{token,method:'PATCH',body:{name:'刀手解除分队长任命后仍可配置'}})).status,200);
  assert.equal((await request(`/squads/${context.squads[0].id}`,{token,method:'PATCH',body:{name:'刀手可配置其他分队'}})).status,200);
  assert.equal((await request(`/members/${id}`,{token:adminToken,method:'PATCH',body:{positionCodes:[]}})).status,200);
  assert.ok(!(await request('/auth/me',{token})).body.user.capabilities.includes('organization.squad.configure.all'));
  assert.equal((await request(`/squads/${empty.body.id}`,{token,method:'PATCH',body:{name:'刀手撤任后不能配置'}})).status,403);
});

test('训练组普通队员不进入候选名单，旧的错误分队关联不产生管理权', async () => {
  const application=await submit({dutyGroup:'TRAINING',positionCodes:[]});
  const approved=await review(application,{profile:approvedProfile({dutyGroup:'TRAINING',positionCodes:[]})});
  assert.equal(approved.status,201); const id=approved.body.application.approvedUserId;
  const overview=(await request('/squads',{token:adminToken})).body;
  assert.ok(!overview.captainCandidates.some((row)=>row.id===id));
  assert.equal((await request(`/squads/${context.squads[0].id}`,{token:adminToken,method:'PATCH',body:{captainIds:[id]}})).status,400);
  await db.query('INSERT INTO training_squad_captains(squad_id,user_id) VALUES($1,$2)',[context.squads[0].id,id]);
  const login=await request('/auth/login',{method:'POST',body:{username:application.studentNo,password}});
  assert.ok(!login.body.user.capabilities.includes('organization.squad.manage'));
  assert.equal((await request('/squads',{token:login.body.accessToken})).body.squads.length,0);
  assert.equal((await request(`/squads/${context.squads[0].id}`,{token:login.body.accessToken,method:'PATCH',body:{name:'无资格越权'}})).status,403);
  assert.equal((await request(`/squads/${context.squads[0].id}`,{token:adminToken,method:'PATCH',body:{captainIds:overview.squads.find((row)=>row.id===context.squads[0].id).captains.map((row)=>row.id)}})).status,200);
});

test('政委和秘书长属于主席团，审批后获得与大队长相同的账号及业务管理权限', async () => {
  for (const position of ['POLITICAL_COMMISSAR','SECRETARY_GENERAL']) {
    const fields={memberType:'retained',dutyGroup:'PRESIDIUM',positionCodes:[position]};
    const application=await submit(fields);
    assert.equal((await review(application,{profile:approvedProfile({...fields,role:'member'})})).status,400);
    const approved=await review(application,{profile:approvedProfile({...fields,role:'admin'})});
    assert.equal(approved.status,201,JSON.stringify(approved.body));
    const login=await request('/auth/login',{method:'POST',body:{username:application.studentNo,password}});
    assert.equal(login.body.user.orgUnit,'主席团');
    for (const permission of ['member.manage','organization.structure.manage','asset.uniform.review','score.manage','attendance.manage']) assert.ok(login.body.user.capabilities.includes(permission),permission);
    assert.equal((await request('/squads',{token:login.body.accessToken})).body.canConfigure,true);
  }
});

test('仅修改入队日期可保存，空邮箱和空日期可清空，核心信息保持不变', async () => {
  const application=await submit(); const approved=await review(application); const id=approved.body.application.approvedUserId;
  assert.equal((await request(`/members/${id}`,{token:adminToken,method:'PATCH',body:{joinedOn:'2024-02-29'}})).status,200);
  let row=(await db.query("SELECT username,display_name,phone,email,TO_CHAR(left_on,'YYYY-MM-DD') AS left_on,password_hash FROM users WHERE id=$1",[id])).rows[0];
  assert.equal(row.left_on,'2026-02-28'); assert.equal(row.phone,null); assert.equal(row.email,null); assert.equal(row.display_name,'注册验收队员');
  const hashBefore=row.password_hash;
  assert.equal((await request(`/members/${id}`,{token:adminToken,method:'PATCH',body:{email:'test@example.org',phone:'12345678',notes:'只改必要资料'}})).status,200);
  assert.equal((await request(`/members/${id}`,{token:adminToken,method:'PATCH',body:{email:'',joinedOn:'',leftOn:''}})).status,200);
  row=(await db.query('SELECT email,joined_on,left_on,phone,notes,password_hash FROM users WHERE id=$1',[id])).rows[0];
  assert.equal(row.email,null); assert.equal(row.joined_on,null); assert.equal(row.left_on,null); assert.equal(row.phone,'12345678'); assert.equal(row.notes,'只改必要资料'); assert.equal(row.password_hash,hashBefore);
  assert.equal((await request(`/members/${id}`,{token:adminToken,method:'PATCH',body:{email:'not-an-email'}})).status,400);
  assert.equal((await request(`/members/${id}`,{token:adminToken,method:'PATCH',body:{displayName:null}})).status,400);
  assert.equal((await request(`/members/${id}`,{token:adminToken,method:'PATCH',body:{joinedOn:'2026-09-01',leftOn:'2026-08-31'}})).status,400);
});

test('到期会同时限制登录和已有会话，永久可豁免日期但不能绕过人工停用', async () => {
  const application=await submit(); const approved=await review(application); const id=approved.body.application.approvedUserId;
  const login=()=>request('/auth/login',{method:'POST',body:{username:application.studentNo,password}});
  const token=(await login()).body.accessToken;
  const dates=(await db.query("SELECT TO_CHAR((NOW() AT TIME ZONE 'Asia/Shanghai')::date,'YYYY-MM-DD') AS today,TO_CHAR((NOW() AT TIME ZONE 'Asia/Shanghai')::date-1,'YYYY-MM-DD') AS yesterday")).rows[0];
  const change=(body)=>request(`/members/${id}`,{token:adminToken,method:'PATCH',body});
  assert.equal((await change({leftOn:dates.today})).status,200); assert.equal((await login()).status,201);
  assert.equal((await change({leftOn:dates.yesterday})).status,200); assert.equal((await login()).status,401);
  assert.equal((await request('/inbox',{token})).status,401);
  assert.equal((await change({accountPermanent:true})).status,200); assert.equal((await login()).status,201);
  assert.equal((await request('/inbox',{token})).status,200);
  assert.equal((await db.query('SELECT left_on FROM users WHERE id=$1',[id])).rows[0].left_on,null);
  assert.equal((await change({isActive:false})).status,200); assert.equal((await login()).status,401);
});

test('管理员可以直接创建只有核心信息和职务、尚未管理分队的队员', async () => {
  const response=await request('/members',{token:adminToken,method:'POST',body:{username:nextNo(),displayName:'手动任命分队长',role:'member',memberType:'formal',gradeLabel:'大二',dutyGroup:'TRAINING',positionCodes:['SQUAD_CAPTAIN'],email:'',joinedOn:'',leftOn:''}});
  assert.equal(response.status,201,JSON.stringify(response.body));
  const list=(await request('/members',{token:adminToken})).body; const member=list.find((row)=>row.id===response.body.id);
  assert.deepEqual(member.positionCodes,['SQUAD_CAPTAIN']); assert.equal(member.email,null); assert.equal(member.leftOn,null);
});


test('分队调配后待审批请假和销假立即交给新队长，旧队长不能继续操作', async()=>{
  const squad=context.squads[0].id;
  const original=(await request('/squads',{token:adminToken})).body.squads.find((row)=>row.id===squad).captains.map((row)=>row.id);
  const oldLogin=await request('/auth/login',{method:'POST',body:{username:'captain001',password:'DemoOnly-1234'}});
  const application=await submit({dutyGroup:'TRAINING',positionCodes:['SQUAD_CAPTAIN']});
  const approved=await review(application,{profile:approvedProfile({dutyGroup:'TRAINING',positionCodes:['SQUAD_CAPTAIN']})});
  const id=approved.body.application.approvedUserId;
  const newToken=(await request('/auth/login',{method:'POST',body:{username:application.studentNo,password}})).body.accessToken;
  const reserve=(await db.query("SELECT id FROM users WHERE username='reserve001'")).rows[0].id;
  const leave=(await db.query("INSERT INTO leave_requests(user_id,semester_id,leave_type,training_date,training_period,reason,status,routing_type) VALUES($1,$2,'PRIVATE','2026-11-22','WEEKEND','分队调配回归测试','PENDING','SQUAD_CAPTAINS') RETURNING id",[reserve,context.semester.id])).rows[0].id;
  const oldId=oldLogin.body.user.id;
  await db.query("INSERT INTO leave_request_approvers(leave_request_id,approver_id,approver_type) VALUES($1,$2,'SQUAD_CAPTAIN')",[leave,oldId]);
  try {
    assert.ok((await request('/leaves',{token:oldLogin.body.accessToken})).body.find((row)=>row.id===leave)?.canReview);
    assert.equal((await request(`/squads/${squad}`,{token:adminToken,method:'PATCH',body:{captainIds:[id]}})).status,200);
    assert.ok(!(await request('/leaves',{token:oldLogin.body.accessToken})).body.find((row)=>row.id===leave)?.canReview);
    assert.ok((await request('/leaves',{token:newToken})).body.find((row)=>row.id===leave)?.canReview);
    assert.equal((await request(`/leaves/${leave}/review`,{token:oldLogin.body.accessToken,method:'PATCH',body:{status:'APPROVED'}})).status,400);
    const cancellation=(await db.query("INSERT INTO leave_cancellation_requests(leave_request_id,requester_id,status) VALUES($1,$2,'PENDING') RETURNING id",[leave,reserve])).rows[0].id;
    await db.query("INSERT INTO leave_cancellation_request_approvers(cancellation_request_id,approver_id,approver_type) VALUES($1,$2,'SQUAD_CAPTAIN')",[cancellation,oldId]);
    const current=(await db.query('SELECT approver_id FROM eligible_leave_cancellation_request_approvers WHERE cancellation_request_id=$1',[cancellation])).rows.map((row)=>row.approver_id);
    assert.deepEqual(current,[id]);
    assert.equal((await db.query('SELECT approver_id FROM leave_request_approvers WHERE leave_request_id=$1',[leave])).rows[0].approver_id,oldId,'Original approval history is preserved');
  } finally { await request(`/squads/${squad}`,{token:adminToken,method:'PATCH',body:{captainIds:original}}); }
});

test('新旧政治面貌经Excel预检和确认均存为五类，未知文字只对该项留空', async () => {
  const samples = [['群众', '群众'], ['共青团员', '共青团员'], ['党员', '党员'], ['预备党员', '预备党员'], ['其他', '其他'],
    ['中共党员', '党员'], ['中共预备党员', '预备党员'], ['无党派人士', '其他'], ['未知类别', null]];
  const numbers = samples.map(() => nextNo());
  const preview = await previewRoster([['姓名', '学号', '政治面貌'], ...samples.map(([value], index) => [`分类导入验收${index}`, numbers[index], value])], 'formal');
  assert.equal(preview.status, 201);
  preview.body.rows.forEach((row, index) => assert.equal(row.politicalStatus, samples[index][1]));
  const confirmed = await request('/members/import/confirm', { method: 'POST', token: adminToken, body: { rows: preview.body.rows } });
  assert.equal(confirmed.status, 201); assert.equal(confirmed.body.created, samples.length);
  const users = (await db.query('SELECT username,political_status FROM users WHERE username=ANY($1::text[])', [numbers])).rows;
  numbers.forEach((number, index) => assert.equal(users.find(row => row.username === number).political_status, samples[index][1]));
});

test('旧注册申请原文保留，查询和审核使用当前政治面貌分类', async () => {
  for (const [oldValue, expected] of [['中共党员', '党员'], ['中共预备党员', '预备党员'], ['民盟盟员', '其他']]) {
    const application = await submit({ politicalStatus: expected });
    await db.query("UPDATE registration_applications SET personal_info=jsonb_set(personal_info,'{politicalStatus}',$2::jsonb) WHERE id=$1", [application.id, JSON.stringify(oldValue)]);
    const queried = await lookup(application);
    assert.equal(queried.body.application.politicalStatus, expected);
    const approved = await review(application);
    assert.equal(approved.status, 201, JSON.stringify(approved.body));
    assert.equal(approved.body.application.approvedProfile.politicalStatus, expected);
    assert.equal((await db.query('SELECT political_status FROM users WHERE id=$1', [approved.body.application.approvedUserId])).rows[0].political_status, expected);
    assert.equal((await db.query("SELECT personal_info->>'politicalStatus' AS value FROM registration_applications WHERE id=$1", [application.id])).rows[0].value, oldValue);
  }
});
