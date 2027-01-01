#!/usr/bin/env node
/**
 * Promote an existing account to administrator.
 *
 *   node scripts/make-admin.mjs you@example.com
 *
 * The account must have registered already; promotion never creates a login.
 * Use this on a running deployment instead of editing the database by hand.
 */
import { loadConfig } from '../server/config.js'
import { createLocalIdentity } from '../server/identity.js'

const email = process.argv[2]
if (!email) {
  console.error('用法：node scripts/make-admin.mjs <邮箱>')
  process.exit(2)
}

const config = loadConfig()
const identity = await createLocalIdentity(config.dataDir, { ...config.auth, mysql: config.mysql })
try {
  const user = await identity.promoteAdmin(email)
  console.log(`已将 ${user.email} 设为管理员（用户 ID ${user.id}）。`)
} catch (error) {
  console.error(error.code === 'USER_NOT_FOUND' ? `未找到账号 ${email}，请先在站点完成注册。` : error.message)
  process.exitCode = 1
} finally {
  await identity.close()
}
