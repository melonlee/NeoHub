import { after } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mysqlConfig } from '../server/mysql/config.js'

export const withMysql = process.env.NEOHUB_TEST_MYSQL === '1'
const created = []
let admin
// Only ever drop databases successfully created by this test process.
// Do not read operator .env files or use an existing database.
export async function testMysql() {
  if (!withMysql) return undefined
  const database = 'nh_test_' + randomUUID().replaceAll('-', '')
  const options = mysqlConfig({ ...process.env, NEOHUB_DB: 'mysql', MYSQL_DATABASE: database }, process.cwd())
  if (!admin) {
    const { default: mysql } = await import('mysql2/promise')
    admin = await mysql.createConnection({ ...options, database: undefined })
  }
  await admin.query('CREATE DATABASE ?? CHARACTER SET utf8mb4', [database])
  created.push(database)
  return options
}

after(async () => {
  if (!admin) return
  try {
    for (const database of created) await admin.query('DROP DATABASE ??', [database])
  } finally { await admin.end() }
})
