const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');

test('旧政治面貌迁移为五类，保留空值、账号和其他个人资料', async () => {
  const env = {};
  try {
    for (const line of readFileSync(path.resolve(__dirname, '../../../.env'), 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (match) env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const database = `flag_political_migration_${Date.now()}_${randomBytes(3).toString('hex')}`;
  const connection = { host: '127.0.0.1', port: 5432, user: process.env.POSTGRES_USER ?? env.POSTGRES_USER ?? 'flag_guard', password: process.env.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? 'flag_guard_dev' };
  const owner = new Pool({ ...connection, database: 'postgres' });
  let db, created = false;
  try {
    await owner.query(`CREATE DATABASE "${database}"`); created = true;
    db = new Pool({ ...connection, database });
    const directory = path.resolve(__dirname, '../db/migrations');
    const migration = '057_political_status_categories.sql';
    for (const file of readdirSync(directory).filter(name => name.endsWith('.sql') && name < migration).sort()) {
      await db.query(readFileSync(path.join(directory, file), 'utf8'));
    }
    const samples = [['群众', '群众'], ['共青团员', '共青团员'], ['中共党员', '党员'], ['中共预备党员', '预备党员'], ['其他', '其他'], [null, null],
      ...['民革党员', '民盟盟员', '民建会员', '民进会员', '农工党党员', '致公党党员', '九三学社社员', '台盟盟员', '无党派人士'].map(value => [value, '其他'])];
    for (const [index, [value]] of samples.entries()) {
      await db.query("INSERT INTO users(username,password_hash,display_name,role,member_type,political_status,dormitory,ethnicity,height_cm) VALUES($1,'unused','迁移验收','member','formal',$2,'测试楼 101','汉族',175.5)", [`political-${index}`, value]);
    }
    const select = 'SELECT id,username,password_hash,display_name,role,member_type,political_status,dormitory,ethnicity,height_cm FROM users ORDER BY username';
    const before = (await db.query(select)).rows;
    await db.query('BEGIN');
    await db.query(readFileSync(path.join(directory, migration), 'utf8'));
    await db.query('COMMIT');
    const after = (await db.query(select)).rows;
    assert.equal(after.length, before.length);
    for (const row of before) {
      const expected = samples[Number(row.username.slice('political-'.length))][1];
      assert.deepEqual(after.find(value => value.id === row.id), { ...row, political_status: expected });
    }
    for (const value of ['群众', '共青团员', '党员', '预备党员', '其他', null]) {
      await db.query('UPDATE users SET political_status=$1 WHERE id=$2', [value, before[0].id]);
    }
    for (const value of ['中共党员', '中共预备党员', '民盟盟员', '未知类别']) {
      await assert.rejects(db.query('UPDATE users SET political_status=$1 WHERE id=$2', [value, before[0].id]), error => error.code === '23514');
    }
  } finally {
    if (db) await db.end();
    if (created) {
      assert.match(database, /^flag_political_migration_\d+_[a-f0-9]{6}$/);
      await owner.query(`DROP DATABASE "${database}" WITH (FORCE)`);
    }
    await owner.end();
  }
});
