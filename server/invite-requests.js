import { randomUUID } from 'node:crypto'
import { httpError } from './http.js'

const STATUSES = ['all', 'pending', 'approved', 'rejected']
const ACTIONS = ['approve', 'reject', 'reopen', 'mark_sent', 'regenerate']
const conflict = () => httpError(409, 'REQUEST_STATE_CONFLICT', '申请状态已变化，请刷新后重试。')
const bounded = (value, fallback, max) => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= max ? Number(value) : fallback

function publicRequest(row) {
  return {
    id: row.id, email: row.email, status: row.status, note: row.note,
    createdAt: row.created_at, updatedAt: row.updated_at,
    reviewedAt: row.reviewed_at, sentAt: row.sent_at,
    reviewedBy: row.reviewed_by ? { id: row.reviewed_by, email: row.reviewer_email } : null,
    invite: row.invite_code ? {
      code: row.invite_code, status: row.revoked_at ? 'revoked' : row.used_by ? 'used' : 'unused',
      usedAt: row.used_at, revokedAt: row.revoked_at,
      usedBy: row.used_by ? { id: row.used_by, email: row.used_email } : null,
    } : null,
  }
}

/** Private review records; public submission only receives an acknowledgement. */
export function createInviteRequestStore(db, invites) {
  const joined = `SELECT r.*, i.used_by, i.used_at, i.revoked_at, u.email AS used_email, a.email AS reviewer_email
    FROM invite_requests r LEFT JOIN invite_codes i ON i.code = r.invite_code
    LEFT JOIN users u ON u.id = i.used_by LEFT JOIN users a ON a.id = r.reviewed_by`
  const select = db.prepare(`${joined} WHERE r.id = ?`)
  const insert = db.prepare(`INSERT INTO invite_requests (id, email, created_at, updated_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING`)
  const save = db.prepare(`UPDATE invite_requests SET status = ?, note = ?, invite_code = ?,
    reviewed_by = ?, reviewed_at = ?, sent_at = ?, updated_at = ? WHERE id = ?`)
  const filterSql = "(? = 'all' OR r.status = ?) AND (? = '' OR r.email LIKE ? ESCAPE '\\')"
  const rows = db.prepare(`${joined} WHERE ${filterSql} ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`)
  const count = db.prepare(`SELECT COUNT(*) AS total FROM invite_requests r WHERE ${filterSql}`)

  const update = db.transaction((id, input, actorId) => {
    const row = select.get(id)
    if (!row) throw httpError(404, 'INVITE_REQUEST_NOT_FOUND', '未找到该申请。')
    const { action, note } = input
    if (action !== undefined && !ACTIONS.includes(action)) throw httpError(400, 'INVALID_REQUEST_ACTION', '无效的申请操作。')
    if (note !== undefined && (typeof note !== 'string' || note.length > 1000)) throw httpError(400, 'INVALID_REQUEST_NOTE', '备注最多 1000 个字符。')
    if (action === undefined && note === undefined) throw httpError(400, 'NOTHING_TO_UPDATE', '没有要修改的字段。')
    const now = new Date().toISOString()
    if (action === 'approve') {
      if (!['pending', 'approved'].includes(row.status)) throw conflict()
      if (row.status === 'pending') {
        row.invite_code = invites.generate({ count: 1, createdBy: actorId })[0].code
        row.status = 'approved'
        row.reviewed_by = actorId
        row.reviewed_at = now
      }
    } else if (action === 'reject') {
      if (row.status !== 'pending') throw conflict()
      row.status = 'rejected'
      row.reviewed_by = actorId
      row.reviewed_at = now
    } else if (action === 'reopen') {
      if (row.status !== 'rejected') throw conflict()
      row.status = 'pending'
      row.reviewed_by = null
      row.reviewed_at = null
    } else if (action === 'mark_sent') {
      if (row.status !== 'approved' || row.revoked_at || input.expectedInviteCode !== row.invite_code) throw conflict()
      row.sent_at ||= now
    } else if (action === 'regenerate') {
      if (row.status !== 'approved' || !row.revoked_at) throw conflict()
      row.invite_code = invites.generate({ count: 1, createdBy: actorId })[0].code
      row.reviewed_by = actorId
      row.reviewed_at = now
      row.sent_at = null
    }
    save.run(row.status, note === undefined ? row.note : note.trim(), row.invite_code,
      row.reviewed_by, row.reviewed_at, row.sent_at, now, id)
    return publicRequest(select.get(id))
  })

  return {
    // email is normalized and validated by the identity boundary.
    submit(email) {
      const now = new Date().toISOString()
      insert.run(randomUUID(), email, now, now)
    },
    list({ q = '', status = 'all', page = 1, limit = 25 } = {}) {
      const query = String(q).trim().slice(0, 254)
      const filter = STATUSES.includes(status) ? status : 'all'
      const current = bounded(page, 1, 10000), size = bounded(limit, 25, 100)
      const pattern = `%${query.replace(/[\\%_]/g, character => `\\${character}`)}%`
      const params = [filter, filter, query, pattern]
      return { requests: rows.all(...params, size, (current - 1) * size).map(publicRequest),
        total: count.get(...params).total, page: current, limit: size, status: filter }
    },
    update,
  }
}
