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

const databaseName = `flag_asset_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = {
  host: '127.0.0.1', port: 5432,
  user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',
  password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev',
};
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {};
const jwtSecret = randomBytes(32).toString('hex');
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

async function startServer() {
  logs = '';
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  base = `http://127.0.0.1:${port}/api`;
  const databaseUrl = `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`;
  server = spawn(process.execPath, ['dist/main.js'], {
    cwd: apiDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo', DATABASE_URL: databaseUrl, JWT_SECRET: jwtSecret, API_HOST: '127.0.0.1', API_PORT: String(port) },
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
}

before(async () => {
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true;
  db = new Pool({ ...connection, database: databaseName });
  await startServer();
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
    assert.match(databaseName, /^flag_asset_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});

test('后勤组员仅能提议类别，组长与管理员可维护台账', async () => {
  const ordinary = await call('/assets/permissions', 'logistics001');
  assert.equal(ordinary.canProposeCategory, true);
  assert.equal(ordinary.canManageCatalog, false);
  assert.equal(ordinary.canManageStock, false);
  assert.equal(ordinary.canViewMovements, true);
  assert.equal(ordinary.canDirectIssue, true);
  assert.equal(ordinary.canConsumeNonUniform, true);
  for (const actor of ['logisticslead001', 'command001']) {
    const elevated = await call('/assets/permissions', actor);
    assert.equal(elevated.canProposeCategory, false);
    assert.equal(elevated.canManageCatalog, true);
    assert.equal(elevated.canManageStock, true);
  }
  assert.equal((await call('/assets/permissions', 'saber001')).canManageStock, false);
  await call('/assets/categories', 'logistics001', 'POST', {
    name: '无权创建类别', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  }, 403);
});

test('物资与规格重命名保留库存、借还和借用规则，并校验权限与名称冲突', async () => {
  const originalName = '重命名测试物资';
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: originalName, trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  const variant = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '旧规格', initialQuantity: 3,
  });
  await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '现有规格', initialQuantity: 0,
  });
  await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '现有物资类别', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  const loan = await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'saber001', purpose: '改名后继续归还', items: [{ variantId: variant.id, quantity: 1 }],
  });
  const snapshot = async () => ({
    stock: (await db.query('SELECT id,category_id,total_quantity,available_quantity,item_code,fit,serialized,is_active FROM asset_variants WHERE id=$1', [variant.id])).rows,
    loans: (await db.query('SELECT * FROM asset_loan_items WHERE loan_id=$1', [loan.id])).rows,
    movements: (await db.query('SELECT * FROM asset_stock_movements WHERE variant_id=$1 ORDER BY id', [variant.id])).rows,
    policy: (await db.query('SELECT * FROM asset_borrow_policies WHERE category_id=$1 ORDER BY id', [category.id])).rows,
  });
  const beforeRename = await snapshot();
  for (const actor of ['logistics001', 'saber001']) {
    await call(`/assets/categories/${category.id}/name`, actor, 'PATCH', { name: '越权改名' }, 403);
    await call(`/assets/variants/${variant.id}`, actor, 'PATCH', { label: '越权规格' }, 403);
  }
  for (const name of ['', '   ', null, '长'.repeat(81)]) {
    await call(`/assets/categories/${category.id}/name`, 'logisticslead001', 'PATCH', { name }, 400);
    await call(`/assets/variants/${variant.id}`, 'logisticslead001', 'PATCH', { label: name }, 400);
  }
  await call(`/assets/categories/${category.id}/name`, 'logisticslead001', 'PATCH', { name: '现有物资类别' }, 409);
  await call(`/assets/variants/${variant.id}`, 'logisticslead001', 'PATCH', { label: '现有规格' }, 409);
  const renamed = await call(`/assets/categories/${category.id}/name`, 'logisticslead001', 'PATCH', {
    name: '  新物资名称  ', expectedName: originalName,
  });
  assert.equal(renamed.id, category.id);
  assert.equal(renamed.name, '新物资名称');
  await call(`/assets/variants/${variant.id}`, 'command001', 'PATCH', { label: ' 新规格 ', expectedLabel: '旧规格' });
  await call(`/assets/categories/${category.id}/name`, 'logisticslead001', 'PATCH', { name: '过期改名', expectedName: originalName }, 409);
  await call(`/assets/variants/${variant.id}`, 'command001', 'PATCH', { label: '过期规格', expectedLabel: '旧规格' }, 409);
  await call(`/assets/categories/${category.id}/name`, 'command001', 'PATCH', { name: '新物资名称', expectedName: originalName });
  await call(`/assets/categories/${category.id}/name`, 'command001', 'PATCH', { name: '另一个名称', expectedName: null }, 400);
  await call(`/assets/variants/${variant.id}`, 'command001', 'PATCH', { label: '另一个规格', expectedLabel: null }, 400);
  assert.deepEqual(await snapshot(), beforeRename);
  const listed = (await call('/assets', 'saber001')).find((item) => item.id === category.id);
  assert.equal(listed.name, '新物资名称');
  assert.equal(listed.variants.find((item) => item.id === variant.id).label, '新规格');
  const listedLoan = (await call('/assets/loans', 'saber001')).find((item) => item.id === loan.id);
  assert.equal(listedLoan.items[0].name, '新物资名称');
  assert.equal(listedLoan.items[0].label, '新规格');
  assert.deepEqual((await db.query("SELECT details FROM audit_logs WHERE action='asset.category.rename' AND entity_id=$1", [category.id])).rows.map((row) => row.details),
    [{ before: originalName, after: '新物资名称' }]);
  const audit = (await db.query("SELECT details FROM audit_logs WHERE action='asset.variant.update' AND entity_id=$1", [variant.id])).rows[0].details;
  assert.equal(audit.previousLabel, '旧规格'); assert.equal(audit.label, '新规格');
  await call(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', { items: [{ variantId: variant.id, quantity: 1 }] });
  const stock = (await db.query('SELECT total_quantity,available_quantity FROM asset_variants WHERE id=$1', [variant.id])).rows[0];
  assert.deepEqual(stock, { total_quantity: 3, available_quantity: 3 });
});

