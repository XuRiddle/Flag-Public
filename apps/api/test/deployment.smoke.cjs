// Run through stdin in an isolated deployment API container. Never run against a business database.
const assert = require('node:assert/strict');
const { readdirSync } = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { compare } = require('bcryptjs');

async function main() {
  const url = new URL(process.env.DATABASE_URL);
  assert.match(url.pathname, /^\/flag_deploy_test_[a-z0-9_]+$/, 'This test is restricted to disposable deployment databases');
  const db = new Pool({ connectionString: url.href });
  const initial = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  const changed = `Updated7${initial}`;
  const phase = process.argv[2] || 'initial';
  async function request(path, method = 'GET', body, token) {
    const result = await fetch(`http://127.0.0.1:3000/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    return { status: result.status, body: await result.json() };
  }
  try {
    const users = (await db.query('SELECT username, password_hash, role, must_change_password FROM users')).rows;
    assert.equal(users.length, 1);
    assert.equal(users[0].username, process.env.BOOTSTRAP_ADMIN_USERNAME);
    assert.equal(users[0].role, 'admin');
    for (const table of ['leave_requests', 'training_sessions', 'asset_variants', 'training_squads', 'asset_loans']) {
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, table);
    }
    const expectedMigrations = readdirSync(path.join(process.cwd(), 'db/migrations')).filter(file => file.endsWith('.sql')).sort();
    const appliedMigrations = (await db.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(row => row.version);
    assert.deepEqual(appliedMigrations, expectedMigrations);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM semester_memberships')).rows[0].n, 1);
    assert.equal((await request('/registration/options')).body.accepting, false);
    const login = await request('/auth/login', 'POST', {
      username: users[0].username, password: phase === 'initial' ? initial : changed,
    });
    assert.equal(login.status, 201);
    assert.ok(login.body.user.capabilities.includes('member.manage'));
    if (phase === 'initial') {
      assert.equal(login.body.mustChangePassword, true);
      assert.equal((await request('/dashboard', 'GET', undefined, login.body.accessToken)).status, 403);
      const update = await request('/auth/password', 'PATCH', { currentPassword: initial, newPassword: changed }, login.body.accessToken);
      assert.equal(update.status, 200);
    } else {
      assert.equal(login.body.mustChangePassword, false);
      assert.equal(await compare(initial, users[0].password_hash), false);
      assert.equal((await request('/dashboard', 'GET', undefined, login.body.accessToken)).status, 200);
    }
    assert.equal((await request('/auth/login', 'POST', { username: 'command001', password: 'DemoOnly-1234' })).status, 401);
    assert.equal((await request('/auth/login', 'POST', { username: 'visitor001', password: 'DemoOnly-1234' })).status, 401);
    console.log(`PASS: production ${phase}; ${expectedMigrations.length} migrations, one administrator, no demo business data, login/password/capabilities verified`);
  } finally { await db.end(); }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
