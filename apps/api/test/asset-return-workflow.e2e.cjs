// Exercises borrowing, return approval, stock changes, and manual reminders in a disposable database.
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
try {
  for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }

const databaseName = `flag_asset_return_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = {
  host: '127.0.0.1', port: 5432,
  user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard',
  password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev',
};
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {};
let db, server, base, serverLogs = '', created = false;

async function call(endpoint, actor = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const response = await fetch(base + endpoint, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tokens[actor] ? { Authorization: `Bearer ${tokens[actor]}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  assert.equal(response.status, expected, `${endpoint}: ${JSON.stringify(result)} ${serverLogs.slice(-2000)}`);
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
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => {
    serverLogs = (serverLogs + chunk.toString()).slice(-20000);
  });
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null) throw new Error(serverLogs);
    try { ready = (await call('/health', '', 'GET')).status === 'ok'; } catch {}
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, serverLogs);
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
    assert.match(databaseName, /^flag_asset_return_test_[0-9]+_[a-f0-9]{6}$/);
    await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  }
  await owner.end();
});

test('no default due date, return approval precedes stock, and reminders are manual', async () => {
  const category = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '归还流程测试器材', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true, borrowMode: 'OPEN',
  });
  const variant = await call(`/assets/categories/${category.id}/variants`, 'logisticslead001', 'POST', {
    label: '通用件', initialQuantity: 6,
  });
  const loan = await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'saber001', purpose: '归还流程测试', items: [{ variantId: variant.id, quantity: 1 }],
  });
  assert.equal((await call('/assets/loans', 'saber001')).find((item) => item.id === loan.id).dueAt, null);
  const oldLoan = await db.query(`UPDATE asset_loans SET borrowed_at = NOW() - INTERVAL '31 days'
    WHERE id = $1 RETURNING borrowed_at`, [loan.id]);
  assert.equal(oldLoan.rowCount, 1);
  const beforeReminder = await call('/inbox', 'saber001');
  assert.equal(beforeReminder.items.some((item) => item.entityId === loan.id && item.category === 'REMINDER'), false);

  const request = await call(`/assets/loans/${loan.id}/return-requests`, 'saber001', 'POST', {
    items: [{ variantId: variant.id, quantity: 1 }], note: '已交还实物',
  });
  await call(`/assets/loans/${loan.id}/return-requests`, 'saber001', 'POST', {
    items: [{ variantId: variant.id, quantity: 1 }],
  }, 409);
  await call(`/assets/loans/${loan.id}/return`, 'logistics001', 'POST', {
    items: [{ variantId: variant.id, quantity: 1 }],
  }, 403);
  await call(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', {
    requestId: request.id, items: [{ variantId: variant.id, quantity: 1 }],
  }, 400);
  assert.equal((await call('/inbox', 'logistics001')).items.some((item) =>
    item.entityId === request.id && item.type === 'RETURN_REQUEST' && item.priority === 'ACTION'), true);
  await call(`/assets/return-requests/${request.id}/review`, 'logistics001', 'PATCH', { status: 'APPROVED' });
  assert.equal((await db.query('SELECT available_quantity FROM asset_variants WHERE id = $1', [variant.id])).rows[0].available_quantity, 5);
  await call(`/assets/loans/${loan.id}/return`, 'logisticslead001', 'POST', {
    requestId: request.id, items: [{ variantId: variant.id, quantity: 1, disposition: 'AVAILABLE' }],
  });
  assert.equal((await db.query('SELECT available_quantity FROM asset_variants WHERE id = $1', [variant.id])).rows[0].available_quantity, 6);
  assert.equal((await call('/assets/return-requests', 'saber001')).find((item) => item.id === request.id).status, 'COMPLETED');

  const loan7 = await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'saber001', purpose: '七天催还测试', items: [{ variantId: variant.id, quantity: 1 }],
  });
  const loan30 = await call('/assets/loans', 'logisticslead001', 'POST', {
    borrowerUsername: 'saber001', purpose: '三十天催还测试', items: [{ variantId: variant.id, quantity: 1 }],
  });
  await db.query(`UPDATE asset_loans SET borrowed_at = NOW() - INTERVAL '8 days' WHERE id = $1`, [loan7.id]);
  await db.query(`UPDATE asset_loans SET borrowed_at = NOW() - INTERVAL '31 days' WHERE id = $1`, [loan30.id]);
  assert.equal((await call('/assets/loan-reminders', 'logistics001', 'POST', { mode: 'ALL' }, 403)).statusCode, 403);
  assert.equal((await call('/assets/loan-reminders', 'logisticslead001', 'POST', { mode: 'OVER_30' })).count, 1);
  assert.equal((await call('/assets/loan-reminders', 'logisticslead001', 'POST', { mode: 'OVER_7' })).count, 2);
  assert.equal((await call('/assets/loan-reminders', 'logisticslead001', 'POST', { mode: 'SELECTED', loanIds: [loan7.id] })).count, 1);
  assert.equal((await call('/inbox', 'saber001')).items.some((item) =>
    item.entityId === loan30.id && item.category === 'REMINDER' && item.title.includes('请及时归还')), true);

  const direct = await call(`/assets/loans/${loan7.id}/return-requests`, 'saber001', 'POST', {
    items: [{ variantId: variant.id, quantity: 1 }],
  });
  await call(`/assets/loans/${loan7.id}/return`, 'logisticslead001', 'POST', {
    items: [{ variantId: variant.id, quantity: 1 }],
  });
  assert.equal((await call('/assets/return-requests', 'saber001')).find((item) => item.id === direct.id).status, 'SUPERSEDED');

  const uniformCategory = await call('/assets/categories', 'logisticslead001', 'POST', {
    name: '归还流程测试礼服', trackingMode: 'SIZE_QUANTITY', allowPartialReturn: true,
    overviewGroup: '礼服', borrowMode: 'OPEN',
  });
  const uniform = await call(`/assets/categories/${uniformCategory.id}/variants`, 'logisticslead001', 'POST', {
    label: '测试尺码', initialQuantity: 1,
  });
  const uniformRequest = await call('/assets/loan-requests', 'saber001', 'POST', {
    purpose: '礼服无期限测试', items: [{ variantId: uniform.id, quantity: 1 }],
  });
  assert.equal((await call('/assets/loan-requests', 'saber001')).find((item) => item.id === uniformRequest.id).dueAt, null);
  await call(`/assets/loan-requests/${uniformRequest.id}/dispatch`, 'logisticslead001', 'PATCH');
  const dispatched = (await call('/assets/loan-requests', 'saber001')).find((item) => item.id === uniformRequest.id);
  assert.equal((await call('/assets/loans', 'saber001')).find((item) => item.id === dispatched.loanId).dueAt, null);
});