test('并发重命名只接受一个原名称匹配的修改，归档条目保持只读', async () => {
  const category = await call('/assets/categories', 'command001', 'POST', {
    name: '并发改名物资', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  const responses = await Promise.all(['并发名称一', '并发名称二'].map((name) => fetch(`${base}/assets/categories/${category.id}/name`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.command001}` },
    body: JSON.stringify({ name, expectedName: '并发改名物资' }), signal: AbortSignal.timeout(15000),
  })));
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  await Promise.all(responses.map((response) => response.json()));
  const variant = await call(`/assets/categories/${category.id}/variants`, 'command001', 'POST', { label: '归档规格', initialQuantity: 0 });
  await call(`/assets/variants/${variant.id}`, 'command001', 'DELETE');
  await call(`/assets/variants/${variant.id}`, 'command001', 'PATCH', { label: '修改历史名称' }, 400);
  await call(`/assets/categories/${category.id}`, 'command001', 'DELETE');
  await call(`/assets/categories/${category.id}/name`, 'command001', 'PATCH', { name: '修改历史类别' }, 404);
  assert.equal((await db.query('SELECT label FROM asset_variants WHERE id=$1', [variant.id])).rows[0].label, '归档规格');
});

test('误入库更正独立记账；零库存条目归档后只读并允许同名新建', async () => {
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '隔离测试物资', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  const variant = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '误入库规格', initialQuantity: 2,
  });
  const another = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '历史停用规格', initialQuantity: 0,
  });
  await call(`/assets/variants/${another.id}`, 'logistics001', 'DELETE', undefined, 403);
  await call(`/assets/categories/${category.id}`, 'logistics001', 'DELETE', undefined, 403);
  await call(`/assets/variants/${variant.id}`, 'logisticslead001', 'DELETE', undefined, 400);
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'DELETE', undefined, 400);
  await call(`/assets/variants/${variant.id}/adjust`, 'logistics001', 'POST', {
    action: 'OTHER_OUT', quantity: 1, reason: '后勤组员无权改库存',
  }, 403);
  await call(`/assets/variants/${variant.id}/adjust`, 'logisticslead001', 'POST', {
    action: 'OTHER_OUT', quantity: 3, reason: '超出可用量应拒绝',
  }, 400);
  await call(`/assets/variants/${variant.id}/adjust`, 'logisticslead001', 'POST', {
    action: 'OTHER_OUT', quantity: 2, reason: '误入库更正',
  });
  await call(`/assets/variants/${variant.id}/adjust`, 'logisticslead001', 'POST', {
    action: 'OTHER_IN', quantity: 1, reason: '盘点发现实物',
  });
  await call(`/assets/variants/${variant.id}/adjust`, 'logisticslead001', 'POST', {
    action: 'OTHER_OUT', quantity: 1, reason: '盘点重复登记更正',
  });
  const originalMovements = (await db.query(
    'SELECT id,movement_type,total_delta,available_delta,reason FROM asset_stock_movements WHERE variant_id=$1 ORDER BY created_at,id',
    [variant.id],
  )).rows;
  assert.equal(originalMovements.length, 4);
  assert.deepEqual(originalMovements.filter((row) => row.movement_type === 'OTHER_OUT').map((row) => [row.total_delta, row.available_delta]), [[-2, -2], [-1, -1]]);
  await call(`/assets/variants/${another.id}`, 'logisticslead001', 'DELETE');
  await call(`/assets/variants/${variant.id}`, 'logisticslead001', 'DELETE');
  const listed = await call('/assets', 'logistics001');
  assert.equal(listed.find((item) => item.id === category.id).variants.length, 0);
  await call(`/assets/variants/${variant.id}`, 'logisticslead001', 'PATCH', { isActive: true });
  const pending = await db.query(
    `INSERT INTO asset_loan_requests(semester_id,requester_id,purpose)
     SELECT semester.id, account.id, '隔离测试未完成申请'
     FROM semesters semester CROSS JOIN users account
     WHERE semester.is_active=TRUE AND account.username='command001'
     RETURNING id`,
  );
  await db.query('INSERT INTO asset_loan_request_items(request_id,variant_id,quantity) VALUES($1,$2,1)', [pending.rows[0].id, variant.id]);
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'DELETE', undefined, 400);
  await db.query("UPDATE asset_loan_requests SET status='CANCELLED' WHERE id=$1", [pending.rows[0].id]);
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'DELETE');
  assert.equal((await call('/assets', 'logisticslead001')).some((item) => item.id === category.id), false);
  const archived = (await call('/assets/archived-categories', 'logisticslead001')).find((item) => item.id === category.id);
  assert.equal(archived.variantCount, 2);
  await call(`/assets/categories/${category.id}/restore`, 'logisticslead001', 'PATCH', {}, 404);
  const replacement = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: category.name ?? '隔离测试物资', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  assert.notEqual(replacement.id, category.id);
  assert.equal((await call('/assets', 'logisticslead001')).find((item) => item.id === replacement.id).variants.length, 0);
  assert.deepEqual((await db.query(
    'SELECT id,movement_type,total_delta,available_delta,reason FROM asset_stock_movements WHERE variant_id=$1 ORDER BY created_at,id',
    [variant.id],
  )).rows, originalMovements);
});

test('礼服规格版型结构化且不改规格 ID；同尺码可分别建男款和女款', async () => {
  const existing = (await call('/assets', 'logisticslead001')).find((item) => item.name === '礼服外套');
  assert.equal(existing.fitEnabled, true);
  assert.equal(existing.variants[0].fit, 'UNSPECIFIED');
  const originalId = existing.variants[0].id;
  await call(`/assets/variants/${originalId}`, 'logisticslead001', 'PATCH', { fit: 'MEN' });
  const classified = (await call('/assets', 'logisticslead001')).find((item) => item.id === existing.id);
  assert.equal(classified.variants.find((item) => item.id === originalId).fit, 'MEN');

  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '版型测试外套', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
    fitEnabled: true, overviewGroup: '礼服',
  });
  const unknown = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '175/92', initialQuantity: 1,
  });
  const men = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '175/92', initialQuantity: 2, fit: 'MEN',
  });
  const women = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '175/92', initialQuantity: 1, fit: 'WOMEN',
  });
  assert.notEqual(men.id, women.id);
  await call(`/assets/variants/${women.id}`, 'logisticslead001', 'PATCH', { fit: 'MEN' }, 409);
  const listed = (await call('/assets', 'logisticslead001')).find((item) => item.id === category.id);
  assert.deepEqual(listed.variants.map((item) => item.fit).sort(), ['MEN', 'UNSPECIFIED', 'WOMEN']);
  assert.equal(listed.variants.find((item) => item.id === unknown.id).fit, 'UNSPECIFIED');
  const retired = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '185/104', initialQuantity: 0, fit: 'WOMEN',
  });
  await call(`/assets/variants/${retired.id}`, 'logisticslead001', 'DELETE');
  const replacement = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '185/104', initialQuantity: 0, fit: 'WOMEN',
  });
  assert.notEqual(retired.id, replacement.id);
});

test('管理类型可往返切换，现有库存与未完成借用受到校验', async () => {
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '管理类型切换测试', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'PATCH', { fitEnabled: true });
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'PATCH', { fitEnabled: false });
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'PATCH', {
    trackingMode: 'INDIVIDUAL', allowPartialReturn: false,
    fitEnabled: false, overviewGroup: null,
  });
  const unit = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '第一件', itemCode: 'MODE-001', initialQuantity: 1,
  });
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'PATCH', {
    trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  assert.equal((await db.query('SELECT serialized FROM asset_variants WHERE id=$1', [unit.id])).rows[0].serialized, false);
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'PATCH', {
    trackingMode: 'INDIVIDUAL', allowPartialReturn: false,
  });
  assert.equal((await db.query('SELECT serialized FROM asset_variants WHERE id=$1', [unit.id])).rows[0].serialized, true);
  const loan = await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'saber001', purpose: '管理类型修改前的借用',
    items: [{ variantId: unit.id, quantity: 1 }],
  });
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'PATCH', {
    trackingMode: 'CONSUMABLE', allowPartialReturn: false,
  }, 400);
  await call(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', {
    items: [{ variantId: unit.id, quantity: 1 }],
  });
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'PATCH', {
    trackingMode: 'CONSUMABLE', allowPartialReturn: false,
  });
  const switched = (await call('/assets', 'logisticslead001')).find((item) => item.id === category.id);
  assert.equal(switched.trackingMode, 'CONSUMABLE');
  assert.equal(switched.allowPartialReturn, false);
  assert.equal(switched.variants.find((item) => item.id === unit.id).serialized, false);

  const grouped = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '未编号库存切换测试', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  await call(`/assets/categories/${grouped.id}/variants`, 'logisticslead001', 'POST', {
    label: '通用规格', initialQuantity: 2,
  });
  await call(`/assets/categories/${grouped.id}`, 'logisticslead001', 'PATCH', {
    trackingMode: 'INDIVIDUAL',
  }, 400);
});

test('混合旧尺码只转移已核对可用库存，借出物资和历史编号保持原位', async () => {
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '版型迁移测试', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
  });
  const old = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '175/92', initialQuantity: 3,
  });
  await call(`/assets/categories/${category.id}`, 'logisticslead001', 'PATCH', { fitEnabled: true });
  const women = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '175/92', fit: 'WOMEN', initialQuantity: 0,
  });
  const unrelated = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '180/96', fit: 'MEN', initialQuantity: 0,
  });
  const loan = await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'saber001', purpose: '测试借出物资仍留原规格',
    items: [{ variantId: old.id, quantity: 1 }],
  });
  const transfer = { targetVariantId: women.id, quantity: 2, reason: '逐件核对实物吊牌' };
  await call(`/assets/variants/${old.id}/reclassify`, 'logistics001', 'POST', transfer, 403);
  await call(`/assets/variants/${old.id}/reclassify`, 'logisticslead001', 'POST', {
    ...transfer, targetVariantId: unrelated.id,
  }, 400);
  await call(`/assets/variants/${old.id}/reclassify`, 'logisticslead001', 'POST', {
    ...transfer, quantity: 3,
  }, 400);
  const result = await call(`/assets/variants/${old.id}/reclassify`, 'logisticslead001', 'POST', transfer);
  const listed = (await call('/assets', 'logisticslead001')).find((item) => item.id === category.id);
  const oldStock = listed.variants.find((item) => item.id === old.id);
  const newStock = listed.variants.find((item) => item.id === women.id);
  assert.deepEqual([oldStock.totalQuantity, oldStock.availableQuantity], [1, 0]);
  assert.deepEqual([newStock.totalQuantity, newStock.availableQuantity], [2, 2]);
  const movements = (await db.query(
    `SELECT movement_type, total_delta, available_delta FROM asset_stock_movements
     WHERE source_type = 'variant_reclassification' AND source_id = $1 ORDER BY movement_type`,
    [result.id],
  )).rows;
  assert.deepEqual(movements.map((item) => [item.movement_type, item.total_delta, item.available_delta]),
    [['RECLASSIFY_IN', 2, 2], ['RECLASSIFY_OUT', -2, -2]]);
  assert.equal((await db.query('SELECT variant_id FROM asset_loan_items WHERE loan_id = $1', [loan.id])).rows[0].variant_id, old.id);
  await call(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', {
    items: [{ variantId: old.id, quantity: 1 }],
  });
  const afterReturn = (await call('/assets', 'logisticslead001')).find((item) => item.id === category.id);
  assert.deepEqual(afterReturn.variants.find((item) => item.id === old.id).availableQuantity, 1);
});

test('不可分批类别须整类归还；消耗品不能开启归还规则；新单件须有唯一编号', async () => {
  await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '无效消耗品设置', trackingMode: 'CONSUMABLE', allowPartialReturn: true,
  }, 400);
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '整类归还测试', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: false,
  });
  const first = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '一号规格', initialQuantity: 2,
  });
  const second = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '二号规格', initialQuantity: 1,
  });
  const loan = await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'saber001', purpose: '测试整类归还',
    items: [{ variantId: first.id, quantity: 2 }, { variantId: second.id, quantity: 1 }],
  });
  await call(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', {
    items: [{ variantId: first.id, quantity: 1 }],
  }, 400);
  await call(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', {
    items: [{ variantId: first.id, quantity: 2 }],
  }, 400);
  await call(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', {
    items: [{ variantId: first.id, quantity: 2 }, { variantId: second.id, quantity: 1 }],
  });
  const afterReturn = (await call('/assets', 'logisticslead001')).find((item) => item.id === category.id);
  assert.deepEqual(afterReturn.variants.map((item) => item.availableQuantity).sort(), [1, 2]);

  const individual = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '逐件编号测试', trackingMode: 'INDIVIDUAL', allowPartialReturn: false,
  });
  await call(`/assets/categories/${individual.id}/variants`, 'logisticslead001', 'POST', {
    label: '第一件', initialQuantity: 1,
  }, 400);
  await call(`/assets/categories/${individual.id}/variants`, 'logisticslead001', 'POST', {
    label: '第一件', itemCode: 'UNIT-001', initialQuantity: 2,
  }, 400);
  const unit = await call(`/assets/categories/${individual.id}/variants`, 'logisticslead001', 'POST', {
    label: '第一件', itemCode: 'UNIT-001', initialQuantity: 1,
  });
  await call(`/assets/categories/${individual.id}/variants`, 'logisticslead001', 'POST', {
    label: '第二件', itemCode: 'UNIT-001', initialQuantity: 1,
  }, 409);
  await call(`/assets/variants/${unit.id}/adjust`, 'logisticslead001', 'POST', {
    action: 'RESTOCK', quantity: 1, reason: '禁止同编号增加第二件',
  }, 400);
});

test('重启服务保留已改名物资与管理属性，不按显示名称重新分类或补建旧类别', async () => {
  const original = (await call('/assets')).find((item) => item.name === '礼服外套');
  await call(`/assets/categories/${original.id}/name`, 'command001', 'PATCH', { name: '礼服外套新版名称', expectedName: original.name });
  const ordinary = await call('/assets/categories', 'command001', 'POST', {
    name: '普通消耗品', trackingMode: 'CONSUMABLE', allowPartialReturn: false,
  });
  await call(`/assets/categories/${ordinary.id}/name`, 'command001', 'PATCH', { name: '礼服外套', expectedName: '普通消耗品' });
  const snapshot = async () => ({
    categories: (await db.query('SELECT id,name,tracking_mode,allow_partial_return,fit_enabled,overview_group,overview_order,is_active FROM asset_categories ORDER BY id')).rows,
    variants: (await db.query('SELECT id,category_id,label,total_quantity,available_quantity,fit,serialized,is_active FROM asset_variants ORDER BY id')).rows,
  });
  const beforeRestart = await snapshot();
  const exited = once(server, 'exit'); server.kill(); await exited;
  await startServer();
  assert.deepEqual(await snapshot(), beforeRestart);
  const listed = await call('/assets');
  assert.equal(listed.find((item) => item.id === original.id).overviewGroup, '礼服');
  const preserved = listed.find((item) => item.id === ordinary.id);
  assert.equal(preserved.name, '礼服外套'); assert.equal(preserved.overviewGroup, null);
  assert.equal(preserved.fitEnabled, false); assert.equal(preserved.trackingMode, 'CONSUMABLE');
});
