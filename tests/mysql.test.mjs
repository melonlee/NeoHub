import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mysqlConfig } from '../server/mysql/config.js'
import { importLocalDatabase } from '../server/mysql/import.js'
import { connectMysql } from '../server/mysql/connection.js'
import { createLocalIdentity } from '../server/identity.js'
import { openDatabase, releaseDatabase } from '../server/database.js'
import { createLabGroups } from '../server/lab-groups.js'
import { testMysql, withMysql } from './mysql-fixture.mjs'

test('MySQL requires an explicit backend, valid settings and verified remote TLS', () => {
  assert.equal(mysqlConfig({ MYSQL_USER: 'fixture' }), undefined)
  assert.throws(() => mysqlConfig({ NEOHUB_DB: 'unknown' }))
  const values = { NEOHUB_DB: 'mysql', MYSQL_USER: 'fixture', MYSQL_DATABASE: 'test' }
  assert.throws(() => mysqlConfig(values))
  assert.throws(() => mysqlConfig({ ...values, MYSQL_PASSWORD: 'fixture', MYSQL_HOST: '192.0.2.1' }), /hostname/)
  const options = mysqlConfig({ ...values, MYSQL_PASSWORD: 'fixture', MYSQL_HOST: 'db.example.com' })
  assert.equal(options.ssl.verifyIdentity, true)
  assert.equal(options.ssl.rejectUnauthorized, true)
  assert.throws(() => importLocalDatabase({}), /NEOHUB_DB/)
})

if (withMysql) {
  test('import is atomic, preserves seeded groups and accounts, and refuses a second import', async t => {
    const dataDir = await mkdtemp(join(tmpdir(), 'nh-import-'))
    t.after(() => rm(dataDir, { force: true, recursive: true }))
    const mysql = await testMysql()
    const email = 'owner@example.com'
    const local = await createLocalIdentity(dataDir)
    await local.bootstrapAdmin(email, 'fixture-only')
    await local.close()
    const db = await openDatabase(dataDir)
    let groups
    try {
      const seeded = createLabGroups({ db, dataDir, seed: true })
      groups = db.prepare('SELECT COUNT(*) AS n FROM lab_groups').get().n
      assert.ok(groups > 0)
      await seeded.close()
    } finally { releaseDatabase(dataDir) }

    const target = connectMysql(mysql)
    try {
      target.exec("CREATE TRIGGER fail_copy BEFORE INSERT ON lab_groups FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'rollback'")
      assert.throws(() => importLocalDatabase({ dataDir, mysql }), /ER_SIGNAL_EXCEPTION/)
      assert.equal(target.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0)
      target.exec('DROP TRIGGER fail_copy')
    } finally { target.close() }

    assert.ok(importLocalDatabase({ dataDir, mysql }).rows > groups)
    assert.throws(() => importLocalDatabase({ dataDir, mysql }), /empty/)
    const store = await openDatabase(dataDir, mysql)
    try {
      assert.equal(store.prepare('SELECT COUNT(*) AS n FROM lab_groups').get().n, groups)
      assert.equal(store.prepare('SELECT role FROM users WHERE email = ?').get(email).role, 'admin')
      const rename = store.prepare('UPDATE users SET display_name = ? WHERE email = ?')
      const nested = store.transaction(() => {
        rename.run('discarded', email)
        throw new Error('undo')
      })
      store.transaction(() => {
        rename.run('画廊 🐾', email)
        assert.throws(nested, /undo/)
      })()
      assert.equal(store.prepare('SELECT display_name FROM users WHERE email = ?').get(email).display_name, '画廊 🐾')
    } finally { releaseDatabase(dataDir) }
    const restarted = await createLocalIdentity(dataDir, { mysql })
    try { assert.equal((await restarted.bootstrapAdmin(email, 'another-fixture')).created, false) }
    finally { await restarted.close() }
  })
}
