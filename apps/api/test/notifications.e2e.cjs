// All writes and SMTP traffic stay in a disposable local database / loopback server.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomBytes, randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const apiDirectory = path.resolve(__dirname, '..');
const env = {};
try { for (const line of readFileSync(path.resolve(apiDirectory, '../../.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
} } catch (e) { if (e.code !== 'ENOENT') throw e; }
const databaseName = `flag_notifications_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
const connection = { host: '127.0.0.1', port: 5432, user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard', password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
const owner = new Pool({ ...connection, database: 'postgres' });
const tokens = {}, ids = {}, mailModes = new Map(), messages = [], sockets = new Set();
let db, server, smtp, base, created = false, logs = '';
async function request(endpoint, username = 'command001', method = 'GET', body, expected = method === 'POST' ? 201 : 200) {
  const multipart = body instanceof FormData;
  const response = await fetch(base + endpoint, {
    method, headers: { ...(!multipart ? { 'Content-Type': 'application/json' } : {}), ...(tokens[username] ? { Authorization: `Bearer ${tokens[username]}` } : {}) },
    ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) }), signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  if (response.status >= 500 && expected < 500) throw new Error(`HTTP ${response.status}: ${logs.slice(-2500)}`);
  assert.equal(response.status, expected, `${endpoint}: ${JSON.stringify(result)}`); return result;
}
async function waitFor(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 50)); }
  const migrated = db && (await db.query("SELECT to_regclass('team_notification_recipients') IS NOT NULL AS ready")).rows[0].ready;
  const states = migrated ? (await db.query('SELECT email_status,email_reason,attempts FROM team_notification_recipients')).rows : [];
  assert.fail(`Timed out waiting for local notification worker: ${JSON.stringify(states)}; captured=${messages.length}; logs=${logs.slice(-900)}`);
}
function draft(recipientIds = [ids.reserve001], overrides = {}) {
  return { title: `隔离通知 ${randomUUID().slice(0, 8)}`, body: '只用于本地隔离验收，不发送真实邮件。', recipientIds, ...overrides };
}
async function send(input, actor = 'command001') {
  const preview = await request('/notifications/preview', actor, 'POST', input);
  const body = { ...input, requestId: randomUUID(), previewHash: preview.previewHash };
  return { ...(await request('/notifications', actor, 'POST', body)), body, preview };
}
function imageDraft(input, images) {
  const body = new FormData();
  body.set('draft', JSON.stringify(input));
  for (const { filename, contentType, bytes } of images) body.append('images', new Blob([bytes], { type: contentType }), filename);
  return body;
}
function mimeParts(raw) {
  const separator = raw.indexOf('\r\n\r\n');
  const headers = Object.fromEntries(raw.slice(0, separator).replace(/\r\n[ \t]+/g, ' ').split('\r\n').map((line) => {
    const colon = line.indexOf(':');
    return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
  }));
  const body = raw.slice(separator + 4);
  const type = headers['content-type'].split(';', 1)[0];
  if (type.startsWith('multipart/')) {
    const boundary = /\bboundary=(?:"([^"]+)"|([^;\s]+))/.exec(headers['content-type']);
    return `\r\n${body}`.split(`\r\n--${boundary[1] ?? boundary[2]}`).slice(1, -1).flatMap((part) => mimeParts(part.slice(2)));
  }
  const encoding = headers['content-transfer-encoding'];
  let bytes;
  if (encoding === 'base64') bytes = Buffer.from(body, 'base64');
  else if (encoding === 'quoted-printable') {
    const decoded = body.replace(/=\r\n/g, '').replace(/=([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    bytes = Buffer.from(decoded, 'latin1');
  } else bytes = Buffer.from(body);
  return [{ type, headers, bytes }];
}
async function emailState(id, user = 'reserve001') { return (await db.query('SELECT * FROM team_notification_recipients WHERE notification_id=$1 AND user_id=$2', [id, ids[user]])).rows[0]; }
async function withWorkerPaused(run) {
  const c = await db.connect(); await c.query('BEGIN');
  try { await c.query("SELECT pg_advisory_xact_lock(hashtext('notification-mail-worker'))"); return await run(); }
  finally { await c.query('COMMIT'); c.release(); }
}
before(async () => {
  smtp = createServer((socket) => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    socket.write('220 loopback-smtp\r\n'); let buffer = '', collecting = false, lines = [], recipients = [];
    socket.on('data', (data) => {
      buffer += data.toString(); let pos;
      while ((pos = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, pos); buffer = buffer.slice(pos + 2);
        if (collecting) {
          if (line !== '.') { lines.push(line); continue; }
          collecting = false; messages.push({ recipients: [...recipients], raw: lines.join('\r\n') });
          if (recipients.some((r) => mailModes.get(r) === 'drop')) socket.destroy(); else socket.write('250 accepted\r\n');
        } else if (/^EHLO/.test(line)) socket.write('250-loopback\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH/.test(line)) socket.write('235 authenticated\r\n');
        else if (/^MAIL FROM/.test(line)) { recipients = []; socket.write('250 sender\r\n'); }
        else if (/^RCPT TO/.test(line)) {
          const address = line.match(/<([^>]+)>/)[1]; recipients.push(address);
          socket.write(mailModes.get(address) === 'reject' ? '550 rejected\r\n' : '250 recipient\r\n');
        } else if (line === 'DATA') { collecting = true; lines = []; socket.write('354 continue\r\n'); }
        else if (line === 'QUIT') { socket.end('221 bye\r\n'); }
        else socket.write('250 ok\r\n');
      }
    });
  }); smtp.listen(0, '127.0.0.1'); await once(smtp, 'listening');
  await owner.query(`CREATE DATABASE "${databaseName}"`); created = true; db = new Pool({ ...connection, database: databaseName });
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening'); const port = probe.address().port; await new Promise((r) => probe.close(r));
  base = `http://127.0.0.1:${port}/api`;
  server = spawn(process.execPath, ['dist/main.js'], { cwd: apiDirectory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo', DATABASE_URL: `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`,
    JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port),
    MAIL_ENABLED: 'true', MAIL_HOST: '127.0.0.1', MAIL_PORT: String(smtp.address().port), MAIL_USER: 'sender@example.test', MAIL_AUTH_CODE: 'loopback-test-only', MAIL_TEST_INSECURE: 'true', MAIL_INTERVAL_MS: '50', MAIL_DAILY_LIMIT: '200', MAIL_PUBLIC_URL: 'http://localhost:5173',
  } });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (b) => { logs = (logs + b).slice(-10000); });
  await waitFor(async () => { if (server.exitCode !== null) throw new Error(logs); try { return (await request('/health')).status === 'ok'; } catch { return false; } }, 30000);
  for (const username of ['command001', 'reserve001', 'captain001', 'saber001', 'logistics001', 'logisticslead001', 'publicity001', 'visitor001']) {
    tokens[username] = (await request('/auth/login', '', 'POST', { username, password: 'DemoOnly-1234' })).accessToken;
    ids[username] = (await db.query('SELECT id FROM users WHERE username=$1', [username])).rows[0].id;
  }
  await db.query("UPDATE users SET email=username||'@example.test' WHERE username=ANY($1)", [Object.keys(ids)]);
});
after(async () => {
  if (server && server.exitCode === null && !server.signalCode) { const exited = once(server, 'exit'); server.kill(); await exited; }
  for (const s of sockets) s.destroy();
  if (smtp) await new Promise((r) => smtp.close(r));
  if (db) await db.end();
  if (created) { assert.match(databaseName, /^flag_notifications_test_\d+_[a-f0-9]{6}$/); await owner.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`); }
  await owner.end();
});

test('权限与预览：普通成员不能任意群发，分队长只能选择本分队，参观者不能发送', async () => {
  const admin = await request('/notifications/context'); assert.ok(admin.canCompose && admin.members.some((m) => m.id === ids.reserve001));
  assert.equal(admin.members.find((m) => m.id === ids.reserve001).email, 're***@example.test');
  assert.equal((await request('/notifications/context', 'reserve001')).canCompose, false);
  const captain = await request('/notifications/context', 'captain001'); assert.ok(captain.members.some((m) => m.id === ids.reserve001));
  await request('/notifications/preview', 'captain001', 'POST', draft([ids.logistics001]), 403);
  await request('/notifications/preview', 'reserve001', 'POST', draft([ids.logistics001]), 403);
  await request('/notifications/preview', 'visitor001', 'POST', draft(), 403);
  await request('/notifications/preview', 'command001', 'POST', draft([], { title: '  ' }), 400);
  await request('/notifications/preview', 'command001', 'POST', draft(undefined, { title: '标题\r\nBcc: other@example.test' }), 400);
  await request('/notifications?page=0', 'command001', 'GET', undefined, 400);
});

test('预览后邮箱变化必须重新预览；相同发送编号的并发重试只发布一条通知', async () => {
  const input = draft(); const p = await request('/notifications/preview', 'command001', 'POST', input);
  await db.query("UPDATE users SET email='changed@example.test' WHERE id=$1", [ids.reserve001]);
  await request('/notifications', 'command001', 'POST', { ...input, requestId: randomUUID(), previewHash: p.previewHash }, 409);
  await db.query("UPDATE users SET email='reserve001@example.test' WHERE id=$1", [ids.reserve001]);
  const body = { ...input, requestId: randomUUID(), previewHash: p.previewHash };
  const [a, b] = await Promise.all([request('/notifications', 'command001', 'POST', body), request('/notifications', 'command001', 'POST', body)]);
  assert.equal(a.id, b.id); assert.notEqual(a.duplicate, b.duplicate);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM team_notifications WHERE request_id=$1', [body.requestId])).rows[0].n, 1);
  await request('/notifications', 'command001', 'POST', { ...body, title: '不同内容' }, 409);
});

test('默认直接发送邮件，旧渠道开关不能回退站内通知或启用紧急模式，发送记录仅本人可见', async () => {
  const n = await send(draft([ids.reserve001, ids.captain001], { email: false, urgent: true }));
  assert.equal((await request('/notifications/' + n.id, 'logistics001', 'GET', undefined, 404)).statusCode, 404);
  await request('/notifications/' + n.id, 'reserve001', 'GET', undefined, 404);
  const row = (await db.query('SELECT urgent,email_requested FROM team_notifications WHERE id=$1', [n.id])).rows[0];
  assert.equal(row.urgent, false); assert.equal(row.email_requested, true);
  assert.equal((await request('/inbox', 'reserve001')).items.some((i) => i.entityId === n.id), false);
  assert.equal((await request('/notifications?box=received', 'reserve001')).items.length, 0);
  assert.ok((await request('/notifications')).items.some((i) => i.id === n.id));
  await request(`/notifications/${n.id}/acknowledge`, 'reserve001', 'POST', undefined, 410);
  await waitFor(async () => (await emailState(n.id)).email_status === 'SUBMITTED');
  assert.equal((await emailState(n.id)).acknowledged_at, null);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM notification_reads WHERE item_key=$1", [`team-notice:${n.id}`])).rows[0].n, 0);
});

test('SMTP 每人单独发送，缺少邮箱只跳过邮件，服务器接受不写作已知悉', async () => {
  await db.query('UPDATE users SET email=NULL WHERE id=$1', [ids.publicity001]);
  const n = await send(draft([ids.reserve001, ids.captain001, ids.publicity001], { email: true }));
  await waitFor(async () => (await emailState(n.id)).email_status === 'SUBMITTED');
  await waitFor(async () => (await emailState(n.id, 'captain001')).email_status === 'SUBMITTED');
  assert.equal((await emailState(n.id, 'publicity001')).email_status, 'SKIPPED');
  const captured = messages.filter((m) => m.raw.includes(n.id)); assert.equal(captured.length, 2);
  assert.equal(n.preview.emailPreview.fromName, '国旗护卫队');
  assert.equal(n.preview.emailPreview.fromAddress, 'sender@example.test');
  assert.equal(n.preview.emailPreview.subject, `【国旗队·队务通知】${n.preview.title}`);
  for (const m of captured) {
    assert.equal(m.recipients.length, 1); assert.doesNotMatch(m.raw, /^Cc:|^Bcc:/mi);
    const parts = m.raw.split('\r\n\r\n');
    const text = /Content-Transfer-Encoding: base64/i.test(parts[0]) ? Buffer.from(parts.slice(1).join('\r\n\r\n'), 'base64').toString('utf8') : parts.slice(1).join('\r\n\r\n');
    assert.match(text, /相关工作可登录队务平台办理/); assert.doesNotMatch(text, /确认知悉|\/notifications\?id=/);
    assert.equal(text.replace(/\r\n/g, '\n').trimEnd(), n.preview.emailPreview.text.trimEnd());
  }
  assert.equal((await emailState(n.id)).acknowledged_at, null);
});

test('图片预览绑定实际字节，SMTP 内嵌原图并保留纯文本，发送记录图片仅发件人可读', async () => {
  const images = [
    { filename: 'route.gif', contentType: 'image/gif', bytes: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64') },
    { filename: '集合地点.png', contentType: 'image/png', bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64') },
  ];
  const input = draft(undefined, { body: '请查看以下集合地点。\n<b>训练提示</b>' });
  const preview = await request('/notifications/preview', 'command001', 'POST', imageDraft(input, images));
  const metadata = images.map(({ filename, contentType, bytes }, index) => ({ position: index + 1, filename, contentType, size: bytes.length }));
  assert.deepEqual(preview.images, metadata);
  const submit = { ...input, requestId: randomUUID(), previewHash: preview.previewHash };

  const changedGif = Buffer.from(images[0].bytes);
  changedGif[13] = 255; // Change the GIF palette without changing the filename, format or length.
  const changed = [{ ...images[0], bytes: changedGif }, images[1]];
  await request('/notifications', 'command001', 'POST', imageDraft(submit, changed), 409);
  const sent = await request('/notifications', 'command001', 'POST', imageDraft(submit, images));
  const duplicate = await request('/notifications', 'command001', 'POST', imageDraft(submit, images));
  assert.equal(duplicate.id, sent.id);
  assert.equal(duplicate.duplicate, true);
  await request('/notifications', 'command001', 'POST', imageDraft(submit, changed), 409);

  await waitFor(async () => (await emailState(sent.id)).email_status === 'SUBMITTED');
  const captured = messages.filter((message) => message.raw.includes(sent.id));
  assert.equal(captured.length, 1);
  assert.match(captured[0].raw, /^Content-Type: multipart\/related\b/im);
  const parts = mimeParts(captured[0].raw);
  const plain = parts.find(({ type }) => type === 'text/plain').bytes.toString('utf8');
  const html = parts.find(({ type }) => type === 'text/html').bytes.toString('utf8');
  const fallback = `图片：${images.map(({ filename }) => filename).join('、')}`;
  assert.equal(plain.replace(/\r\n/g, '\n').trimEnd(), `${preview.emailPreview.text}\n\n${fallback}`);
  assert.match(html, /&lt;b&gt;训练提示&lt;\/b&gt;/);
  const cids = [...html.matchAll(/<img\b[^>]*\bsrc="cid:([^"]+)"/gi)].map((match) => match[1]);
  assert.equal(cids.length, images.length);
  assert.equal(new Set(cids).size, images.length);
  for (const [index, image] of images.entries()) {
    const attachment = parts.find(({ headers }) => headers['content-id'] === `<${cids[index]}>`);
    assert.ok(attachment);
    assert.equal(attachment.type, image.contentType);
    assert.match(attachment.headers['content-disposition'], /^inline\b/i);
    assert.deepEqual(attachment.bytes, image.bytes);
  }

  const detailPath = `/notifications/${sent.id}`;
  assert.deepEqual((await request(detailPath)).images, metadata);
  const imageUrl = `${base}${detailPath}/images/1`;
  const imageResponse = await fetch(imageUrl, { headers: { Authorization: `Bearer ${tokens.command001}` } });
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get('content-type'), 'image/gif');
  assert.match(imageResponse.headers.get('cache-control'), /\bno-store\b/);
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), images[0].bytes);
  await request(`${detailPath}/images/1`, 'reserve001', 'GET', undefined, 404);
  await request(`${detailPath}/images/1`, '', 'GET', undefined, 401);
});

test('拒绝把非图片内容以图片格式上传', async () => {
  const fake = { filename: 'not-a-picture.png', contentType: 'image/png', bytes: Buffer.from('This is not a PNG.') };
  await request('/notifications/preview', 'command001', 'POST', imageDraft(draft(), [fake]), 400);
});

test('全部收件人缺少有效邮箱时拒绝预览和提交，不产生通知或邮件任务', async () => {
  const count = (await db.query('SELECT COUNT(*)::int AS n FROM team_notifications')).rows[0].n;
  const input = draft([ids.publicity001], { email: false });
  await request('/notifications/preview', 'command001', 'POST', input, 400);
  await request('/notifications', 'command001', 'POST', { ...input, requestId: randomUUID(), previewHash: '0'.repeat(64) }, 400);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM team_notifications')).rows[0].n, count);
});

test('未启用 SMTP 时，即使旧客户端请求仅站内通知也返回 503，且不写入任务', async () => {
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  const disabled = spawn(process.execPath, ['dist/main.js'], { cwd: apiDirectory, windowsHide: true, stdio: 'ignore', env: {
    ...process.env, NODE_ENV: 'test', DATABASE_INIT_MODE: 'demo',
    DATABASE_URL: `postgresql://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@127.0.0.1:5432/${databaseName}`,
    JWT_SECRET: randomBytes(32).toString('hex'), API_HOST: '127.0.0.1', API_PORT: String(port), WEB_ORIGIN: 'http://localhost:5173',
    MAIL_ENABLED: 'false', MAIL_TEST_INSECURE: 'false', MAIL_HOST: 'smtp.qq.com', MAIL_PORT: '465', MAIL_AUTH_CODE: '',
  } });
  try {
    const disabledBase = `http://127.0.0.1:${port}/api`;
    await waitFor(async () => { try { return (await fetch(disabledBase + '/health')).ok; } catch { return false; } }, 30000);
    const login = await (await fetch(disabledBase + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'command001', password: 'DemoOnly-1234' }) })).json();
    assert.ok(login.accessToken);
    const count = (await db.query('SELECT COUNT(*)::int AS n FROM team_notifications')).rows[0].n;
    for (const endpoint of ['/notifications/preview', '/notifications']) {
      const response = await fetch(disabledBase + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.accessToken}` },
        body: JSON.stringify({ ...draft([ids.command001], { email: false }), ...(endpoint.endsWith('/preview') ? {} : { requestId: randomUUID(), previewHash: '0'.repeat(64) }) }) });
      assert.equal(response.status, 503);
      assert.match((await response.json()).message, /邮件服务尚未启用/);
    }
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM team_notifications')).rows[0].n, count);
  } finally {
    if (disabled.exitCode === null && !disabled.signalCode) { const exited = once(disabled, 'exit'); disabled.kill(); await exited; }
  }
});

test('队员可催办自己的请假，后端决定收件人并执行跨发送人的 24 小时冷却', async () => {
  const leave = (await db.query("SELECT id FROM leave_requests WHERE user_id=$1 AND status='PENDING' LIMIT 1", [ids.reserve001])).rows[0];
  assert.ok(leave);
  const input = { sourceType: 'LEAVE', sourceId: leave.id, urgent: true, email: false };
  const n = await send(input, 'reserve001'); assert.ok(n.preview.recipients.some((r) => r.id === ids.captain001));
  await request('/notifications/preview', 'reserve001', 'POST', { ...input, recipientIds: [ids.logistics001] }, 400);
  const p = await request('/notifications/preview', 'command001', 'POST', input); assert.ok(p.coolingUntil);
  await request('/notifications', 'command001', 'POST', { ...input, requestId: randomUUID(), previewHash: p.previewHash }, 409);
  await request('/notifications/preview', 'logistics001', 'POST', input, 403);
});

test('同人同日的多场请假提供各自日期、场次及类型摘要，保留范围与隐私限制', async () => {
  const first = await sessionFixture({ task: false, group: true, offset: 10 });
  const second = await sessionFixture({ task: false, group: true, offset: 10 });
  const firstLeave = await sessionLeave(first, 'reserve001', 'PENDING');
  const secondLeave = await sessionLeave(second, 'reserve001', 'PENDING');
  await db.query("UPDATE leave_requests SET leave_type='SICK' WHERE id=$1", [secondLeave]);
  await db.query('UPDATE training_sessions SET scheduled_at=$2 WHERE id=$1', [second.id, `${second.date}T18:30:00+08:00`]);
  const items = await request('/notifications/remindable', 'reserve001');
  const a = items.find((item) => item.id === firstLeave), b = items.find((item) => item.id === secondLeave);
  assert.ok(a && b); assert.equal(a.details.ownerName, b.details.ownerName);
  assert.equal(a.details.date, first.date); assert.equal(b.details.date, second.date);
  assert.equal(a.details.name, first.name); assert.equal(b.details.name, second.name);
  assert.equal(a.details.trainingPeriod, 'SPECIAL'); assert.equal(a.details.leaveType, 'PRIVATE'); assert.equal(b.details.leaveType, 'SICK');
  assert.notEqual(a.details.scheduledAt, b.details.scheduledAt);
  assert.equal(a.details.status, 'PENDING'); assert.ok(a.details.createdAt);
  assert.doesNotMatch(JSON.stringify([a, b]), /隔离提醒核验|email|reviewNote|"reason"/);
  const unrelated = await request('/notifications/remindable', 'publicity001');
  assert.equal(unrelated.some((item) => [firstLeave, secondLeave].includes(item.id)), false);
  await request('/notifications/remindable', 'visitor001', 'GET', undefined, 403);
  await db.query("UPDATE training_sessions SET status='CANCELLED' WHERE id=$1", [first.id]);
  assert.equal((await request('/notifications/remindable', 'reserve001')).some((item) => item.id === firstLeave), false);
  // Later worker tests pick a pending fixture; keep this test's cancelled
  // session and its second comparison record out of that shared fixture pool.
  await db.query("UPDATE leave_requests SET status='CANCELLED' WHERE id=ANY($1::uuid[])", [[firstLeave, secondLeave]]);
});

test('借用审批、待出库、归还审批与物资催还均按当前岗位确定接收人', async () => {
  const variantId = (await db.query(`SELECT v.id FROM asset_variants v JOIN asset_categories c ON c.id=v.category_id
    WHERE c.overview_group='礼服' AND c.allow_partial_return=TRUE AND v.available_quantity>=3 LIMIT 1`)).rows[0].id;
  const borrowing = await request('/assets/loan-requests', 'reserve001', 'POST', { purpose: '本地催办验收', items: [{ variantId, quantity: 1 }] });
  const input = { sourceType: 'UNIFORM_REQUEST', sourceId: borrowing.id, urgent: false, email: false };
  const pending = await request('/notifications/preview', 'reserve001', 'POST', input);
  assert.ok(pending.recipients.some((m) => m.id === ids.logistics001));
  const selection = (await request('/notifications/remindable', 'reserve001')).find((item) => item.id === borrowing.id);
  assert.equal(selection.details.status, 'PENDING'); assert.equal(selection.details.purpose, '本地催办验收'); assert.match(selection.details.items, /×1/);
  await db.query("UPDATE asset_loan_requests SET status='APPROVED' WHERE id=$1", [borrowing.id]);
  assert.equal((await request('/notifications/remindable', 'reserve001')).find((item) => item.id === borrowing.id).details.status, 'APPROVED');
  const dispatch = await request('/notifications/preview', 'reserve001', 'POST', input);
  assert.ok(dispatch.recipients.some((m) => m.id === ids.logisticslead001));
  assert.equal(dispatch.recipients.some((m) => m.id === ids.logistics001), false);
  const loan = await request('/assets/loans', 'command001', 'POST', { borrowerUsername: 'reserve001', purpose: '催还与归还审批隔离验收', items: [{ variantId, quantity: 1 }] });
  const recall = await request('/notifications/preview', 'logisticslead001', 'POST', { ...input, sourceType: 'LOAN', sourceId: loan.id });
  assert.deepEqual(recall.recipients.map((m) => m.id), [ids.reserve001]);
  await request('/notifications/preview', 'reserve001', 'POST', { ...input, sourceType: 'LOAN', sourceId: loan.id }, 403);
  const returning = await request(`/assets/loans/${loan.id}/return-requests`, 'reserve001', 'POST', { items: [{ variantId, quantity: 1 }] });
  const review = await request('/notifications/preview', 'reserve001', 'POST', { ...input, sourceType: 'RETURN_REQUEST', sourceId: returning.id });
  assert.ok(review.recipients.some((m) => m.id === ids.logistics001));
  await db.query("UPDATE asset_loan_return_requests SET status='APPROVED' WHERE id=$1", [returning.id]);
  const restock = await request('/notifications/preview', 'reserve001', 'POST', { ...input, sourceType: 'RETURN_REQUEST', sourceId: returning.id });
  assert.ok(restock.recipients.some((m) => m.id === ids.logisticslead001));
  assert.equal(restock.recipients.some((m) => m.id === ids.logistics001), false);
});

test('邮件出队前检查邮箱和人员，历史知悉标记不再抑制邮件投递', async () => {
  const results = [];
  await withWorkerPaused(async () => {
    for (const user of ['reserve001', 'captain001', 'logistics001']) results.push({ user, ...(await send(draft([ids[user]], { email: true }))) });
    await db.query("UPDATE users SET email='new@example.test' WHERE id=$1", [ids.reserve001]);
    await db.query('UPDATE users SET is_active=FALSE WHERE id=$1', [ids.captain001]);
    await db.query('UPDATE team_notification_recipients SET acknowledged_at=NOW() WHERE notification_id=$1', [results[2].id]);
  });
  for (const n of results.slice(0, 2)) await waitFor(async () => (await emailState(n.id, n.user)).email_status === 'SKIPPED');
  assert.deepEqual(await Promise.all(results.slice(0, 2).map(async (n) => (await emailState(n.id, n.user)).email_reason)), ['EMAIL_CHANGED', 'RECIPIENT_INACTIVE']);
  for (const n of results.slice(0, 2)) assert.equal(messages.some((m) => m.raw.includes(n.id)), false);
  await waitFor(async () => (await emailState(results[2].id, results[2].user)).email_status === 'SUBMITTED');
  await db.query("UPDATE users SET email='reserve001@example.test' WHERE id=$1", [ids.reserve001]);
  await db.query('UPDATE users SET is_active=TRUE WHERE id=$1', [ids.captain001]);
});

test('SMTP 明确拒绝可以冷却后重试，DATA 后断线标记不确定且不自动重发', async () => {
  // Avoid the deliberate per-sender 10-batch/hour limit in these independent cases.
  await db.query("UPDATE team_notifications SET created_at=NOW()-INTERVAL '2 hours'");
  mailModes.set('reserve001@example.test', 'reject');
  const rejected = await send(draft(undefined, { email: true }));
  await waitFor(async () => (await emailState(rejected.id)).email_status === 'FAILED');
  await request(`/notifications/${rejected.id}/retry`, 'command001', 'POST', undefined, 400);
  mailModes.delete('reserve001@example.test');
  await db.query("UPDATE team_notification_recipients SET updated_at=NOW()-INTERVAL '2 minutes' WHERE notification_id=$1", [rejected.id]);
  await request(`/notifications/${rejected.id}/retry`, 'command001', 'POST');
  await waitFor(async () => (await emailState(rejected.id)).email_status === 'SUBMITTED');
  mailModes.set('reserve001@example.test', 'drop');
  const uncertain = await send(draft(undefined, { email: true }));
  await waitFor(async () => (await emailState(uncertain.id)).email_status === 'UNKNOWN');
  mailModes.delete('reserve001@example.test');
  await request(`/notifications/${uncertain.id}/retry`, 'command001', 'POST', undefined, 400);
  assert.equal((await emailState(uncertain.id)).attempts, 1);
  assert.equal(messages.filter((m) => m.raw.includes(uncertain.id)).length, 1);
});

test('已处理事项及已撤销的管理范围不会继续发邮件', async () => {
  await db.query("UPDATE team_notifications SET created_at=NOW()-INTERVAL '25 hours'");
  const leave = (await db.query("SELECT id FROM leave_requests WHERE user_id=$1 AND status='PENDING' LIMIT 1", [ids.reserve001])).rows[0];
  let reminder, scoped;
  await withWorkerPaused(async () => {
    reminder = await send({ sourceType: 'LEAVE', sourceId: leave.id, urgent: false, email: true }, 'reserve001');
    await db.query("UPDATE leave_requests SET status='APPROVED' WHERE id=$1", [leave.id]);
    scoped = await send(draft(undefined, { email: true }), 'captain001');
    await db.query('UPDATE training_squad_captains SET ended_at=NOW() WHERE user_id=$1 AND ended_at IS NULL', [ids.captain001]);
  });
  await waitFor(async () => (await emailState(scoped.id)).email_status === 'SKIPPED');
  assert.equal((await emailState(scoped.id)).email_reason, 'SCOPE_CHANGED');
  for (const recipient of reminder.preview.recipients) await waitFor(async () => {
    const row = (await db.query('SELECT email_status,email_reason FROM team_notification_recipients WHERE notification_id=$1 AND user_id=$2', [reminder.id, recipient.id])).rows[0];
    return row.email_status === 'SKIPPED' && row.email_reason === 'SOURCE_RESOLVED';
  });
  assert.equal(messages.some((m) => m.raw.includes(reminder.id) || m.raw.includes(scoped.id)), false);
});

test('过期发送租约进入不确定状态；每日配额包含失败尝试，达到上限保留队列', async () => {
  let n;
  await withWorkerPaused(async () => {
    n = await send(draft(undefined, { email: true }));
    await db.query("UPDATE team_notification_recipients SET email_status='SENDING',updated_at=NOW()-INTERVAL '11 minutes' WHERE notification_id=$1", [n.id]);
    await db.query("INSERT INTO notification_email_attempts(notification_id,user_id,started_at) VALUES($1,$2,NOW()-INTERVAL '11 minutes')", [n.id, ids.reserve001]);
  });
  await waitFor(async () => (await emailState(n.id)).email_status === 'UNKNOWN');
  assert.equal((await db.query('SELECT outcome FROM notification_email_attempts WHERE notification_id=$1', [n.id])).rows[0].outcome, 'UNKNOWN');
  await withWorkerPaused(async () => {
    await db.query("INSERT INTO notification_email_attempts(notification_id,user_id,outcome) SELECT $1,$2,'FAILED' FROM generate_series(1,200)", [n.id, ids.reserve001]);
    n = await send(draft(undefined, { email: true }));
  });
  await new Promise((r) => setTimeout(r, 300)); assert.equal((await emailState(n.id)).email_status, 'QUEUED');
  assert.equal(messages.some((m) => m.raw.includes(n.id)), false);
});

async function sessionFixture({ task = true, offset = 2, participants = ['reserve001', 'captain001'], group = false } = {}) {
  const { semesterId, date } = (await db.query(`SELECT id AS "semesterId",
    TO_CHAR((NOW() AT TIME ZONE 'Asia/Shanghai')::date+$1::int,'YYYY-MM-DD') AS date FROM semesters WHERE is_active`, [offset])).rows[0];
  const name = `隔离场次 ${randomUUID().slice(0, 8)}`;
  const groupId = group ? (await db.query('INSERT INTO competition_groups(semester_id,name,created_by) VALUES($1,$2,$3) RETURNING id',
    [semesterId, name, ids.command001])).rows[0].id : null;
  const id = (await db.query(`INSERT INTO training_sessions(semester_id,name,session_type,session_date,training_period,
    scheduled_at,location,created_by,task_size,task_rule_snapshot,target_group_id,target_group_name,task_notes)
    VALUES($1,$2,$3,$4,$5,$6,'测试操场',$7,$8,$9::jsonb,$10,$11,$12) RETURNING id`,
  [semesterId, name, task ? 'TASK' : 'TRAINING', date, task ? 'TASK' : 'SPECIAL', `${date}T06:20:00+08:00`, ids.command001,
    task ? 'SMALL' : null, task ? JSON.stringify({ version: 'test', points: 1 }) : null, groupId, groupId ? name : null, task ? '核对集合安排' : ''])).rows[0].id;
  if (task || group) for (const user of participants) {
    await db.query('INSERT INTO training_session_participants(session_id,user_id) VALUES($1,$2)', [id, ids[user]]);
    if (group) await db.query('INSERT INTO competition_group_members(group_id,user_id,added_by) VALUES($1,$2,$3)', [groupId, ids[user], ids.command001]);
  }
  return { id, semesterId, date, name, groupId, draft: { sourceType: 'SESSION', sourceId: id } };
}
async function sessionLeave(session, user, status = 'APPROVED', legacy = false) {
  return (await db.query(`INSERT INTO leave_requests(user_id,semester_id,approver_id,leave_type,training_date,
    training_period,reason,status,training_session_id) VALUES($1,$2,$3,'PRIVATE',$4,'SPECIAL','隔离提醒核验',$5,$6) RETURNING id`,
  [ids[user], session.semesterId, ids.command001, session.date, status, legacy ? null : session.id])).rows[0].id;
}
async function sessionRecord(session, user, status) {
  await db.query(`INSERT INTO attendance_records(session_id,user_id,status,recorded_by) VALUES($1,$2,$3,$4)
    ON CONFLICT(session_id,user_id) DO UPDATE SET status=EXCLUDED.status`, [session.id, ids[user], status, ids.command001]);
}

test('场次提醒沿用发布权限，普通发布者可提醒自身群发范围以外的任务参加人员', async () => {
  // The preceding quota test deliberately exhausted the budget in this disposable database.
  await db.query("UPDATE notification_email_attempts SET started_at=NOW()-INTERVAL '2 days'");
  await db.query("UPDATE team_notifications SET created_at=NOW()-INTERVAL '25 hours'");
  await db.query("UPDATE users SET email=username||'@example.test' WHERE username=ANY($1)", [Object.keys(ids)]);
  await db.query(`INSERT INTO user_capability_overrides(user_id,capability_code,effect,scope_type,granted_by)
    VALUES($1,'attendance.manage','ALLOW','GLOBAL',$2)`, [ids.publicity001, ids.command001]);
  const context = await request('/notifications/context', 'publicity001');
  assert.equal(context.canCompose, false); assert.equal(context.canNotifySessions, true);
  const fixture = await sessionFixture({ offset: 16 });
  const published = await request('/attendance/sessions', 'publicity001', 'POST', {
    name: '发布后提醒 ' + randomUUID().slice(0, 8), sessionType: 'TASK', sessionDate: fixture.date,
    scheduledTime: '22:45', taskSize: 'SMALL', participantIds: [ids.reserve001, ids.captain001], location: '北操场', taskNotes: '携带任务物资',
  });
  const input = { sourceType: 'SESSION', sourceId: published.id };
  const preview = await request('/notifications/preview', 'publicity001', 'POST', { ...input, title: '客户端不能替换场次内容', body: '不能伪造集合安排' });
  assert.deepEqual(preview.recipients.map(m => m.id).sort(), [ids.reserve001, ids.captain001].sort());
  assert.match(preview.body, /22:45|北操场|携带任务物资/); assert.doesNotMatch(preview.body, /伪造/);
  assert.equal((await request(`/notifications/remindable?sessionId=${published.id}`, 'publicity001'))[0].id, published.id);
  await request('/notifications/preview', 'reserve001', 'POST', input, 403);
  await request('/notifications/preview', 'visitor001', 'POST', input, 403);
  await request('/notifications/preview', 'publicity001', 'POST', { ...input, recipientIds: [ids.logistics001] }, 400);
});

test('训练提醒按考勤名单排除批准请假、三种登记请假及无效邮箱，待审批请假仍纳入', async () => {
  const fixture = await sessionFixture({ task: false, offset: 3 });
  await sessionLeave(fixture, 'reserve001');
  await sessionLeave(fixture, 'logisticslead001', 'PENDING');
  await sessionRecord(fixture, 'captain001', 'LEAVE_PERSONAL');
  await sessionRecord(fixture, 'logistics001', 'LEAVE_SICK');
  await sessionRecord(fixture, 'saber001', 'LEAVE_APPROVED');
  await db.query('UPDATE users SET email=NULL WHERE id=$1', [ids.publicity001]);
  const roster = await request('/attendance/sessions/' + fixture.id);
  const preview = await request('/notifications/preview', 'command001', 'POST', fixture.draft);
  const contacts = await request('/notifications/context');
  const validEmails = new Set(contacts.members.filter(m => m.hasEmail).map(m => m.id));
  const expected = roster.members.filter(m => !m.hasApprovedLeave && !m.attendanceStatus.startsWith('LEAVE_') && validEmails.has(m.id)).map(m => m.id).sort();
  assert.deepEqual(preview.recipients.map(m => m.id).sort(), expected);
  assert.ok(preview.recipients.some(m => m.id === ids.logisticslead001));
  assert.equal(preview.sessionSummary.approvedLeaveCount, 1);
  assert.equal(preview.sessionSummary.recordedLeaveCount, 3);
  assert.equal(preview.sessionSummary.missingEmailCount, roster.members.filter(m => !m.hasApprovedLeave && !m.attendanceStatus.startsWith('LEAVE_') && !validEmails.has(m.id)).length);
  assert.ok(preview.sessionSummary.missingEmailCount >= 1);
  assert.equal(preview.sessionSummary.recipientCount, preview.emailCount);
  assert.equal(preview.sessionSummary.totalParticipants, preview.emailCount + 4 + preview.sessionSummary.missingEmailCount);
  await db.query("UPDATE users SET email='publicity001@example.test' WHERE id=$1", [ids.publicity001]);
});

test('已绑定其他场次的请假不误排除，旧按日请假仅排除相应训练而不排除同日任务', async () => {
  const original = await sessionFixture({ task: false, offset: 4 });
  const other = await sessionFixture({ task: false, offset: 4 });
  await sessionLeave(other, 'reserve001');
  const preview = await request('/notifications/preview', 'command001', 'POST', original.draft);
  assert.ok(preview.recipients.some(m => m.id === ids.reserve001));
  const legacy = await sessionFixture({ task: false, offset: 5 });
  await sessionLeave(legacy, 'reserve001', 'APPROVED', true);
  assert.equal((await request('/notifications/preview', 'command001', 'POST', legacy.draft)).recipients.some(m => m.id === ids.reserve001), false);
  const task = await sessionFixture({ offset: 5 });
  assert.ok((await request('/notifications/preview', 'command001', 'POST', task.draft)).recipients.some(m => m.id === ids.reserve001));
});

test('备赛训练与任务提醒遵循发布名单快照，后续小组变更不扩大收件范围', async () => {
  const fixture = await sessionFixture({ task: false, group: true, offset: 6 });
  await db.query("UPDATE semester_memberships SET member_type='retained' WHERE user_id=$1 AND semester_id=$2", [ids.captain001, fixture.semesterId]);
  await db.query('DELETE FROM competition_group_members WHERE group_id=$1', [fixture.groupId]);
  await db.query('INSERT INTO competition_group_members(group_id,user_id,added_by) VALUES($1,$2,$3)', [fixture.groupId, ids.logistics001, ids.command001]);
  const preview = await request('/notifications/preview', 'command001', 'POST', fixture.draft);
  assert.deepEqual(preview.recipients.map(m => m.id).sort(), [ids.reserve001, ids.captain001].sort());
  await db.query("UPDATE semester_memberships SET member_type='formal' WHERE user_id=$1 AND semester_id=$2", [ids.captain001, fixture.semesterId]);
  const task = await sessionFixture({ offset: 6, participants: ['logistics001'] });
  assert.deepEqual((await request('/notifications/preview', 'command001', 'POST', task.draft)).recipients.map(m => m.id), [ids.logistics001]);
});

test('个人邮件模板可保存和选择，每个账号只读取和管理自己的模板', async () => {
  const path = '/notifications/templates';
  const input = { name: ' 常用提醒 ', title: ' 队务提醒 ', body: '请核对任务安排。' };
  const saved = await request(path, 'reserve001', 'POST', input);
  assert.equal(saved.name, '常用提醒');
  assert.equal(saved.title, '队务提醒');
  assert.deepEqual(await request(path, 'reserve001'), [saved]);
  assert.deepEqual(await request(path, 'command001'), []);
  await request(path, 'reserve001', 'POST', input, 409);
  await request(path, 'reserve001', 'POST', { ...input, title: '', body: '  ' }, 400);
  await request(path, 'visitor001', 'GET', undefined, 403);
  await request(path + '/' + saved.id, 'command001', 'DELETE', undefined, 404);
  const own = await request(path, 'command001', 'POST', input);
  assert.notEqual(own.id, saved.id);
  await request(path + '/' + saved.id, 'reserve001', 'DELETE');
  assert.deepEqual(await request(path, 'reserve001'), []);
  assert.deepEqual(await request(path, 'command001'), [own]);
});

test('请假与场次安排在预览后变化时必须重新预览，不使用旧收件人和旧安排', async () => {
  const fixture = await sessionFixture({ task: false, group: true, offset: 7 });
  const initial = await request('/notifications/preview', 'command001', 'POST', fixture.draft);
  await sessionLeave(fixture, 'reserve001');
  await request('/notifications', 'command001', 'POST', { ...fixture.draft, requestId: randomUUID(), previewHash: initial.previewHash }, 409);
  const updated = await request('/notifications/preview', 'command001', 'POST', fixture.draft);
  assert.deepEqual(updated.recipients.map(m => m.id), [ids.captain001]);
  await db.query("UPDATE training_sessions SET location='新操场' WHERE id=$1", [fixture.id]);
  await request('/notifications', 'command001', 'POST', { ...fixture.draft, requestId: randomUUID(), previewHash: updated.previewHash }, 409);
  await sessionRecord(fixture, 'captain001', 'LEAVE_SICK');
  await request('/notifications/preview', 'command001', 'POST', fixture.draft, 400);
});

test('排队后获准请假的队员在出队时跳过，其他参加人员收到可访问的个人考勤链接', async () => {
  const fixture = await sessionFixture({ task: false, group: true, offset: 8 });
  let notification;
  await withWorkerPaused(async () => {
    notification = await send(fixture.draft);
    await db.query('UPDATE team_notifications SET session_reminder_key=NULL WHERE id=$1', [notification.id]);
    await sessionLeave(fixture, 'reserve001');
  });
  await waitFor(async () => (await emailState(notification.id)).email_status === 'SKIPPED');
  await waitFor(async () => (await emailState(notification.id, 'captain001')).email_status === 'SUBMITTED');
  assert.equal((await emailState(notification.id)).email_reason, 'PARTICIPATION_EXEMPT');
  const captured = messages.filter(m => m.raw.includes(notification.id)); assert.equal(captured.length, 1);
  const raw = captured[0].raw, parts = raw.split('\r\n\r\n');
  const text = /Content-Transfer-Encoding: base64/i.test(parts[0]) ? Buffer.from(parts.slice(1).join('\r\n\r\n'), 'base64').toString('utf8') : parts.slice(1).join('\r\n\r\n');
  assert.equal((await request('/auth/me','captain001')).user.capabilities.includes('attendance.read.managed'),false);
  assert.ok(text.includes('http://localhost:5173/scoring'));
  assert.equal(text.includes(`/attendance?sessionId=${fixture.id}`),false);
});

test('排队后登记为事假或病假的队员不会收到参训提醒', async () => {
  for (const status of ['LEAVE_PERSONAL', 'LEAVE_SICK']) {
    const fixture = await sessionFixture({ offset: 9, participants: ['reserve001'] }); let notification;
    await withWorkerPaused(async () => { notification = await send(fixture.draft); await sessionRecord(fixture, 'reserve001', status); });
    await waitFor(async () => (await emailState(notification.id)).email_status === 'SKIPPED');
    assert.equal((await emailState(notification.id)).email_reason, 'PARTICIPATION_EXEMPT');
    assert.equal(messages.some(m => m.raw.includes(notification.id)), false);
  }
});

test('排队后修改集合安排会跳过旧邮件，重新预览可发送新安排', async () => {
  const fixture = await sessionFixture({ offset: 10, participants: ['reserve001'] }); let notification;
  const edited = { ...fixture.draft, customTitle: '周末集合提醒', supplement: '请带好个人物品。' };
  await withWorkerPaused(async () => { notification = await send(edited); await db.query("UPDATE training_sessions SET location='新地点' WHERE id=$1", [fixture.id]); });
  await waitFor(async () => (await emailState(notification.id)).email_status === 'SKIPPED');
  assert.equal((await emailState(notification.id)).email_reason, 'SESSION_CHANGED');
  const preview = await request('/notifications/preview', 'command001', 'POST', edited);
  assert.match(preview.body, /新地点/); assert.equal(preview.coolingUntil, null);
  assert.equal(preview.title, edited.customTitle);
  assert.match(preview.body, /补充说明\n请带好个人物品/);
  const updated = await send(edited);
  await waitFor(async () => (await emailState(updated.id)).email_status === 'SUBMITTED');
  const captured = messages.find(m => m.raw.includes(updated.id));
  assert.ok(captured);
  const parts = captured.raw.split('\r\n\r\n');
  const payload = parts.slice(1).join('\r\n\r\n');
  const text = /Content-Transfer-Encoding: base64/i.test(parts[0]) ? Buffer.from(payload, 'base64').toString('utf8') : payload;
  assert.equal(text.replace(/\r\n/g, '\n').trimEnd(), preview.emailPreview.text.trimEnd());
});

test('取消、关闭、封账及日期已过的场次不再提供提醒，排队邮件亦会跳过', async () => {
  for (const state of ['CANCELLED', 'CLOSED', 'PAST', 'FINALIZED']) {
    const fixture = await sessionFixture({ offset: 11, participants: ['reserve001'] }); let notification;
    await withWorkerPaused(async () => {
      notification = await send(fixture.draft);
      if (state === 'PAST') await db.query("UPDATE training_sessions SET session_date=(NOW() AT TIME ZONE 'Asia/Shanghai')::date-1 WHERE id=$1", [fixture.id]);
      else if (state === 'FINALIZED') await db.query("UPDATE training_sessions SET status='CLOSED',finalized_at=NOW() WHERE id=$1", [fixture.id]);
      else await db.query('UPDATE training_sessions SET status=$2 WHERE id=$1', [fixture.id, state]);
    });
    await waitFor(async () => (await emailState(notification.id)).email_status === 'SKIPPED');
    assert.equal((await emailState(notification.id)).email_reason, 'SOURCE_RESOLVED');
    await request('/notifications/preview', 'command001', 'POST', fixture.draft, 400);
    assert.equal((await request('/notifications/remindable')).some(r => r.id === fixture.id), false);
  }
});

test('相同场次相同安排跨发布者避免重复提醒，发送编号重试不重复入队', async () => {
  await db.query("UPDATE team_notifications SET created_at=NOW()-INTERVAL '25 hours'");
  const fixture = await sessionFixture({ offset: 12, participants: ['reserve001'] });
  const notification = await send({ ...fixture.draft, customTitle: '集合提醒', supplement: '请提前做好准备。' });
  assert.equal((await request('/notifications', 'command001', 'POST', notification.body)).id, notification.id);
  const differentText = { ...fixture.draft, customTitle: '请准时集合', supplement: '请核对携带物品。' };
  const preview = await request('/notifications/preview', 'publicity001', 'POST', differentText); assert.ok(preview.coolingUntil);
  await request('/notifications', 'publicity001', 'POST', { ...differentText, previewHash: preview.previewHash, requestId: randomUUID() }, 409);
});

test('发布权限在排队期间被撤销时停止邮件投递', async () => {
  const fixture = await sessionFixture({ offset: 13, participants: ['reserve001'] }); let notification;
  await withWorkerPaused(async () => {
    notification = await send(fixture.draft, 'publicity001');
    await db.query("UPDATE user_capability_overrides SET revoked_at=NOW() WHERE user_id=$1 AND capability_code='attendance.manage'", [ids.publicity001]);
  });
  await waitFor(async () => (await emailState(notification.id)).email_status === 'SKIPPED');
  assert.equal((await emailState(notification.id)).email_reason, 'SOURCE_RESOLVED');
});

test('场次邮件按收件人读取权限链接个人考勤或对应管理场次', async () => {
  const fixture=await sessionFixture({offset:14,participants:['reserve001','command001']});
  const notification=await send(fixture.draft);
  assert.equal(notification.preview.emailPreview.personalizedLinks, true);
  for(const user of ['reserve001','command001'])await waitFor(async()=>(await emailState(notification.id,user)).email_status==='SUBMITTED');
  for(const [user,link] of [['reserve001','http://localhost:5173/scoring'],['command001',`http://localhost:5173/attendance?sessionId=${fixture.id}`]]){
    const captured=messages.find(m=>m.raw.includes(notification.id)&&m.recipients.includes(`${user}@example.test`));assert.ok(captured);
    const parts=captured.raw.split('\r\n\r\n');
    const text=/Content-Transfer-Encoding: base64/i.test(parts[0])?Buffer.from(parts.slice(1).join('\r\n\r\n'),'base64').toString('utf8'):parts.slice(1).join('\r\n\r\n');
    assert.ok(text.includes(link));
    const recipientName = user === 'reserve001' ? '预备役队员001' : '主席团001';
    if (notification.preview.emailPreview.recipientName === recipientName) {
      assert.equal(text.replace(/\r\n/g, '\n').trimEnd(), notification.preview.emailPreview.text.trimEnd());
    }
  }
});

