import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { httpError } from './http.js'

export const DEFAULT_PRO_WEEKLY_TOKENS = 500_000_000
export const DEFAULT_FREE_WEEKLY_TOKENS = 100_000_000
/** Lab-mode voice (Seeduplex) tokens per week; a Pro benefit, free accounts get none. */
export const DEFAULT_PRO_WEEKLY_VOICE_TOKENS = 20_000
/** Drawing is counted apart from tokens: free rolls weekly with the token week, Pro by calendar month (Beijing time). */
export const DEFAULT_FREE_WEEKLY_IMAGES = 5
export const DEFAULT_PRO_MONTHLY_IMAGES = 50
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const BEIJING_MS = 8 * 60 * 60 * 1000
export const MAX_WEEKLY_LIMIT = 1_000_000_000_000

const imagesExceeded = (plan, remaining, cadence = 'month') => {
  const span = cadence === 'week' ? '本周' : '这个月'
  const reset = cadence === 'week' ? '下周重置' : '下个月 1 号重置'
  return httpError(402, 'IMAGE_QUOTA_EXCEEDED', remaining > 0
    ? `${span}还能画 ${remaining} 张，这次要画的张数超出了，少画几张再试。`
    : plan === 'pro' ? `${span}的画图次数用完了，${reset}。` : `${span}的画图次数用完了。${reset}，升级 Pro 每月可以画 50 张。`)
}
const voiceExceeded = plan => plan === 'pro'
  ? httpError(402, 'VOICE_QUOTA_EXCEEDED', '本周的 Build 语音额度已用完，下周重置后可以继续。')
  : httpError(402, 'VOICE_NOT_INCLUDED', 'Build 语音是 Pro 权益，升级 Pro 后即可使用。')
const quotaExceeded = (available, required) => httpError(402, 'TOKEN_QUOTA_EXCEEDED', required == null
  ? '额度用完了，这次对话先停在这里。下周额度重置后可以继续。'
  : `剩下的额度不够这一步使用（还剩 ${available} token，这一步需要 ${required} token）。请等待下周重置或联系管理员。`)

/** Weeks roll every 7 days from the account's registration time. */
export function usagePeriod(anchorIso, now = Date.now()) {
  const anchor = Date.parse(anchorIso)
  const base = Number.isFinite(anchor) ? Math.min(anchor, now) : 0
  const start = base + Math.floor((now - base) / WEEK_MS) * WEEK_MS
  return { start: new Date(start).toISOString(), end: new Date(start + WEEK_MS).toISOString() }
}

/** The calendar month (Beijing time) that contains `now`, as UTC instants. */
export function imagePeriod(now = Date.now()) {
  const local = new Date(now + BEIJING_MS)
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - BEIJING_MS
  const end = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - BEIJING_MS
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() }
}

/** Pro draws per calendar month; free draws per rolling week, on the same anchor as its token allowance. */
export function imagePeriodFor(plan, anchorIso, now = Date.now()) {
  return plan === 'pro' ? imagePeriod(now) : usagePeriod(anchorIso, now)
}

/**
 * Two pools per account: a weekly plan allowance that rolls over, and a bonus
 * balance that never expires and is spent only after the week's
 * allowance is used up. Settled usage lives in SQLite; calls still in flight
 * are held in memory. Crash recovery of those holds is not implemented yet.
 * Guest sessions (local profile only) have no account to bill and are not metered.
 */
