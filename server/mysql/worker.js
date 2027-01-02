import { workerData } from 'node:worker_threads'
import mysql from 'mysql2/promise'
import { baseline, groupContext, collaboration, intelligence, automations } from './baseline.js'

const { port, options, signal } = workerData
let db, heartbeat, lost = false

// DDL implicitly commits in MySQL. Serialize initializers, make every step
// restartable and record the version only once all tables exist.
async function initialize() {
  db = await mysql.createConnection({
    ...options, charset: 'utf8mb4', decimalNumbers: true, dateStrings: true,
    connectTimeout: 8000, enableKeepAlive: true, multipleStatements: false,
  })
  db.on('error', () => { lost = true })
  const [[{ timeout }]] = await db.query('SELECT @@session.wait_timeout AS timeout')
  // TCP keepalive alone does not prevent an idle MySQL session expiring.
  heartbeat = setInterval(() => {
    if (!lost) db.ping().catch(() => { lost = true })
  }, Math.min(60000, timeout * 500))
  heartbeat.unref()
  await db.query("SET SESSION sql_mode = 'STRICT_TRANS_TABLES,ONLY_FULL_GROUP_BY,NO_ENGINE_SUBSTITUTION'")
  await db.query("SET SESSION time_zone = '+00:00'")
  await db.query('SET SESSION TRANSACTION ISOLATION LEVEL SERIALIZABLE')
  await db.query('SET SESSION innodb_lock_wait_timeout = 8')
  const lock = "LEFT(CONCAT('neohub:', DATABASE()), 64)"
  const [[{ acquired }]] = await db.query('SELECT GET_LOCK(' + lock + ', 10) AS acquired')
  if (acquired !== 1) throw Object.assign(new Error(), { code: 'MIGRATION_LOCK_TIMEOUT' })
  try {
    const [tables] = await db.query('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()')
    if (tables.length && !tables.some(t => t.name === 'neohub_schema')) {
      throw Object.assign(new Error(), { code: 'NEOHUB_REQUIRES_EMPTY_DATABASE' })
    }
    if (!tables.length) await db.query('CREATE TABLE neohub_schema (version INT PRIMARY KEY, applied_at VARCHAR(32) NOT NULL) ENGINE=InnoDB')
    const [[{ version }]] = await db.query('SELECT MAX(version) AS version FROM neohub_schema')
    if (version > 5) throw Object.assign(new Error(), { code: 'NEWER_DATABASE_VERSION' })
    if (!version) {
      for (const sql of baseline) await db.query(sql)
      await db.execute('INSERT INTO neohub_schema VALUES (1, ?)', [new Date().toISOString()])
    }
    if (version < 2) {
      for (const sql of groupContext) await db.query(sql)
      await db.execute('INSERT INTO neohub_schema VALUES (2, ?)', [new Date().toISOString()])
    }
    if (version < 3) {
      for (const sql of collaboration) await db.query(sql)
      await db.execute('INSERT INTO neohub_schema VALUES (3, ?)', [new Date().toISOString()])
    }
    if (version < 4) {
      for (const sql of intelligence) await db.query(sql)
      await db.execute('INSERT INTO neohub_schema VALUES (4, ?)', [new Date().toISOString()])
    }
    if (version < 5) {
      for (const sql of automations) await db.query(sql)
      await db.execute('INSERT INTO neohub_schema VALUES (5, ?)', [new Date().toISOString()])
    }
  } finally {
    await db.query('SELECT RELEASE_LOCK(' + lock + ')')
  }
}

function respond(result) {
  port.postMessage(result)
  Atomics.store(signal, 0, 1)
  Atomics.notify(signal, 0)
}

port.on('message', async ({ sql, args, close }) => {
  try {
    if (close) {
      clearInterval(heartbeat)
      if (db && !lost) await db.end()
      return respond({ value: true })
    }
    if (!db) {
      await initialize()
      return respond({ value: true })
    }
    if (lost) throw Object.assign(new Error(), { code: 'MYSQL_CONNECTION_LOST' })
    const [rows] = args ? await db.execute(sql, args) : await db.query(sql)
    respond({ value: Array.isArray(rows) ? rows : { changes: rows.affectedRows, lastInsertRowid: rows.insertId } })
  } catch (error) {
    // MySQL driver errors can carry raw SQL, credentials and user content.
    respond({ error: error.code || 'MYSQL_ERROR', fatal: lost || Boolean(error.fatal) })
  }
})