test('管理员可调整邮件图片大小，已有预览按新限制提交，已入队邮件可安全重试', async () => {
  const settingsPath = '/notifications/image-settings';
  const defaults = await request(settingsPath);
  assert.deepEqual(defaults, { maxImageMiB: 3, maxTotalMiB: 8, revision: 1, maxConfigurableMiB: 11 });
  const update = { maxImageMiB: 4, maxTotalMiB: 9, expectedRevision: defaults.revision };
  await request(settingsPath, '', 'GET', undefined, 401);
  await request(settingsPath, 'visitor001', 'GET', undefined, 403);
  await request(settingsPath, 'reserve001', 'PATCH', update, 403);
  await request(settingsPath, 'visitor001', 'PATCH', update, 403);
  await request(settingsPath, 'command001', 'PATCH', { ...update, maxImageMiB: 3.5 }, 400);
  await request(settingsPath, 'command001', 'PATCH', { ...update, maxTotalMiB: 12 }, 400);
  await request(settingsPath, 'command001', 'PATCH', { ...update, maxTotalMiB: 3 }, 400);

  function sizedImage(mebibytes) {
    // A synthetic PNG upload for byte-limit testing.
    const bytes = Buffer.alloc(mebibytes * 1024 * 1024);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
    return { filename: 'size-test.png', contentType: 'image/png', bytes };
  }
  const input = draft();
  const large = sizedImage(4);
  const previewImages = (images, expected = 201) =>
    request('/notifications/preview', 'command001', 'POST', imageDraft(input, images), expected);
  assert.match((await previewImages([large], 422)).message, /单张图片不能超过 3 MiB/);

  const saved = await request(settingsPath, 'command001', 'PATCH', update);
  assert.equal(saved.revision, defaults.revision + 1);
  const audit = (await db.query(
    "SELECT details FROM audit_logs WHERE actor_id=$1 AND action='notification.image_settings.update' ORDER BY created_at DESC LIMIT 1",
    [ids.command001],
  )).rows[0];
  assert.deepEqual(audit.details, { maxImageMiB: 4, maxTotalMiB: 9 });
  assert.equal((await request(settingsPath, 'reserve001')).maxTotalMiB, 9);
  assert.equal((await request('/notifications/context', 'captain001')).imageLimits.maxImageMiB, 4);
  await request(settingsPath, 'command001', 'PATCH', update, 409);
  const largeTotal = await previewImages([large, large, sizedImage(1)]);
  assert.equal(largeTotal.images.reduce((size, image) => size + image.size, 0), 9 * 1024 * 1024);
  assert.match((await previewImages([large, large, sizedImage(2)], 422)).message, /图片合计不能超过 9 MiB/);
  const preview = await previewImages([large]);
  const submission = { ...input, previewHash: preview.previewHash, requestId: randomUUID() };

  let sent;
  await withWorkerPaused(async () => {
    sent = await request('/notifications', 'command001', 'POST', imageDraft(submission, [large]));
    await request(settingsPath, 'command001', 'PATCH', {
      maxImageMiB: defaults.maxImageMiB, maxTotalMiB: defaults.maxTotalMiB, expectedRevision: saved.revision,
    });
    const newSubmission = { ...submission, requestId: randomUUID() };
    const rejected = await request('/notifications', 'command001', 'POST', imageDraft(newSubmission, [large]), 422);
    assert.match(rejected.message, /单张图片不能超过 3 MiB/);
    const duplicate = await request('/notifications', 'command001', 'POST', imageDraft(submission, [large]));
    assert.equal(duplicate.id, sent.id);
    assert.equal(duplicate.duplicate, true);
  });
  assert.equal((await request('/notifications/' + sent.id)).images[0].size, large.bytes.length);
  await waitFor(async () => (await emailState(sent.id)).email_status === 'SUBMITTED');
});

