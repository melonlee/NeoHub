import { randomBytes, randomUUID, createHmac, createHash, timingSafeEqual, scrypt as scryptCallback } from 'node:crypto'
import { mkdir, readFile, writeFile, access } from 'node:fs/promises'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { httpError } from './http.js'
import { openDatabase, releaseDatabase } from './database.js'
import { createInviteStore } from './invite-codes.js'
import { createInviteRequestStore } from './invite-requests.js'
import { ROLES, capabilitiesFor, hasCapability, isStaff } from '../src/lib/capabilities.js'

const scrypt = promisify(scryptCallback)
const COOKIE = 'neohub_session'
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const UUID = /^[a-f0-9-]{36}$/
// scrypt ships with Node, needs no native build and is memory hard. Its
// parameters live inside each stored hash so they can be raised later.
const SCRYPT = { N: 16384, r: 8, p: 1, length: 64 }
const TOUCH_INTERVAL_MS = 1000

const unauthenticated = () => httpError(401, 'UNAUTHENTICATED', '请登录后继续。')

function normalizeEmail(value, code = 'INVALID_EMAIL') {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!email || email.length > 254 || !EMAIL.test(email)) throw httpError(400, code, '请输入有效的邮箱地址。')
  return email
}

function validatePassword(value, code = 'INVALID_PASSWORD') {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) throw httpError(400, code, '密码需要 8–128 个字符。')
  return value
}

function normalizeDisplayName(value, { required = false } = {}) {
  const name = typeof value === 'string' ? value.trim().replace(/[\x00-\x1f\x7f]/g, '') : ''
  if (!name || name.length > 80) {
    if (required) throw httpError(400, 'INVALID_DISPLAY_NAME', 'displayName 不能为空且最多 80 个字符。')
    return ''
  }
  return name
}

