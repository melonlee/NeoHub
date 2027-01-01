import { loadConfig } from '../server/config.js'
import { importLocalDatabase } from '../server/mysql/import.js'

try {
  const { rows, tables } = importLocalDatabase(loadConfig())
  console.log(`Imported ${rows} rows across ${tables} tables. Keep the same data directory for files.`)
} catch (error) {
  console.error('Import failed:', error.message)
  process.exitCode = 1
}