test('定时邮件将正文、图片和收件人持久化，计划时间前不会尝试投递', async () => {
  await db.query("UPDATE team_notifications SET created_at=NOW()-INTERVAL '2 hours' WHERE sender_id=$1", [ids.command001]);
  const image = { filename: 'scheduled.png', contentType: 'image/png', bytes: Buffer.from('89504e470d0a1a0a', 'hex') };
  const input = draft();
  await request('/notifications/preview', 'command001', 'POST', { ...input, scheduledAt: new Date(Date.now() - 60_000).toISOString() }, 400);
  await request('/notifications/preview', 'command001', 'POST', {
    ...input, scheduledAt: new Date(Date.now() + 60_000).toISOString(), dueAt: new Date(Date.now() + 30_000).toISOString(),
  }, 400);
  const scheduledAt = new Date(Date.now() + 4500).toISOString();
  const preview = await request('/notifications/preview', 'command001', 'POST', imageDraft({ ...input, scheduledAt }, [image]));
  assert.equal(preview.scheduledAt, scheduledAt);
  const submission = { ...input, scheduledAt, previewHash: preview.previewHash, requestId: randomUUID() };
  await request('/notifications', 'command001', 'POST', imageDraft({ ...submission, scheduledAt: new Date(Date.now() + 60_000).toISOString() }, [image]), 409);
  const result = await request('/notifications', 'command001', 'POST', imageDraft(submission, [image]));
  assert.equal(result.scheduledAt, scheduledAt);
  const queued = await emailState(result.id);
  assert.equal(queued.email_status, 'QUEUED');
  assert.equal(queued.next_attempt_at.toISOString(), scheduledAt);
  assert.equal(queued.attempts, 0);
  const detail = await request(`/notifications/${result.id}`);
  assert.equal(detail.canCancel, true);
  assert.equal(detail.images[0].filename, 'scheduled.png');
  assert.equal(detail.recipients[0].id, ids.reserve001);
  assert.ok((await request('/notifications')).items.some(item => item.id === result.id && item.scheduledAt === scheduledAt));

  // Even a ready recipient row cannot bypass its parent schedule.
  await db.query('UPDATE team_notification_recipients SET next_attempt_at=NOW() WHERE notification_id=$1', [result.id]);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal((await emailState(result.id)).attempts, 0);
  assert.ok(!messages.some(message => message.raw.includes(result.id)));
  await waitFor(async () => (await emailState(result.id)).email_status === 'SUBMITTED', 10000);
  const attempt = (await db.query('SELECT started_at FROM notification_email_attempts WHERE notification_id=$1', [result.id])).rows[0];
  assert.ok(attempt.started_at.getTime() >= Date.parse(scheduledAt));
  const delivered = messages.find(message => message.raw.includes(result.id));
  assert.ok(delivered);
  assert.ok(mimeParts(delivered.raw).some(part => part.type === 'image/png' && part.bytes.equals(image.bytes)));
  assert.equal((await request(`/notifications/${result.id}`)).canCancel, false);
  await request(`/notifications/${result.id}/cancel`, 'command001', 'POST', undefined, 409);
  const duplicate = await request('/notifications', 'command001', 'POST', imageDraft(submission, [image]));
  assert.equal(duplicate.id, result.id);
  assert.equal(duplicate.duplicate, true);
});

