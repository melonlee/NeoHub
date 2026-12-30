import { randomBytes } from 'node:crypto'
import { httpError } from './http.js'

// 32 symbols without 0/O/1/I, so a code read aloud or retyped stays valid.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const GROUP = '[A-HJ-NP-Z2-9]{4}'
export const INVITE_CODE = new RegExp(`^FAI-${GROUP}-${GROUP}-${GROUP}$`)
const MAX_BATCH = 50
const STATUSES = ['all', 'unused', 'used', 'revoked']
const PLANS = ['free', 'pro']

const invalidInvite = () => httpError(400, 'INVALID_INVITE', '邀请码无效、已被使用或已作废。')

/** 12 symbols × 5 bits = 60 random bits, grouped as FAI-XXXX-XXXX-XXXX. */
export function generateInviteCode() {
  const symbols = [...randomBytes(12)].map(byte => ALPHABET[byte & 31]).join('')
  return `FAI-${symbols.slice(0, 4)}-${symbols.slice(4, 8)}-${symbols.slice(8, 12)}`
}

export function normalizeInviteCode(value) {
  const code = typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, '') : ''
  return INVITE_CODE.test(code) ? code : ''
}

const statusOf = row => row.revoked_at ? 'revoked' : row.used_by ? 'used' : 'unused'

function publicInvite(row) {
  return {
    code: row.code, plan: row.plan, status: statusOf(row), createdAt: row.created_at,
    usedAt: row.used_at || null, revokedAt: row.revoked_at || null,
    usedBy: row.used_by ? { id: row.used_by, email: row.used_email || '', displayName: row.used_name || '' } : null,
  }
}

const STATUS_SQL = {
  all: '1 = 1',
  unused: 'i.used_by IS NULL AND i.revoked_at IS NULL',
  used: 'i.used_by IS NOT NULL',
  revoked: 'i.revoked_at IS NOT NULL',
}

export function createInviteStore(db) {
  const insert = db.prepare('INSERT INTO invite_codes (code, plan, created_by, created_at) VALUES (?, ?, ?, ?)')
  const select = db.prepare(`
    SELECT i.*, u.email AS used_email, u.display_name AS used_name
    FROM invite_codes i LEFT JOIN users u ON u.id = i.used_by WHERE i.code = ?`)
  const consume = db.prepare('UPDATE invite_codes SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL AND revoked_at IS NULL')
  const revoke = db.prepare('UPDATE invite_codes SET revoked_at = ? WHERE code = ? AND used_by IS NULL AND revoked_at IS NULL')
  const pages = Object.fromEntries(STATUSES.map(status => [status, {
    rows: db.prepare(`
      SELECT i.*, u.email AS used_email, u.display_name AS used_name
      FROM invite_codes i LEFT JOIN users u ON u.id = i.used_by
      WHERE ${STATUS_SQL[status]} ORDER BY i.created_at DESC, i.code DESC LIMIT ? OFFSET ?`),
    count: db.prepare(`SELECT COUNT(*) AS total FROM invite_codes i WHERE ${STATUS_SQL[status]}`),
  }]))

  return {
    generate({ count = 1, createdBy, plan = 'free' } = {}) {
      const size = Number(count)
      if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH) throw httpError(400, 'INVALID_INVITE_COUNT', `一次可生成 1–${MAX_BATCH} 个邀请码。`)
      if (!PLANS.includes(plan)) throw httpError(400, 'INVALID_INVITE_PLAN', '邀请码等级只能是免费会员或 Pro。')
      const now = new Date().toISOString()
      const codes = db.transaction(() => Array.from({ length: size }, () => {
        const code = generateInviteCode()
        insert.run(code, plan, createdBy || null, now)
        return code
      }))()
      return codes.map(code => publicInvite(select.get(code)))
    },

    list({ status = 'all', page = 1, limit = 25 } = {}) {
      const filter = STATUSES.includes(status) ? status : 'all'
      const size = Number.isInteger(Number(limit)) && Number(limit) >= 1 && Number(limit) <= 100 ? Number(limit) : 25
      const current = Number.isInteger(Number(page)) && Number(page) >= 1 && Number(page) <= 10_000 ? Number(page) : 1
      const { rows, count } = pages[filter]
      return {
        invites: rows.all(size, (current - 1) * size).map(publicInvite),
        total: count.get().total, page: current, limit: size, status: filter,
      }
    },

    revoke(value) {
      const code = normalizeInviteCode(value)
      const row = code && select.get(code)
      if (!row) throw httpError(404, 'INVITE_NOT_FOUND', '未找到该邀请码。')
      if (revoke.run(new Date().toISOString(), code).changes !== 1) throw httpError(409, 'INVITE_NOT_REVOCABLE', '只能作废尚未使用的邀请码。')
      return publicInvite(select.get(code))
    },

    /** Cheap pre-check so an unusable code fails before password hashing. */
    assertUsable(value) {
      const code = normalizeInviteCode(value)
      const row = code && select.get(code)
      if (!row || statusOf(row) !== 'unused') throw invalidInvite()
      return { code, plan: row.plan }
    },

    /** Must run inside the registration transaction; a code is spent at most once. */
    consume(code, userId, now) {
      if (consume.run(userId, now, code).changes !== 1) throw invalidInvite()
    },
  }
}
