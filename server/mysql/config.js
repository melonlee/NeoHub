import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { resolve } from 'node:path'

export function mysqlConfig(values, root) {
  const driver = (values.NEOHUB_DB || 'local').trim().toLowerCase()
  if (driver === 'local') return undefined
  if (driver !== 'mysql') throw new Error('NEOHUB_DB must be local or mysql')
  const { MYSQL_USER: user, MYSQL_PASSWORD: password, MYSQL_DATABASE: database, MYSQL_SOCKET: socketPath } = values
  const host = values.MYSQL_HOST || '127.0.0.1'
  const port = Number(values.MYSQL_PORT || 3306)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid MYSQL_PORT')
  if (!user || !database || (!socketPath && !password)) throw new Error('Set MYSQL_USER, MYSQL_DATABASE and MYSQL_PASSWORD for MySQL')
  const remote = !socketPath && !['localhost', '127.0.0.1', '::1'].includes(host)
  // mysql2 skips certificate hostname checks for raw IP addresses.
  if (remote && isIP(host)) throw new Error('Use a DNS hostname for remote MySQL TLS verification')
  const ssl = remote || values.MYSQL_SSL_CA
    ? { rejectUnauthorized: true, verifyIdentity: true, ...(values.MYSQL_SSL_CA ? { ca: readFileSync(resolve(root, values.MYSQL_SSL_CA), 'utf8') } : {}) }
    : undefined
  return { host, port, user, password, database, socketPath, ssl }
}