test('预约可由本人取消，取消后释放该计划的催办时间并阻止投递', async () => {
  const source = await sessionFixture({ offset: 8, participants: ['reserve001'] });
  const scheduledAt = new Date(Date.now() + 2 * 3600_000).toISOString();
  const result = await send({ ...source.draft, scheduledAt });
  const conflicting = await request('/notifications/preview', 'command001', 'POST', {
    ...source.draft, scheduledAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
  });
  assert.ok(conflicting.coolingUntil);
  const later = await request('/notifications/preview', 'command001', 'POST', {
    ...source.draft, scheduledAt: new Date(Date.now() + 27 * 3600_000).toISOString(),
  });
  assert.equal(later.coolingUntil, null);
  await request(`/notifications/${result.id}/cancel`, 'captain001', 'POST', undefined, 404);
  await request(`/notifications/${result.id}/cancel`, 'command001', 'POST');
  await request(`/notifications/${result.id}/cancel`, 'command001', 'POST');
  const detail = await request(`/notifications/${result.id}`);
  assert.ok(detail.cancelledAt);
  assert.equal(detail.canCancel, false);
  assert.equal(detail.recipients[0].emailReason, 'SCHEDULE_CANCELLED');
  assert.equal((await request('/notifications/preview', 'command001', 'POST', { ...source.draft, scheduledAt })).coolingUntil, null);
  await db.query('UPDATE team_notification_recipients SET next_attempt_at=NOW() WHERE notification_id=$1', [result.id]);
  await db.query('UPDATE team_notifications SET scheduled_at=NOW() WHERE id=$1', [result.id]);
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal((await emailState(result.id)).attempts, 0);
  assert.ok(!messages.some(message => message.raw.includes(result.id)));
});
