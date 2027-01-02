import Database from 'better-sqlite3'
import { join } from 'node:path'
import { baseline, groupContext, collaboration, intelligence, automations } from './baseline.js'
import { connectMysql } from './connection.js'

// Parent tables precede their children in the baseline. Never use table or
// column names supplied by a local database as SQL identifiers on the server.
const tables = [...baseline, ...groupContext, ...collaboration, ...intelligence, ...automations].map(statement => statement.match(/^CREATE TABLE IF NOT EXISTS (\w+)/)[1])

export function importLocalDatabase({ dataDir, mysql }) {
  if (!mysql) throw new Error('Set NEOHUB_DB=mysql before importing')
  const source = new Database(join(dataDir, 'fantasy.sqlite'), { readonly: true, fileMustExist: true })
  let target
  try {
    source.pragma('query_only = ON')
    target = connectMysql(mysql)
    const columns = target.prepare(`SELECT COLUMN_NAME AS name FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = ? AND generation_expression = '' ORDER BY ordinal_position`)
    const copy = target.transaction(() => {
      for (const table of tables) {
        if (target.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get()) throw new Error('Import requires an empty NeoHub database')
      }
      let total = 0
      for (const table of tables) {
        const names = columns.all(table).map(row => row.name)
        const select = source.prepare('SELECT ' + (names.includes('rowid') ? 'rowid, ' : '') + '* FROM ' + table)
        const local = new Set(select.columns().map(col => col.name))
        if (!names.length || local.size !== names.length || names.some(name => !/^\w+$/.test(name) || !local.has(name))) {
          throw new Error('Schema mismatch in ' + table + '. Upgrade the local database first.')
        }
        const fields = names.map(name => '`' + name + '`').join(', ')
        const insert = target.prepare('INSERT INTO ' + table + ' (' + fields + ') VALUES (' + names.map(() => '?').join(', ') + ')')
        let count = 0
        for (const row of select.iterate()) {
          insert.run(...names.map(name => row[name]))
          count++
        }
        if (target.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n !== count) throw new Error('Count mismatch in ' + table)
        total += count
      }
      return { tables: tables.length, rows: total }
    })
    return source.transaction(copy)()
  } finally {
    source.close()
    target?.close()
  }
}