export function createTokenQuota(db, { weeklyTokens = DEFAULT_PRO_WEEKLY_TOKENS, freeWeeklyTokens = DEFAULT_FREE_WEEKLY_TOKENS, weeklyVoiceTokens = DEFAULT_PRO_WEEKLY_VOICE_TOKENS, freeWeeklyImages = DEFAULT_FREE_WEEKLY_IMAGES, proMonthlyImages = DEFAULT_PRO_MONTHLY_IMAGES, now = () => Date.now() } = {}) {
  if (!Number.isSafeInteger(weeklyTokens) || weeklyTokens < 0 || weeklyTokens > MAX_WEEKLY_LIMIT) throw new Error('Invalid weekly token allowance')
  if (!Number.isSafeInteger(freeWeeklyTokens) || freeWeeklyTokens < 0 || freeWeeklyTokens > MAX_WEEKLY_LIMIT) throw new Error('Invalid free weekly token allowance')
  const limits = { free: freeWeeklyTokens, pro: weeklyTokens }
  const selectUser = db.prepare("SELECT email, plan, created_at, bonus_tokens, weekly_token_limit FROM users WHERE id = ?")
  const updateWeeklyLimit = db.prepare('UPDATE users SET weekly_token_limit = ? WHERE id = ?')
  const selectPeriod = db.prepare('SELECT tokens FROM token_usage_periods WHERE user_id = ? AND period_start = ?')
  const addPeriod = db.prepare('INSERT INTO token_usage_periods (user_id, period_start, tokens) VALUES (?, ?, ?) ON CONFLICT(user_id, period_start) DO UPDATE SET tokens = tokens + excluded.tokens')
  const addLifetime = db.prepare('UPDATE users SET tokens_used = tokens_used + ? WHERE id = ?')
  const changeBonus = db.prepare('UPDATE users SET bonus_tokens = bonus_tokens + ? WHERE id = ?')
  const insertLedger = db.prepare('INSERT OR IGNORE INTO token_ledger (user_id, key, amount, reason, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
  const ledgerPage = db.prepare('SELECT key, amount, reason, metadata_json, created_at FROM token_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?')
  // Weekly holds belong to the reservation's original period. Bonus holds are
  // global because rewards do not expire. Keeping them on the reservation
  // itself also lets an old in-flight call settle after a weekly reset without
  // reducing the new period's available weekly allowance.
  const reservations = new Map()

  // Lab-mode voice: its own weekly pool, same rolling week as the model allowance.
  const selectVoice = db.prepare('SELECT tokens FROM voice_usage_periods WHERE user_id = ? AND period_start = ?')
  const addVoice = db.prepare('INSERT INTO voice_usage_periods (user_id, period_start, tokens) VALUES (?, ?, ?) ON CONFLICT(user_id, period_start) DO UPDATE SET tokens = tokens + excluded.tokens')
  const voiceLimits = { free: 0, pro: weeklyVoiceTokens }
  function voiceState(userId) {
    const row = selectUser.get(userId)
    if (!row) throw httpError(401, 'UNAUTHENTICATED', '请登录后继续。')
    const period = usagePeriod(row.created_at, now())
    const limit = voiceLimits[row.plan] ?? 0
    const used = selectVoice.get(userId, period.start)?.tokens || 0
    return { plan: row.plan, period, limit, used, remaining: Math.max(0, limit - used) }
  }

  // Drawing: its own pool, counted per week for free and per calendar month for Pro.
  // Pictures being drawn are held in memory so parallel requests cannot overdraw;
  // failed pictures are never counted.
  const selectImages = db.prepare('SELECT images FROM image_usage_periods WHERE user_id = ? AND period_start = ?')
  const addImages = db.prepare('INSERT INTO image_usage_periods (user_id, period_start, images) VALUES (?, ?, ?) ON CONFLICT(user_id, period_start) DO UPDATE SET images = images + excluded.images')
  const imageLimits = { free: freeWeeklyImages, pro: proMonthlyImages }
  const imageHolds = new Map()
  function imageState(userId) {
    const row = selectUser.get(userId)
    if (!row) throw httpError(401, 'UNAUTHENTICATED', '请登录后继续。')
    const cadence = row.plan === 'pro' ? 'month' : 'week'
    const period = imagePeriodFor(row.plan, row.created_at, now())
    const limit = imageLimits[row.plan] ?? 0
    const used = selectImages.get(userId, period.start)?.images || 0
    let reserved = 0
    for (const hold of imageHolds.values()) if (hold.userId === userId && hold.periodStart === period.start) reserved += hold.count
    return { plan: row.plan, cadence, metered: Boolean(row.email), period, limit, used, reserved, remaining: Math.max(0, limit - used - reserved) }
  }

  function state(userId) {
    const row = selectUser.get(userId)
    if (!row) throw httpError(401, 'UNAUTHENTICATED', '请登录后继续。')
    const period = usagePeriod(row.created_at, now())
    const limit = row.weekly_token_limit ?? limits[row.plan] ?? 0
    const used = selectPeriod.get(userId, period.start)?.tokens || 0
    let weeklyReserved = 0
    let bonusReserved = 0
    for (const reservation of reservations.values()) {
      if (reservation.userId !== userId) continue
      for (const allocation of reservation.allocations) {
        if (allocation.pool === 'weekly' && allocation.periodStart === period.start) weeklyReserved += allocation.amount
        if (allocation.pool === 'bonus') bonusReserved += allocation.amount
      }
    }
    return {
      row, period, limit, used, metered: Boolean(row.email),
      weeklyReserved,
      bonusReserved,
      weeklyRemaining: Math.max(0, limit - used - weeklyReserved),
      bonusRemaining: Math.max(0, row.bonus_tokens - bonusReserved),
    }
  }

  const credit = db.transaction((userId, amount, { key, reason, metadata } = {}) => {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw httpError(400, 'INVALID_TOKEN_AMOUNT', 'Token 数量必须是正整数。')
    if (typeof key !== 'string' || !key) throw httpError(400, 'LEDGER_KEY_REQUIRED', '账本业务键不能为空。')
    const inserted = insertLedger.run(userId, key, amount, String(reason || 'Credit').slice(0, 200), metadata ? JSON.stringify(metadata) : null, new Date(now()).toISOString()).changes === 1
    if (inserted) changeBonus.run(amount, userId)
    return inserted
  })

  function otherHolds(current) {
    let weekly = 0, bonus = 0
    for (const reservation of reservations.values()) {
      if (reservation.userId !== current.userId || reservation.id === current.id) continue
      for (const allocation of reservation.allocations) {
        if (allocation.pool === 'bonus') bonus += allocation.amount
        else if (reservation.periodStart === current.periodStart) weekly += allocation.amount
      }
    }
    return { weekly, bonus }
  }

  const settleUsage = db.transaction((reservation, tokens) => {
    addLifetime.run(tokens, reservation.userId)
    const row = selectUser.get(reservation.userId)
    const others = otherHolds(reservation)
    const used = selectPeriod.get(reservation.userId, reservation.periodStart)?.tokens || 0
    const limit = row.weekly_token_limit ?? limits[row.plan] ?? 0
    const reservedWeekly = reservation.allocations.find(value => value.pool === 'weekly')?.amount || 0
    // A refund from another call may have freed weekly allowance since this
    // reservation was taken. Spend it first, while honoring all other holds.
    // An admin lowering the allowance does not invalidate an existing hold.
    const weeklyCapacity = Math.max(reservedWeekly, limit - used - others.weekly, 0)
    const coveredWeekly = Math.min(tokens, weeklyCapacity)
    const bonus = Math.min(tokens - coveredWeekly, Math.max(0, row.bonus_tokens - others.bonus))
    // If reported usage exceeds every available pool, keep the full debit in
    // the original week, even above its limit. Never discard provider usage.
    const weekly = tokens - bonus
    if (bonus) {
      changeBonus.run(-bonus, reservation.userId)
      insertLedger.run(reservation.userId, `usage:${reservation.id}`, -bonus, 'Model usage', null, new Date(now()).toISOString())
    }
    if (weekly) addPeriod.run(reservation.userId, reservation.periodStart, weekly)
  })

  function release(reservation) {
    if (!reservation || !reservations.delete(reservation.id)) return false
    return true
  }

  return {
    usage(userId) {
      const current = state(userId)
      return {
        plan: current.row.plan,
        weekly: { limit: current.limit, custom: current.row.weekly_token_limit != null, used: current.used, reserved: current.weeklyReserved, remaining: current.weeklyRemaining, periodStart: current.period.start, resetsAt: current.period.end },
        bonus: { balance: current.row.bonus_tokens, reserved: current.bonusReserved, remaining: current.bonusRemaining },
        voice: (({ limit, used, remaining, period }) => ({ limit, used, remaining, resetsAt: period.end }))(voiceState(userId)),
        images: (({ plan, cadence, limit, used, reserved, remaining, period }) => ({ limit, used, reserved, remaining, cadence, resetsAt: period.end, hd: plan === 'pro' }))(imageState(userId)),
        available: current.weeklyRemaining + current.bonusRemaining,
      }
    },
    assertAvailable(userId) {
      const current = state(userId)
      if (current.metered && current.weeklyRemaining <= 0 && current.bonusRemaining <= 0) throw quotaExceeded()
    },
    reserve(userId, amount) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw httpError(400, 'INVALID_TOKEN_AMOUNT', 'Token 数量必须是正整数。')
      const current = state(userId)
      const weeklyAmount = current.metered ? Math.min(amount, current.weeklyRemaining) : amount
      const bonusAmount = current.metered ? amount - weeklyAmount : 0
      if (current.metered && bonusAmount > current.bonusRemaining) throw quotaExceeded(current.weeklyRemaining + current.bonusRemaining, amount)
      const allocations = [{ pool: 'weekly', amount: weeklyAmount, periodStart: current.period.start }]
      if (bonusAmount) allocations.push({ pool: 'bonus', amount: bonusAmount, periodStart: current.period.start })
      const reservation = {
        id: randomUUID(), userId, amount,
        pool: bonusAmount ? (weeklyAmount ? 'mixed' : 'bonus') : 'weekly',
        periodStart: current.period.start, allocations,
      }
      reservations.set(reservation.id, reservation)
      return structuredClone(reservation)
    },
    settle(reservation, actual) {
      if (!Number.isSafeInteger(actual) || actual < 0) throw httpError(400, 'INVALID_TOKEN_AMOUNT', 'Token 数量必须是 0 或正整数。')
      const canonical = reservation && reservations.get(reservation.id)
      if (!canonical) return
      settleUsage(canonical, actual)
      release(canonical)
    },
    release,
    /** Voice tokens are settled after each spoken turn, so the last turn may overrun slightly. */
    assertVoiceAvailable(userId) {
      const current = voiceState(userId)
      if (current.remaining <= 0) throw voiceExceeded(current.plan)
    },
    chargeVoice(userId, tokens) {
      if (Number.isSafeInteger(tokens) && tokens > 0) addVoice.run(userId, voiceState(userId).period.start, tokens)
      return voiceState(userId)
    },
    /** The account's plan and drawing allowance this period. */
    images: imageState,
    /** Holds `count` pictures until settleImages; throws when the period's allowance cannot cover them. */
    reserveImages(userId, count) {
      if (!Number.isSafeInteger(count) || count <= 0) throw httpError(400, 'INVALID_IMAGE_COUNT', '张数必须是正整数。')
      const current = imageState(userId)
      if (current.metered && count > current.remaining) throw imagesExceeded(current.plan, current.remaining, current.cadence)
      const hold = { id: randomUUID(), userId, count, periodStart: current.period.start, metered: current.metered }
      imageHolds.set(hold.id, hold)
      return { ...hold }
    },
    /** Counts the pictures actually drawn (in the period the hold was taken) and frees the hold. */
    settleImages(hold, drawn) {
      const canonical = hold && imageHolds.get(hold.id)
      if (!canonical) return
      imageHolds.delete(canonical.id)
      const count = Math.min(canonical.count, Number.isSafeInteger(drawn) && drawn > 0 ? drawn : 0)
      if (count && canonical.metered) addImages.run(canonical.userId, canonical.periodStart, count)
    },
    /** Admin override of one account's weekly allowance; null restores the plan default. */
    setWeeklyLimit(userId, value) {
      if (value !== null && (!Number.isSafeInteger(value) || value < 0 || value > MAX_WEEKLY_LIMIT)) throw httpError(400, 'INVALID_TOKEN_LIMIT', '每周额度必须是 0 到 1 万亿之间的整数。')
      const row = selectUser.get(userId)
      if (!row?.email) throw httpError(404, 'USER_NOT_FOUND', '未找到该账号。')
      updateWeeklyLimit.run(value, userId)
      return this.usage(userId)
    },
    /** Idempotent by key: crediting the same key twice adds the amount once. */
    credit,
    ledger(userId, limit = 50) {
      return ledgerPage.all(userId, Math.min(Math.max(1, limit), 200)).map(row => ({
        key: row.key, amount: row.amount, reason: row.reason, createdAt: row.created_at,
        ...(row.metadata_json ? { metadata: JSON.parse(row.metadata_json) } : {}),
      }))
    },
  }
}

/** Carry balances from the pre-SQLite JSON wallet once; the ledger key makes it idempotent. */
export async function importLegacyWallets(quota, db, dataDir) {
  let names
  try { names = await readdir(join(dataDir, 'wallets')) } catch (error) { if (error.code === 'ENOENT') return; throw error }
  const exists = db.prepare('SELECT 1 FROM users WHERE id = ?')
  for (const name of names.filter(value => value.endsWith('.json'))) {
    try {
      const wallet = JSON.parse(await readFile(join(dataDir, 'wallets', name), 'utf8'))
      const balance = Number.isSafeInteger(wallet?.balance) ? wallet.balance : 0
      if (balance > 0 && exists.get(wallet.userId)) quota.credit(wallet.userId, balance, { key: `legacy-wallet:${wallet.userId}`, reason: 'Legacy wallet import' })
    } catch { /* a damaged legacy wallet is left on disk for manual review */ }
  }
}