async function hashPassword(password) {
  const salt = randomBytes(16)
  const derived = await scrypt(password, salt, SCRYPT.length, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p })
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${derived.toString('base64url')}`
}

async function verifyPassword(password, stored) {
  const [scheme, N, r, p, salt, hash] = String(stored || '').split('$')
  if (scheme !== 'scrypt' || !salt || !hash) return false
  const expected = Buffer.from(hash, 'base64url')
  const derived = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, { N: Number(N), r: Number(r), p: Number(p) })
  return expected.length === derived.length && timingSafeEqual(expected, derived)
}

function publicUser(row) {
  if (!row) return null
  return {
    id: row.id, email: row.email || '', displayName: row.display_name, role: row.role,
    plan: row.plan || 'free',
    // Derived from the role rather than stored, so the console menu and the
    // server guards can never disagree.
    capabilities: capabilitiesFor(row.role),
    status: row.status, createdAt: row.created_at, lastLoginAt: row.last_login_at || null,
  }
}

const likePattern = value => `%${value.replace(/[\\%_]/g, character => `\\${character}`)}%`

export async function createLocalIdentity(dataDir, options = {}) {
  const {
    db: suppliedDb, secureCookies = false, allowGuests = true, trustProxy = false,
    adminEmails = [], reservedEmails = [],
    sessionTtlMs = DEFAULT_TTL_MS, maxAuthAttempts = 30, authWindowMs = 15 * 60 * 1000,
  } = options
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const db = suppliedDb || await openDatabase(dataDir, options.mysql)
  const ownsDb = !suppliedDb
  // The pre-SQLite guest cookie was signed with this key. It is still read so
  // an existing visitor keeps their chat history when they create an account.
  const keyFile = join(dataDir, 'session.key')
  try { await writeFile(keyFile, randomBytes(32), { flag: 'wx', mode: 0o600 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
  const legacySecret = await readFile(keyFile)
  const legacyUsers = join(dataDir, 'identity', 'users')

  const selectSession = db.prepare(`
    SELECT s.id AS session_id, s.created_at AS session_created_at, s.last_seen_at, s.expires_at, s.request_count,
           u.id, u.email, u.password_hash, u.display_name, u.role, u.plan, u.status, u.created_at, u.last_login_at
    FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`)
  const selectUser = db.prepare('SELECT * FROM users WHERE id = ?')
  const selectUserByEmail = db.prepare('SELECT * FROM users WHERE email = ?')
  const insertGuest = db.prepare("INSERT INTO users (id, display_name, role, status, created_at, updated_at) VALUES (?, ?, 'user', 'active', ?, ?)")
  const insertAccount = db.prepare("INSERT INTO users (id, email, password_hash, display_name, role, plan, status, created_at, updated_at, last_login_at) VALUES (?, ?, ?, ?, 'user', ?, 'active', ?, ?, ?)")
  const claimAccount = db.prepare("UPDATE users SET email = ?, password_hash = ?, display_name = ?, plan = ?, updated_at = ?, last_login_at = ? WHERE id = ? AND email IS NULL AND status = 'active'")
  const invites = createInviteStore(db)
  const inviteRequests = createInviteRequestStore(db, invites)
  const insertSession = db.prepare('INSERT INTO auth_sessions (id, user_id, created_at, last_seen_at, expires_at, request_count) VALUES (?, ?, ?, ?, ?, 1)')
  const deleteSession = db.prepare('DELETE FROM auth_sessions WHERE id = ?')
  const deleteUserSessions = db.prepare('DELETE FROM auth_sessions WHERE user_id = ?')
  const touchSession = db.prepare('UPDATE auth_sessions SET last_seen_at = ?, request_count = request_count + ? WHERE id = ?')
  const updateLogin = db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?')
  const updateDisplayName = db.prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?')
  const updateRole = db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?')
  const updateStatus = db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?')
  const updatePlan = db.prepare(`UPDATE users SET plan = ?,
    updated_at = ? WHERE id = ?`)
  const updatePassword = db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
  // Explicit injection for isolated fixtures only. Server configuration supplies
  // reservedEmails, never an email-based promotion list.
  const reserved = new Set(reservedEmails)
  const operators = new Set((process.env.NODE_TEST_CONTEXT ? adminEmails : []).map(value => String(value).trim().toLowerCase()).filter(Boolean))
  const applyOperatorRole = (userId, email, now) => {
    if (!operators.has(email)) return
    const row = selectUser.get(userId)
    if (row && row.role !== 'admin') updateRole.run('admin', now, userId)
  }
  const adminPage = db.prepare(`
    SELECT u.id, u.email, u.display_name, u.role, u.plan, u.status, u.created_at, u.last_login_at, u.tokens_used AS total_tokens, u.bonus_tokens,
      (SELECT COUNT(*) FROM conversations c WHERE c.user_id = u.id AND c.deleted_at IS NULL) AS conversation_count
    FROM users u
    WHERE u.email IS NOT NULL AND (? = '' OR u.email LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')
    ORDER BY u.created_at DESC, u.id DESC LIMIT ? OFFSET ?`)
  const adminCount = db.prepare("SELECT COUNT(*) AS total FROM users WHERE email IS NOT NULL AND (? = '' OR email LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')")

  // Expired rows are unusable but keep the index large; clearing them at
  // startup avoids a scheduled job in this first delivery.
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(new Date().toISOString())

  const attempts = new Map()
  const pendingTouch = new Map()
  let closed = false
  const assertOpen = () => { if (closed) throw new Error('Identity store is closed') }

  const source = req => {
    const address = req.socket?.remoteAddress || 'unknown'
    if (!trustProxy) return address
    // The trusted proxy appends the address it saw, so only the last hop is
    // authentic; earlier entries are whatever the client chose to send.
    const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',').at(-1).trim()
    return forwarded || address
  }
  // Bound all public auth writes, including invite applications, per source.
  function guard(req) {
    const key = source(req)
    const now = Date.now()
    const recent = (attempts.get(key) || []).filter(time => now - time < authWindowMs)
    if (recent.length >= maxAuthAttempts) {
      attempts.set(key, recent)
      throw httpError(429, 'TOO_MANY_ATTEMPTS', '尝试过于频繁，请稍后再试。')
    }
    recent.push(now)
    attempts.set(key, recent)
    if (attempts.size > 5000) for (const [value, times] of attempts) if (!times.some(time => now - time < authWindowMs)) attempts.delete(value)
  }

  const cookieValue = req => (req.headers?.cookie || '').split(';').map(item => item.trim()).find(item => item.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
  // The desktop client sends its session token as a bearer token instead of a cookie.
  const bearerValue = req => /^Bearer ([A-Za-z0-9_-]{16,512})$/.exec(req.headers?.authorization || '')?.[1]
  const sessionToken = req => cookieValue(req) || bearerValue(req)
  const tokenId = token => createHash('sha256').update(token).digest('hex')
  function setCookie(res, token) {
    const attributes = `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(sessionTtlMs / 1000)}`
    res?.setHeader?.('Set-Cookie', secureCookies ? `${attributes}; Secure` : attributes)
  }
  function clearCookie(res) {
    const attributes = `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
    res?.setHeader?.('Set-Cookie', secureCookies ? `${attributes}; Secure` : attributes)
  }

  // Request counters stay accurate but are written at most once per second per
  // session, so a streaming conversation does not add a write per request.
  function flushTouch(id) {
    const entry = pendingTouch.get(id)
    if (!entry?.count) return
    const count = entry.count
    entry.count = 0
    entry.at = Date.now()
    try { touchSession.run(new Date().toISOString(), count, id) } catch { entry.count = count }
    if (!entry.count) pendingTouch.delete(id)
  }
  function touch(id) {
    const entry = pendingTouch.get(id) || { count: 0, at: 0 }
    entry.count += 1
    pendingTouch.set(id, entry)
    if (Date.now() - entry.at >= TOUCH_INTERVAL_MS) flushTouch(id)
  }
  const flushAll = () => { for (const id of [...pendingTouch.keys()]) flushTouch(id) }

  function sessionRow(req) {
    assertOpen()
    const token = sessionToken(req)
    if (!token || token.length < 16 || token.length > 512) return null
    const row = selectSession.get(tokenId(token))
    if (!row || row.status !== 'active' || Date.parse(row.expires_at) <= Date.now()) return null
    return row
  }

  function createSession(userId, now) {
    const token = randomBytes(32).toString('base64url')
    const id = tokenId(token)
    insertSession.run(id, userId, now, now, new Date(Date.parse(now) + sessionTtlMs).toISOString())
    return { token, id }
  }

  function sessionValue(row) {
    const pending = pendingTouch.get(row.session_id)?.count || 0
    return {
      id: row.session_id.slice(0, 32), createdAt: row.session_created_at, lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at, requestCount: row.request_count + pending,
    }
  }

  // A pre-SQLite guest cookie is claimable only while its signature and
  // deadline hold and its stored profile still exists on disk.
  async function legacyGuestId(req) {
    const token = cookieValue(req)
    if (!token || token.length > 256) return null
    const [userId, expires, ...rest] = token.split('.')
    const signature = rest.join('.')
    if (!UUID.test(userId) || !signature || !(Number(expires) > Date.now())) return null
    const expected = createHmac('sha256', legacySecret).update(`${userId}.${expires}`).digest('base64url')
    if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null
    try { await access(join(legacyUsers, `${userId}.json`)) } catch { return null }
    return userId
  }

  // Claim the identity that already owns this visitor's history: the current
  // guest session, or a verified legacy guest cookie. Either is claimable only
  // while no account is attached to it, so it can never be taken twice.
  async function claimableUserId(req) {
    const current = sessionRow(req)
    if (current) return current.email ? null : current.id
    const legacy = await legacyGuestId(req)
    if (!legacy) return null
    const row = selectUser.get(legacy)
    if (row && (row.email || row.status !== 'active')) return null
    return legacy
  }

  const duplicateEmail = error => error?.code === 'ER_DUP_ENTRY' || error?.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed: *users\.email/i.test(error?.message || '')

  const identity = (req) => {
    const row = sessionRow(req)
    if (!row) throw unauthenticated()
    touch(row.session_id)
    return { userId: row.id, sessionId: row.session_id, user: publicUser(row), guest: !row.email }
  }

  // Workspace APIs accept a signed guest session so an unfinished visit is not
  // lost. Production sets allowGuests false, which requires an account.
  identity.session = (req, res) => {
    const row = sessionRow(req)
    if (row) {
      touch(row.session_id)
      return { userId: row.id, sessionId: row.session_id, user: publicUser(row), guest: !row.email }
    }
    if (!allowGuests) throw unauthenticated()
    const now = new Date().toISOString()
    const userId = randomUUID()
    const created = db.transaction(() => {
      insertGuest.run(userId, `本地用户 ${userId.slice(0, 8)}`, now, now)
      return createSession(userId, now)
    })()
    setCookie(res, created.token)
    return { userId, sessionId: created.id, user: null, guest: true }
  }

  /** Authenticated account for /api/auth/me. Guests and invalid cookies are null. */
  identity.current = (req) => {
    const row = sessionRow(req)
    if (!row || !row.email) return null
    touch(row.session_id)
    return publicUser(row)
  }

  identity.register = async (req, res, input = {}) => {
    assertOpen()
    guard(req)
    const email = normalizeEmail(input.email)
    const password = validatePassword(input.password)
    const displayName = normalizeDisplayName(input.displayName) || email.split('@')[0].slice(0, 80)
    if (selectUserByEmail.get(email)) throw httpError(409, 'EMAIL_EXISTS', '该邮箱已注册，请直接登录。')
    if (reserved.has(email)) throw httpError(403, 'EMAIL_RESERVED', '该邮箱已保留，请联系管理员。')
    const inviteInput = typeof input.inviteCode === 'string' ? input.inviteCode.trim() : ''
    if (!inviteInput && !operators.has(email)) throw httpError(400, 'INVITE_REQUIRED', '注册需要邀请码。')
    const invite = inviteInput ? invites.assertUsable(inviteInput) : null
    const plan = invite?.plan || 'pro'
    const claimed = await claimableUserId(req)
    const passwordHash = await hashPassword(password)
    const now = new Date().toISOString()
    const userId = claimed || randomUUID()
    let created
    try {
      created = db.transaction(() => {
        // Role and plan are never taken from the request body: the plan comes
        // from the invite, and an operator promotes administrators explicitly.
        if (claimed && selectUser.get(userId)) {
          if (claimAccount.run(email, passwordHash, displayName, plan, now, now, userId).changes !== 1) throw httpError(409, 'ACCOUNT_CLAIMED', '该访客身份已绑定账号。')
          deleteUserSessions.run(userId)
        } else {
          insertAccount.run(userId, email, passwordHash, displayName, plan, now, now, now)
        }
        if (invite) invites.consume(invite.code, userId, now)
        applyOperatorRole(userId, email, now)
        return createSession(userId, now)
      })()
    } catch (error) {
      if (duplicateEmail(error)) throw httpError(409, 'EMAIL_EXISTS', '该邮箱已注册，请直接登录。')
      throw error
    }
    setCookie(res, created.token)
    return { user: publicUser(selectUser.get(userId)) }
  }

  async function authenticate(req, input) {
    assertOpen()
    guard(req)
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const row = email.length <= 254 && EMAIL.test(email) ? selectUserByEmail.get(email) : undefined
    if (!row?.password_hash || typeof input.password !== 'string' || !(await verifyPassword(input.password, row.password_hash))) {
      throw httpError(401, 'INVALID_CREDENTIALS', '邮箱或密码不正确。')
    }
    if (row.status !== 'active') throw httpError(403, 'ACCOUNT_DISABLED', '账号已停用，请联系管理员。')
    const now = new Date().toISOString()
    const created = db.transaction(() => {
      updateLogin.run(now, now, row.id)
      applyOperatorRole(row.id, row.email, now)
      return createSession(row.id, now)
    })()
    return { created, user: publicUser(selectUser.get(row.id)) }
  }

  identity.login = async (req, res, input = {}) => {
    const { created, user } = await authenticate(req, input)
    setCookie(res, created.token)
    return { user }
  }

  /** Desktop sign-in: the same session, handed to the client to send as a bearer token. */
  identity.loginDevice = async (req, input = {}) => {
    const { created, user } = await authenticate(req, input)
    return { token: created.token, user }
  }

  identity.logout = (req, res) => {
    assertOpen()
    const token = sessionToken(req)
    if (token) {
      const id = tokenId(token)
      pendingTouch.delete(id)
      deleteSession.run(id)
    }
    clearCookie(res)
    return { ok: true }
  }

  identity.account = async (userId, sessionId) => {
    assertOpen()
    const user = selectUser.get(userId)
    if (!user) throw unauthenticated()
    const row = sessionId ? selectSession.get(sessionId) : undefined
    return { account: { ...publicUser(user), updatedAt: user.updated_at }, session: row ? sessionValue(row) : null }
  }

  identity.updateAccount = async (userId, input = {}) => {
    assertOpen()
    const displayName = normalizeDisplayName(input.displayName, { required: true })
    if (updateDisplayName.run(displayName, new Date().toISOString(), userId).changes !== 1) throw unauthenticated()
    const user = selectUser.get(userId)
    return { ...publicUser(user), updatedAt: user.updated_at }
  }

  // Local-only provisioning. Never silently promote a pre-existing account.
  identity.bootstrapAdmin = async (address, password) => {
    assertOpen()
    const email = normalizeEmail(address)
    const passwordHash = await hashPassword(validatePassword(password))
    return db.transaction(() => {
      const row = selectUserByEmail.get(email)
      if (row?.role === 'admin') return { created: false, user: publicUser(row) }
      if (row) throw httpError(409, 'EMAIL_EXISTS', '此邮箱已有账号，请核实身份后使用 make-admin。')
      if (db.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get()) {
        throw httpError(409, 'ADMIN_EXISTS', '首位管理员已存在，请使用管理后台。')
      }
      const now = new Date().toISOString()
      const id = randomUUID()
      insertAccount.run(id, email, passwordHash, email.split('@')[0].slice(0, 80), 'pro', now, now, null)
      updateRole.run('admin', now, id)
      return { created: true, user: publicUser(selectUser.get(id)) }
    }).immediate()
  }

  /** Operator entry point for scripts/make-admin.mjs. */
  identity.promoteAdmin = async (email) => {
    assertOpen()
    const row = selectUserByEmail.get(normalizeEmail(email))
    if (!row) throw httpError(404, 'USER_NOT_FOUND', '未找到该邮箱对应的账号。')
    updateRole.run('admin', new Date().toISOString(), row.id)
    return publicUser(selectUser.get(row.id))
  }

  // Operator entry point for scripts/bootstrap-admin.mjs. A first deploy must
  // be recoverable from the console when the stored password is unknown, so
  // the reset also revokes existing sessions instead of leaving them valid.
  identity.setPassword = async (email, password) => {
    assertOpen()
    const row = selectUserByEmail.get(normalizeEmail(email))
    if (!row) throw httpError(404, 'USER_NOT_FOUND', '未找到该邮箱对应的账号。')
    const passwordHash = await hashPassword(validatePassword(password))
    db.transaction(() => {
      updatePassword.run(passwordHash, new Date().toISOString(), row.id)
      deleteUserSessions.run(row.id)
    })()
    return publicUser(selectUser.get(row.id))
  }

  // The console-wide gate: anyone holding at least one capability may knock on
  // /api/admin/*. Each handler then asks for the capability it actually needs.
  identity.requireAdmin = (req) => {
    const session = identity(req)
    if (!isStaff(session.user?.role)) throw httpError(403, 'ADMIN_REQUIRED', '需要管理员权限。')
    return session
  }

  identity.requireCapability = (session, capability) => {
    if (!hasCapability(session.user?.role, capability)) throw httpError(403, 'FORBIDDEN', '没有执行该操作的权限。')
    return session
  }

  identity.listUsers = ({ q = '', page = 1, limit = 25 } = {}) => {
    assertOpen()
    const query = typeof q === 'string' ? q.trim().slice(0, 120) : ''
    const size = Number.isInteger(Number(limit)) && Number(limit) >= 1 && Number(limit) <= 100 ? Number(limit) : 25
    const current = Number.isInteger(Number(page)) && Number(page) >= 1 && Number(page) <= 10_000 ? Number(page) : 1
    const pattern = likePattern(query)
    const total = adminCount.get(query, pattern, pattern).total
    const rows = adminPage.all(query, pattern, pattern, size, (current - 1) * size)
    return {
      users: rows.map(row => ({ ...publicUser(row), conversationCount: row.conversation_count, totalTokens: row.total_tokens, bonusTokens: row.bonus_tokens })),
      total, page: current, limit: size,
    }
  }

  identity.setUserStatus = (id, status, actorId) => {
    assertOpen()
    if (!['active', 'disabled'].includes(status)) throw httpError(400, 'INVALID_STATUS', '状态只能是 active 或 disabled。')
    if (!id || id === actorId) throw httpError(409, 'CANNOT_DISABLE_SELF', '无法修改当前登录管理员自己的状态。')
    const row = selectUser.get(id)
    if (!row || !row.email) throw httpError(404, 'USER_NOT_FOUND', '未找到该账号。')
    db.transaction(() => {
      const now = new Date().toISOString()
      updateStatus.run(status, now, id)
      // Disabling takes effect immediately, including for already open sessions.
      if (status === 'disabled') deleteUserSessions.run(id)
    })()
    return publicUser(selectUser.get(id))
  }

  identity.setUserPlan = (id, plan, actorId) => {
    assertOpen()
    if (!['free', 'pro'].includes(plan)) throw httpError(400, 'INVALID_PLAN', '会员等级只能是 free 或 pro。')
    if (!id || id === actorId) throw httpError(409, 'CANNOT_CHANGE_OWN_PLAN', '无法修改当前登录管理员自己的会员等级。')
    const row = selectUser.get(id)
    if (!row || !row.email) throw httpError(404, 'USER_NOT_FOUND', '未找到该账号。')
    updatePlan.run(plan, new Date().toISOString(), id)
    return publicUser(selectUser.get(id))
  }

  identity.setUserRole = (id, role, actorId) => {
    assertOpen()
    // Not INVALID_ROLE: interest groups already use that code for their own member roles.
    if (!ROLES.includes(role)) throw httpError(400, 'INVALID_USER_ROLE', '角色只能是 user、operator 或 admin。')
    if (!id || id === actorId) throw httpError(409, 'CANNOT_CHANGE_OWN_ROLE', '无法修改当前登录账号自己的角色。')
    const row = selectUser.get(id)
    if (!row || !row.email) throw httpError(404, 'USER_NOT_FOUND', '未找到该账号。')
    if (role !== 'admin' && operators.has(row.email)) throw httpError(409, 'OPERATOR_EMAIL_LOCKED', '此管理员由测试环境指定。')
    // Open sessions need no attention: every request re-reads the role through
    // the session join, so a change applies to the next request either way.
    updateRole.run(role, new Date().toISOString(), id)
    return publicUser(selectUser.get(id))
  }

  identity.requestInvite = (req, input = {}) => {
    assertOpen()
    guard(req)
    const email = normalizeEmail(input.email)
    if (!selectUserByEmail.get(email)) inviteRequests.submit(email)
    // Never expose whether this mailbox has an account, a request or a code.
    return { accepted: true }
  }
  identity.inviteRequests = inviteRequests
  identity.invites = invites
  identity.flush = async () => { flushAll() }
  /**
   * Desktop mode: mirror the signed-in cloud account locally (same id, so local
   * conversations belong to it) and open a local session for the app window.
   * There is no local password; the cloud did the signing in.
   */
  identity.desktopSession = (account, res) => {
    assertOpen()
    if (!UUID.test(String(account?.id || '')) || !EMAIL.test(String(account?.email || ''))) throw httpError(400, 'INVALID_ACCOUNT', 'Invalid account')
    const now = new Date().toISOString()
    const created = db.transaction(() => {
      // The cloud owns identity. A local account holding this email under another id mirrors a
      // different cloud account (another server, or one deleted and registered again): it gives up
      // the email and its sessions, and its history stays on disk under its own id.
      const previous = selectUserByEmail.get(account.email)
      if (previous && previous.id !== account.id) {
        db.prepare('UPDATE users SET email = NULL, updated_at = ? WHERE id = ?').run(now, previous.id)
        deleteUserSessions.run(previous.id)
      }
      if (!selectUser.get(account.id)) insertAccount.run(account.id, account.email, null, String(account.displayName || account.email.split('@')[0]).slice(0, 80), account.plan === 'pro' ? 'pro' : 'free', now, now, now)
      else db.prepare('UPDATE users SET email = ?, plan = ?, updated_at = ? WHERE id = ?').run(account.email, account.plan === 'pro' ? 'pro' : 'free', now, account.id)
      return createSession(account.id, now)
    })()
    if (res) setCookie(res, created.token)
    return created.token
  }

  identity.close = async () => {
    if (closed) return
    flushAll()
    closed = true
    if (ownsDb) releaseDatabase(dataDir)
  }
  return identity
}
