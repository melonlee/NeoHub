import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { loadConfig } from '../server/config.js'
import { createApplication } from '../server/app.js'

test('first admin is provisioned offline, reserved email cannot self-register and reruns do not reset passwords', async t => {
  const root = await mkdtemp(join(tmpdir(), 'neohub-bootstrap-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const email = 'local@example.test', password = randomUUID()
  const env = { FANTASY_ADMIN_EMAILS: email, FANTASY_DATA_DIR: join(root, 'data') }
  const mysql = await testMysql()
  env.NEOHUB_DB = mysql ? 'mysql' : 'local'
  if (mysql) {
    for (const [key, value] of Object.entries(process.env)) if (key.startsWith('MYSQL_')) env[key] = value
    env.MYSQL_DATABASE = mysql.database
  }
  const config = loadConfig({ root, env })
  async function request(path) {
    const app = await createApplication(config, { runtime: {} })
    try {
      const base = await app.listen(0)
      const r = await fetch(base + '/api/auth/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
      return { status: r.status, data: await r.json() }
    } finally { await app.close() }
  }
  assert.equal((await request('register')).status, 403)
  for (const input of [password, randomUUID()]) {
    const r = spawnSync(process.execPath, ['scripts/bootstrap-admin.mjs', email], { input, env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!(r.stdout + r.stderr).includes(input))
  }
  const { data } = await request('login')
  assert.equal(data.user.role, 'admin')
  assert.equal(data.user.plan, 'pro')
})
