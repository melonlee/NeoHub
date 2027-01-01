import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApplication } from '../server/app.js'
import { openDatabase, releaseDatabase } from '../server/database.js'
import { createLabGroups, searchTerms } from '../server/lab-groups.js'
import { LAB_GROUP_SEEDS } from '../server/lab-group-seeds.js'
import { extractPage, fetchSnapshot } from '../server/link-snapshot.js'
import { createCloudProxy } from '../server/cloud-proxy.js'

/** A model that streams a canned answer in small pieces and reports usage at the end. */
function fakeProvider(calls) {
  return {
    models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }),
    resolveModel: async requested => requested || 'test-model',
    async completion(body) {
      calls.push(body)
      await calls.gate
      const answer = calls.answer ?? '大概率是过拟合[1]。编号[9]没有对应的资料。'
      const encoder = new TextEncoder()
      const events = [...answer.match(/.{1,5}/gsu)].map(piece => `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`)
      events.push(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 300, completion_tokens: 40, total_tokens: 340 } })}\n\n`, 'data: [DONE]\n\n')
      return new Response(new ReadableStream({ start(controller) { for (const event of events) controller.enqueue(encoder.encode(event)); controller.close() } }), { headers: { 'content-type': 'text/event-stream' } })
    },
  }
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-groups-'))
  const dataDir = join(root, 'data')
  const calls = []
  const snapshots = []
  const app = await createApplication({
    mysql: await testMysql(),
    root, dataDir, host: '127.0.0.1', port: 0, model: { apiKey: 'test' },
    runtime: {}, maxConcurrentRuns: 1, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000,
    auth: { adminEmails: ['admin@example.com'], allowGuests: false },
  }, {
    runtime: { check: async () => ({ available: true }) },
    provider: fakeProvider(calls),
    linkSnapshot: async url => { snapshots.push(url); return { url, title: 'AKShare 文档', description: '开源的 Python 金融数据接口库', text: '日线行情接口的 adjust 参数：qfq 为前复权，hfq 为后复权。' } },
  })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const request = async (path, { cookie, body, method = body === undefined ? 'GET' : 'POST' } = {}) => {
    const response = await fetch(base + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  const admin = (await request('/api/auth/register', { body: { email: 'admin@example.com', password: 'test-password-123', displayName: 'Admin' } })).cookie
  const codes = (await request('/api/admin/invites', { cookie: admin, body: { count: 3, plan: 'pro' } })).data.invites.map(invite => invite.code)
  const account = async (email, displayName, inviteCode) => (await request('/api/auth/register', { body: { email, password: 'test-password-123', displayName, inviteCode } })).cookie
  const people = { admin, alice: await account('alice@example.com', '林舟', codes[0]), bob: await account('bob@example.com', '周屿', codes[1]), carol: await account('carol@example.com', '小北', codes[2]) }
  const sql = async (statement, ...params) => {
    const db = await openDatabase(dataDir)
    try { return db.prepare(statement).run(...params) } finally { releaseDatabase(dataDir) }
  }
  const settle = async (slug, cookie, id) => {
    for (let i = 0; i < 100; i++) {
      const message = (await request(`/api/groups/${slug}`, { cookie })).data.messages?.find(item => item.id === id)
      if (message && message.status !== 'streaming') return message
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('answer did not finish')
  }
  return { base, request, sql, settle, calls, snapshots, ...people }
}

const APPLICATION = { name: '量化兴趣小组', slug: 'quant-lab', description: '从一个交易想法到一份可信的回测。', field: 'quant', tags: '量化，回测', visibility: 'public', agentName: '量化助教', agentInstructions: '优先引用资料架，涉及个股时说明不构成投资建议。' }

async function liveGroup(context) {
  const { request, admin, alice } = context
  const applied = await request('/api/groups', { cookie: alice, body: APPLICATION })
  assert.equal(applied.status, 201)
  const approved = await request(`/api/admin/lab-groups/${applied.data.group.id}`, { cookie: admin, method: 'PATCH', body: { action: 'approve' } })
  assert.equal(approved.status, 200)
  return approved.data.group
}

test('only Pro accounts apply, one application waits at a time, and admins decide', async t => {
  const context = await fixture(t)
  const { request, sql, admin, alice, bob, carol } = context
  assert.equal((await request('/api/groups', { body: APPLICATION })).status, 401)
  await sql("UPDATE users SET plan = 'free' WHERE email = 'carol@example.com'")
  assert.equal((await request('/api/groups', { cookie: carol, body: APPLICATION })).data.error.code, 'PRO_REQUIRED')
  for (const [field, value, code] of [['slug', 'Bad Slug', 'INVALID_GROUP_SLUG'], ['slug', 'new', 'INVALID_GROUP_SLUG'], ['agentName', '量化 助教', 'INVALID_AGENT_NAME'], ['field', 'cooking', 'INVALID_GROUP_FIELD'], ['tags', 'a,b,c,d,e,f', 'INVALID_GROUP_TAGS'], ['name', '', 'INVALID_GROUP_NAME']]) {
    assert.equal((await request('/api/groups', { cookie: alice, body: { ...APPLICATION, [field]: value } })).data.error.code, code, `${field}=${value}`)
  }
  const applied = await request('/api/groups', { cookie: alice, body: APPLICATION })
  assert.equal(applied.status, 201)
  assert.equal(applied.data.group.status, 'pending')
  assert.deepEqual(applied.data.group.tags, ['量化', '回测'])
  assert.equal((await request('/api/groups', { cookie: alice, body: { ...APPLICATION, slug: 'quant-two' } })).data.error.code, 'APPLICATION_PENDING')
  assert.equal((await request('/api/groups', { cookie: bob, body: APPLICATION })).data.error.code, 'GROUP_SLUG_TAKEN')

  // A pending group is the owner's (and the admins') alone.
  assert.equal((await request('/api/groups/quant-lab')).status, 404)
  assert.equal((await request('/api/groups/quant-lab', { cookie: bob })).status, 404)
  assert.equal((await request('/api/groups/quant-lab', { cookie: alice })).data.role, 'owner')
  assert.equal((await request('/api/groups', { cookie: alice })).data.applications[0].status, 'pending')
  assert.equal((await request('/api/groups')).data.groups.length, 0)

  const queue = await request('/api/admin/lab-groups?status=pending', { cookie: admin })
  assert.equal(queue.data.counts.pending, 1)
  assert.equal(queue.data.groups[0].owner.email, 'alice@example.com')
  assert.equal(queue.data.groups[0].agentInstructions, APPLICATION.agentInstructions)
  assert.equal((await request('/api/admin/lab-groups', { cookie: bob })).status, 403)
  const id = applied.data.group.id
  assert.equal((await request(`/api/admin/lab-groups/${id}`, { cookie: admin, method: 'PATCH', body: { action: 'reject' } })).data.error.code, 'INVALID_REVIEW_NOTE')
  const rejected = await request(`/api/admin/lab-groups/${id}`, { cookie: admin, method: 'PATCH', body: { action: 'reject', note: '简介太短，补充一下小组聊什么。' } })
  assert.equal(rejected.data.group.status, 'rejected')
  assert.equal((await request('/api/groups', { cookie: alice })).data.applications[0].reviewNote, '简介太短，补充一下小组聊什么。')

  const resubmitted = await request('/api/groups/quant-lab', { cookie: alice, method: 'PATCH', body: { description: '从交易想法到可信的回测，一起读资料、跑策略。', resubmit: true } })
  assert.equal(resubmitted.data.group.status, 'pending')
  const approved = await request(`/api/admin/lab-groups/${id}`, { cookie: admin, method: 'PATCH', body: { action: 'approve' } })
  assert.equal(approved.data.group.status, 'active')
  assert.equal(approved.data.group.room, 'Q01')
  assert.equal((await request(`/api/admin/lab-groups/${id}`, { cookie: admin, method: 'PATCH', body: { action: 'approve' } })).data.error.code, 'INVALID_GROUP_STATE')

  const discover = await request('/api/groups?offset=-480')
  assert.equal(discover.data.groups.length, 1)
  assert.equal(discover.data.groups[0].members, 1)
  assert.equal(discover.data.groups[0].agentInstructions, undefined, 'visitors never see the assistant instructions')
  assert.equal(discover.data.mine, undefined)
  const detail = await request('/api/groups/quant-lab', { cookie: alice })
  assert.equal(detail.data.messages.at(-1).body, '小组通过审核，已上线')
  assert.equal(detail.data.group.inviteToken.length > 10, true)
})

test('visitors see a limited preview; members talk and the assistant answers from the shelf', async t => {
  const context = await fixture(t)
  const { request, settle, calls, alice, bob } = context
  await liveGroup(context)
  const notes = [
    ['新手最常见的 6 个坑', '1. 未来函数。\n2. 过拟合：在同一段数据上既挑参数又评估收益，回测越好看，实盘越差。\n3. 忽略交易成本。'],
    ['Walk-forward 分析', '把历史切成窗口，前段选参数，后段检验，再整体滚动。'],
    ['推荐书单', '《打开量化投资的黑箱》'],
    ['A 股交易成本', '印花税只在卖出时收 0.05%。'],
  ]
  for (const [title, body] of notes) assert.equal((await request('/api/groups/quant-lab/resources', { cookie: alice, body: { kind: 'note', title, body } })).status, 201)
  assert.equal((await request('/api/groups/quant-lab/resources', { cookie: bob, body: { kind: 'note', title: 'x', body: 'y' } })).data.error.code, 'GROUP_MANAGER_REQUIRED')

  // Visitors: the full table of contents, the first three opened, the rest locked.
  const preview = await request('/api/groups/quant-lab')
  assert.equal(preview.data.role, 'visitor')
  const shelfItems = preview.data.sections.flatMap(section => section.resources)
  assert.deepEqual(shelfItems.map(item => Boolean(item.locked)), [false, false, false, true])
  assert.equal(shelfItems[3].summary, undefined)
  assert.equal((await request(`/api/groups/quant-lab/resources/${shelfItems[3].id}`)).data.error.code, 'SIGN_IN_TO_VIEW')
  assert.equal((await request(`/api/groups/quant-lab/resources/${shelfItems[0].id}`)).data.resource.body.includes('过拟合'), true)
  assert.equal((await request('/api/groups/quant-lab/messages', { body: { body: 'hi' } })).status, 401)
  assert.equal((await request('/api/groups/quant-lab/events?after=0')).status, 401)

  assert.equal((await request('/api/groups/quant-lab/messages', { cookie: bob, body: { body: '你好' } })).data.error.code, 'GROUP_JOIN_REQUIRED')
  assert.equal((await request('/api/groups/quant-lab/members', { cookie: bob, body: {} })).data.role, 'member')

  let release
  calls.gate = new Promise(resolve => { release = resolve })
  const asked = await request('/api/groups/quant-lab/messages', { cookie: bob, body: { body: '@量化助教 回测收益很高但实盘亏钱，这算过拟合吗？' } })
  assert.equal(asked.status, 201)
  assert.deepEqual(asked.data.message.mentions, ['agent'])
  assert.equal(asked.data.answer.status, 'streaming')
  assert.equal((await request('/api/groups/quant-lab/messages', { cookie: bob, body: { body: '@量化助教 再问一个' } })).data.error.code, 'ANSWER_IN_PROGRESS')
  release()
  const answer = await settle('quant-lab', bob, asked.data.answer.id)
  assert.equal(answer.status, 'done')
  assert.equal(answer.body, '大概率是过拟合[1]。编号没有对应的资料。', 'markers without a source are dropped')
  assert.deepEqual(answer.citations.map(item => [item.n, item.title]), [[1, '新手最常见的 6 个坑']])
  assert.equal(answer.totalTokens, 340)
  assert.equal(answer.replyTo, asked.data.message.id)
  const prompt = calls.at(-1).messages
  assert.match(prompt[0].content, /量化助教/)
  assert.match(prompt[0].content, /优先引用资料架/)
  assert.match(prompt[1].content, /\[1\]《新手最常见的 6 个坑》（笔记）/)
  assert.match(prompt[1].content, /提问者：周屿/)
  assert.equal(calls.at(-1).stream, true)
  const usage = await request('/api/account/usage', { cookie: bob })
  assert.equal(usage.data.weekly.used, 340, 'the asker pays for the answer')

  // The visitor's preview is capped at the newest 20 messages.
  for (let i = 0; i < 22; i++) await context.sql("INSERT INTO lab_group_messages (id, group_id, seq, rev, author_id, kind, body, created_at) SELECT ?, id, last_seq + 1, last_seq + 1, owner_id, 'user', ?, ? FROM lab_groups WHERE slug = 'quant-lab'", `bulk-${i}`, `第 ${i} 条`, new Date().toISOString()).then(() => context.sql("UPDATE lab_groups SET last_seq = last_seq + 1 WHERE slug = 'quant-lab'"))
  const capped = await request('/api/groups/quant-lab')
  assert.equal(capped.data.messages.length, 20)
  assert.equal(capped.data.messages.at(-1).body, '第 21 条')
  assert.equal(capped.data.preview.messages >= 24, true)
})

test('private questions stay private until shared; owners collect answers onto the shelf', async t => {
  const context = await fixture(t)
  const { request, settle, alice, bob, carol } = context
  await liveGroup(context)
  await request('/api/groups/quant-lab/resources', { cookie: alice, body: { kind: 'note', title: '交易成本', body: '印花税只在卖出时收 0.05%，佣金按券商费率。' } })
  for (const cookie of [bob, carol]) await request('/api/groups/quant-lab/members', { cookie, body: {} })

  context.calls.answer = '卖出时收 0.05% 的印花税[1]。'
  const asked = await request('/api/groups/quant-lab/messages', { cookie: bob, body: { body: '印花税怎么收？', private: true } })
  assert.equal(asked.data.message.private, true)
  await settle('quant-lab', bob, asked.data.answer.id)
  const others = await request('/api/groups/quant-lab', { cookie: carol })
  assert.equal(others.data.messages.some(message => message.private || message.id === asked.data.message.id), false)
  assert.equal((await request(`/api/groups/quant-lab/shares/${asked.data.message.pairId}`, { cookie: carol, body: {} })).status, 404)

  const shared = await request(`/api/groups/quant-lab/shares/${asked.data.message.pairId}`, { cookie: bob, body: {} })
  assert.equal(shared.status, 200)
  assert.deepEqual(shared.data.messages.map(message => message.kind), ['system', 'user', 'agent'])
  assert.equal(shared.data.messages[0].body, '周屿分享了一段私下问答')
  const visible = (await request('/api/groups/quant-lab', { cookie: carol })).data.messages
  const tail = visible.slice(-3)
  assert.deepEqual(tail.map(message => message.id), shared.data.messages.map(message => message.id))
  assert.equal(tail.every(message => !message.private), true)

  assert.equal((await request(`/api/groups/quant-lab/messages/${asked.data.answer.id}/collect`, { cookie: bob, body: {} })).data.error.code, 'GROUP_MANAGER_REQUIRED')
  const collected = await request(`/api/groups/quant-lab/messages/${asked.data.answer.id}/collect`, { cookie: alice, body: {} })
  assert.equal(collected.status, 201)
  assert.equal(collected.data.resource.kind, 'qa')
  assert.equal(collected.data.resource.title, '印花税怎么收？')
  assert.equal((await request(`/api/groups/quant-lab/messages/${asked.data.answer.id}/collect`, { cookie: alice, body: {} })).data.error.code, 'ALREADY_SAVED')
  const shelf = (await request('/api/groups/quant-lab/resources', { cookie: carol })).data.sections
  assert.deepEqual(shelf.map(section => section.title), ['资料', '精选问答'])
  const qa = (await request(`/api/groups/quant-lab/resources/${collected.data.resource.id}`, { cookie: carol })).data.resource
  assert.equal(qa.answer, '卖出时收 0.05% 的印花税[1]。')
  assert.equal(qa.citations[0].title, '交易成本')

  // Authors delete their own messages; members cannot delete others'.
  assert.equal((await request(`/api/groups/quant-lab/messages/${asked.data.message.id}`, { cookie: carol, method: 'DELETE' })).data.error.code, 'MESSAGE_NOT_YOURS')
  assert.equal((await request(`/api/groups/quant-lab/messages/${asked.data.message.id}`, { cookie: bob, method: 'DELETE' })).status, 200)
  assert.equal((await request('/api/groups/quant-lab', { cookie: carol })).data.messages.some(message => message.id === asked.data.message.id), false)
})

test('links are saved as snapshots, Skills install for members, and sections keep their order', async t => {
  const context = await fixture(t)
  const { request, alice, bob, snapshots } = context
  await liveGroup(context)
  await request('/api/groups/quant-lab/members', { cookie: bob, body: {} })
  for (const url of ['http://127.0.0.1/admin', 'http://169.254.169.254/latest', 'file:///etc/passwd', 'http://intranet.local/x', 'not a url']) {
    assert.equal((await request('/api/groups/quant-lab/resources', { cookie: alice, body: { kind: 'link', url } })).data.error.code, 'INVALID_LINK', url)
  }
  const link = await request('/api/groups/quant-lab/resources', { cookie: alice, body: { kind: 'link', url: 'https://akshare.akfamily.xyz/' } })
  assert.equal(link.data.resource.fetchStatus, 'pending')
  let fetched
  for (let i = 0; i < 50 && fetched?.fetchStatus !== 'done'; i++) {
    await new Promise(resolve => setTimeout(resolve, 20))
    fetched = (await request(`/api/groups/quant-lab/resources/${link.data.resource.id}`, { cookie: bob })).data.resource
  }
  assert.deepEqual(snapshots, ['https://akshare.akfamily.xyz/'])
  assert.equal(fetched.title, 'AKShare 文档')
  assert.equal(fetched.domain, 'akshare.akfamily.xyz')
  assert.match(fetched.snapshot, /后复权/)

  const skillFile = Buffer.from('---\nname: backtest-report\ndescription: 读入每日收益，生成回测报告。\n---\n\n# 回测报告\n按步骤生成 HTML 报告。').toString('base64')
  const skill = await request('/api/groups/quant-lab/resources', { cookie: alice, body: { kind: 'skill', files: [{ path: 'backtest-report/SKILL.md', contentBase64: skillFile }] } })
  assert.equal(skill.status, 201)
  assert.equal(skill.data.resource.skill.name, 'backtest-report')
  assert.equal((await request('/api/groups/quant-lab/resources', { cookie: alice, body: { kind: 'skill', files: [{ path: 'SKILL.md', contentBase64: skillFile }] } })).data.error.code, 'SKILL_ALREADY_SHELVED')
  const installed = await request(`/api/groups/quant-lab/resources/${skill.data.resource.id}/install`, { cookie: bob, body: {} })
  assert.equal(installed.status, 201)
  assert.ok((await request('/api/skills', { cookie: bob })).data.skills.some(item => item.name === 'backtest-report'))
  assert.equal((await request(`/api/groups/quant-lab/resources/${skill.data.resource.id}/install`, { cookie: bob, body: {} })).data.error.code, 'SKILL_EXISTS')
  const builtin = (await request('/api/skills', { cookie: alice })).data.skills.find(item => item.builtin)
  const shelved = await request('/api/groups/quant-lab/resources', { cookie: alice, body: { kind: 'skill', skillId: builtin.id } })
  assert.equal(shelved.data.resource.skill.builtin, true)
  assert.equal((await request(`/api/groups/quant-lab/resources/${shelved.data.resource.id}/install`, { cookie: bob, body: {} })).data.error.code, 'SKILL_BUILTIN')

  const tools = (await request('/api/groups/quant-lab/sections', { cookie: alice, body: { title: '工具' } })).data.section
  assert.equal((await request(`/api/groups/quant-lab/resources/${skill.data.resource.id}`, { cookie: alice, method: 'PATCH', body: { sectionId: tools.id } })).status, 200)
  await request(`/api/groups/quant-lab/sections/${tools.id}`, { cookie: alice, method: 'PATCH', body: { position: 0 } })
  const sections = (await request('/api/groups/quant-lab/resources', { cookie: bob })).data.sections
  assert.deepEqual(sections.map(section => section.title), ['工具', '资料'])
  assert.deepEqual(sections[0].resources.map(item => item.title), ['backtest-report'])
  assert.equal((await request(`/api/groups/quant-lab/sections/${tools.id}`, { cookie: alice, method: 'DELETE' })).data.error.code, 'SECTION_NOT_EMPTY')
  assert.equal((await request(`/api/groups/quant-lab/resources/${skill.data.resource.id}`, { cookie: alice, method: 'DELETE' })).status, 200)
  assert.equal((await request(`/api/groups/quant-lab/sections/${tools.id}`, { cookie: alice, method: 'DELETE' })).status, 200)
})

test('the event stream replays changes after its cursor, then streams live ones', async t => {
  const context = await fixture(t)
  const { base, request, alice, bob } = context
  await liveGroup(context)
  await request('/api/groups/quant-lab/members', { cookie: bob, body: {} })
  const cursor = (await request('/api/groups/quant-lab', { cookie: bob })).data.cursor
  await request('/api/groups/quant-lab/messages', { cookie: alice, body: { body: '先发的一条' } })
  const controller = new AbortController()
  const response = await fetch(`${base}/api/groups/quant-lab/events?after=${cursor}`, { headers: { Cookie: bob }, signal: controller.signal })
  assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let received = ''
  const until = async pattern => {
    while (!pattern.test(received)) {
      const { value, done } = await reader.read()
      if (done) throw new Error('stream ended')
      received += decoder.decode(value, { stream: true })
    }
  }
  await until(/先发的一条/)
  await request('/api/groups/quant-lab/messages', { cookie: alice, body: { body: '实时的一条' } })
  await until(/实时的一条/)
  assert.match(received, /^id: \d+$/m)
  controller.abort()
})

test('archived groups are read-only for members and gone for everyone else', async t => {
  const context = await fixture(t)
  const { request, admin, alice, bob, carol } = context
  const group = await liveGroup(context)
  await request('/api/groups/quant-lab/members', { cookie: bob, body: {} })
  assert.equal((await request(`/api/admin/lab-groups/${group.id}`, { cookie: admin, method: 'PATCH', body: { action: 'archive', note: '长期没有活动' } })).data.group.status, 'archived')
  assert.equal((await request('/api/groups/quant-lab')).status, 404)
  assert.equal((await request('/api/groups/quant-lab', { cookie: carol })).status, 404)
  assert.equal((await request('/api/groups/quant-lab', { cookie: bob })).data.group.status, 'archived')
  assert.equal((await request('/api/groups/quant-lab/messages', { cookie: bob, body: { body: '还在吗' } })).data.error.code, 'GROUP_NOT_ACTIVE')
  assert.equal((await request('/api/groups/quant-lab', { cookie: alice, method: 'PATCH', body: { name: '改名' } })).data.error.code, 'GROUP_NOT_ACTIVE')
  assert.equal((await request('/api/groups', { cookie: bob })).data.mine[0].status, 'archived')
  assert.equal((await request(`/api/admin/lab-groups/${group.id}`, { cookie: admin, method: 'PATCH', body: { action: 'restore' } })).data.group.room, 'Q01', 'a restored group keeps its room')
})

test('private groups are reachable only through their invite link', async t => {
  const context = await fixture(t)
  const { request, admin, alice, bob } = context
  const applied = await request('/api/groups', { cookie: alice, body: { ...APPLICATION, slug: 'quiet-room', visibility: 'private' } })
  await request(`/api/admin/lab-groups/${applied.data.group.id}`, { cookie: admin, method: 'PATCH', body: { action: 'approve' } })
  assert.equal((await request('/api/groups')).data.groups.length, 0)
  assert.equal((await request('/api/groups/quiet-room', { cookie: bob })).status, 404)
  const token = (await request('/api/groups/quiet-room', { cookie: alice })).data.group.inviteToken
  assert.equal((await request('/api/groups/quiet-room/members', { cookie: bob, body: { invite: 'wrong' } })).status, 404)
  const invited = await request(`/api/groups/quiet-room?invite=${token}`, { cookie: bob })
  assert.equal(invited.data.role, 'invited')
  assert.deepEqual(invited.data.messages, [])
  assert.equal((await request('/api/groups/quiet-room/members', { cookie: bob, body: { invite: token } })).data.role, 'member')
  const reset = await request('/api/groups/quiet-room/invite', { cookie: alice, body: {} })
  assert.notEqual(reset.data.inviteToken, token)
})

test('search terms split Chinese questions into trigram runs', () => {
  assert.deepEqual(searchTerms('@量化助教 过拟合吗'), ['过拟合', '拟合吗'])
  assert.deepEqual(searchTerms('What is walk-forward?'), ['what', 'walk-forward'])
})

test('page extraction keeps readable text and drops scripts and navigation', () => {
  const page = extractPage('<html><head><title>AKShare &amp; 数据</title><meta name="description" content="金融数据接口"></head><body><nav>菜单</nav><main><h1>复权</h1><p>qfq 为前复权</p><script>alert(1)</script><ul><li>hfq</li></ul></main></body></html>')
  assert.equal(page.title, 'AKShare & 数据')
  assert.equal(page.description, '金融数据接口')
  assert.equal(page.text, '复权\nqfq 为前复权\n- hfq')
})

test('snapshots refuse private destinations, including through redirects', async () => {
  await assert.rejects(fetchSnapshot('http://10.0.0.5/'), { code: 'LINK_NOT_PUBLIC' })
  const redirecting = async url => (url.hostname === 'example.com' ? { redirect: new URL('http://127.0.0.1/secret') } : { type: 'text/html', body: Buffer.from('<title>x</title>') })
  await assert.rejects(fetchSnapshot('https://example.com/', { fetchPage: redirecting }), { code: 'LINK_NOT_PUBLIC' })
  const plain = await fetchSnapshot('https://example.com/a.txt', { fetchPage: async () => ({ type: 'text/plain; charset=utf-8', body: Buffer.from('第一行\r\n\r\n\r\n第二行') }) })
  assert.equal(plain.text, '第一行\n\n第二行')
})

test('the desktop forwards groups to the cloud and leaves their event streams open', async () => {
  const seen = []
  const proxy = createCloudProxy({ url: 'https://cloud.example', token: () => 'token-1234567890abcdef', fetchImpl: async (url, init) => {
    seen.push([String(url), init.headers.Authorization])
    return new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } })
  } })
  const chunks = []
  const res = { headers: {}, writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers) }, write(chunk) { chunks.push(Buffer.from(chunk).toString()) }, end() { this.ended = true }, once() {} }
  const req = { method: 'GET', headers: { accept: 'text/event-stream' } }
  assert.equal(await proxy.route(req, res, '/api/groups/quant-lab/events', '?after=3'), true)
  assert.deepEqual(seen, [['https://cloud.example/api/groups/quant-lab/events?after=3', 'Bearer token-1234567890abcdef']])
  assert.equal(res.headers['X-Accel-Buffering'], 'no')
  assert.equal(chunks.join(''), 'data: {}\n\n')
  assert.equal(await proxy.route(req, res, '/api/runs', ''), false)
})

test('example groups are written once, with answers citing their own shelf', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-group-seeds-'))
  t.after(async () => { releaseDatabase(dataDir); await rm(dataDir, { recursive: true, force: true }) })
  const db = await openDatabase(dataDir, await testMysql())
  const open = () => createLabGroups({ db, dataDir, provider: {}, tokenQuota: {}, skills: {}, seed: true })
  const groups = open()
  open()
  const listed = groups.discover(null, 0).groups
  assert.equal(listed.length, LAB_GROUP_SEEDS.length, 'a second start writes nothing more')
  assert.deepEqual(listed.map(group => group.room), ['A01', 'Q01', 'S01', 'C01', 'L01', 'H01'])
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id LIKE 'seed-person-%' AND (email IS NOT NULL OR status != 'disabled')").get().n, 0, 'placeholder members cannot sign in')
  const { messages } = groups.detail(null, 'quant-101')
  const answer = messages.find(message => message.kind === 'agent' && message.savedResourceId)
  assert.ok(answer.citations.length > 0)
  for (const citation of answer.citations) assert.ok(answer.body.includes(`[${citation.n}]`))
  const shelf = groups.shelf(null, 'quant-101').sections.flatMap(section => section.resources.map(resource => resource.id))
  assert.ok(answer.citations.every(citation => shelf.includes(citation.resourceId)))
  assert.ok(shelf.includes(answer.savedResourceId), 'the featured answer is on the shelf')
})

const workflow = async t => {
  const c = await fixture(t)
  const group = await liveGroup(c)
  const api = (cookie, path, body, method) => c.request('/api/groups/quant-lab' + path, { cookie, body, method })
  await api(c.bob, '/members', {})
  return { ...c, group, api }
}

test('submissions are isolated until approval and never expose a library path or draft', async t => {
  const { api, alice, bob, carol } = await workflow(t)
  assert.equal((await api(carol, '/submissions', { title:'file', body:'text' })).status, 403)
  const post = { title:'art', body:'private script', image:'data:image/png;base64,SGVsbG8=' }
  assert.equal((await api(bob, '/submissions', post)).status, 400)
  const { readFile } = await import('node:fs/promises')
  post.image = 'data:image/jpeg;base64,' + (await readFile(new URL('../examples/starlight/train.jpg', import.meta.url))).toString('base64')
  const { data: { id } } = await api(bob, '/submissions', { ...post, path:'/private', prompt:'secret' })
  assert.ok(id)
  const url = '/submissions/' + id
  assert.equal((await api(bob, url)).status, 403)
  assert.equal((await api(bob, url, { action:'approve' })).status, 403)
  assert.equal((await api(alice, '/submissions')).data.items.length, 1)
  assert.deepEqual((await api(alice, url)).data.item, { id, title:'art', body:'art', image:post.image })
  assert.equal((await api(carol, '')).data.sections[0].resources.length, 0)
  const result = await api(alice, url, { action:'approve' })
  const resource = (await api(bob, '/resources/' + result.data.resourceId)).data.resource
  assert.equal(resource.image, post.image)
  assert.equal(resource.submission, true)
  assert.doesNotMatch(JSON.stringify({ ...resource, image:null }), /private|secret/)
  assert.equal((await api(alice, url)).status, 404)
  const draft = (await api(bob, '/submissions', { title:'draft', body:'draft text' })).data
  await api(alice, '/submissions/' + draft.id, { action:'reject' })
  assert.equal((await api(alice, '/submissions/' + draft.id)).status, 404)
  assert.equal((await api(bob, '')).data.sections[0].resources.length, 1)
})

test('citations locate distant passages and a stale edit cannot overwrite a new version', async t => {
  const { api, alice, bob, settle, calls } = await workflow(t)
  const body = '背景资料'.repeat(1200) + '\n独家约定：过拟合的判断规则'
  const { resource } = (await api(alice, '/resources', { kind:'note', title:'研究报告', body })).data
  const answer = (await api(bob, '/messages', { body:'@量化助教 过拟合的判断规则' })).data.answer
  const ref = (await settle('quant-lab', bob, answer.id)).citations[0]
  assert.equal(ref.version, resource.version)
  const url = '/resources/' + resource.id
  const passage = url + '?chunk=' + ref.chunks[0]
  assert.match((await api(bob, passage)).data.resource.passages[0], /独家约定/)
  const edit = { version:ref.version, title:'新报告', body:'过拟合的判断规则已经更新' }
  const result = await api(alice, url, edit, 'PATCH')
  assert.notEqual(result.data.resource.version, ref.version)
  assert.equal((await api(alice, url, edit, 'PATCH')).status, 409)
  assert.equal((await api(bob, '/history/' + resource.id)).status, 403)
  assert.equal((await api(alice, '/history/' + resource.id)).data.versions[0].body, body)
  const newer = (await api(bob, '/messages', { body:'@量化助教 过拟合的判断规则' })).data.answer
  await settle('quant-lab', bob, newer.id)
  assert.match(calls.at(-1).messages[1].content, /判断规则已经更新/)
  assert.doesNotMatch(calls.at(-1).messages[1].content, /独家约定/)
  await api(alice, url, undefined, 'DELETE')
  assert.equal((await api(bob, passage)).status, 404)
})

test('context, digests and read cursors respect visibility across 100+ messages', async t => {
  const { api, sql, group, alice, bob, carol, calls, settle } = await workflow(t)
  const sent = (await api(alice, '/messages', { body:'第一天决定周五见' })).data.message
  const secret = (await api(bob, '/messages', { body:'secret', private:true })).data
  await settle('quant-lab', bob, secret.answer.id)
  assert.equal((await api(alice, '/context/' + secret.message.id)).status, 404)
  const removed = (await api(alice, '/messages', { body:'tombstone' })).data.message
  await api(alice, '/messages/' + removed.id, undefined, 'DELETE')
  for (let i = 1; i <= 106; i++) {
    await sql(`INSERT INTO lab_group_messages(id,group_id,seq,rev,kind,body,created_at)
      SELECT ?,id,last_seq+?,last_seq+?,'user',?,updated_at FROM lab_groups WHERE id=?`,
      'm' + i, i, i, 'message ' + i, group.id)
  }
  await sql('UPDATE lab_groups SET last_seq=last_seq+106 WHERE id=?', group.id)
  assert.ok(!(await api(alice, '')).data.messages.some(m => m.id === sent.id))
  const { messages } = (await api(alice, '/context/' + sent.id)).data
  assert.ok(messages.some(m => m.id === sent.id))
  assert.doesNotMatch(JSON.stringify(messages), /secret|tombstone/)
  assert.equal((await api(carol, '/digest', {})).status, 403)
  const before = calls.length
  const preview = (await api(bob, '/digest', {})).data
  assert.equal(preview.count, 100)
  assert.equal(preview.more, true)
  assert.equal(calls.length, before)
  calls.answer = JSON.stringify([{ kind:'decision', source:1, text:'周五见' }, { kind:'question', source:101, text:'invalid' }])
  const digest = (await api(bob, '/digest', { generate:true })).data
  assert.deepEqual(digest.items, [{ kind:'decision', text:'周五见', id:sent.id }])
  assert.doesNotMatch(calls.at(-1).messages[1].content, /secret|tombstone/)
  assert.equal((await api(bob, '/digest', {})).data.count, 100)
  assert.equal((await api(bob, '/digest', { mark:true, seq:digest.seq, at:digest.at })).status, 200)
  assert.equal((await api(bob, '/digest', {})).data.count, 7)
  assert.equal((await api(alice, '/digest', {})).data.count, 100)
})

test('group templates include only selected notes and imports require review', async t => {
  const { api, request, alice, bob } = await workflow(t)
  const note = (await api(alice, '/resources', { kind:'note', title:'说明', body:'可以公开' })).data.resource
  await api(alice, '/messages', { body:'private member details' })
  assert.equal((await api(bob, '/template', {})).status, 403)
  assert.equal((await api(alice, '/template', {})).data.sections[0].notes.length, 0)
  const template = (await api(alice, '/template', { noteIds:[note.id] })).data
  assert.doesNotMatch(JSON.stringify(template), /invite|private member|email|owner|messages/)
  const create = sections => request('/api/groups', { cookie:bob, body:{ ...template, slug:'second-group', visibility:'private', template:{ format:template.format, sections } } })
  assert.equal((await create([{ title:'资料', notes:[{ title:'a', body:'b', url:'x' }] }])).status, 400)
  assert.equal((await create(template.sections)).data.group.status, 'pending')
  const imported = await request('/api/groups/second-group', { cookie:bob })
  assert.equal(imported.data.sections[0].resources[0].summary, '可以公开')
  assert.equal((await request('/api/groups/second-group', { cookie:alice })).status, 404)
})

test('reviewed memory survives unrelated questions, expires on edit and stays out of unconfirmed answers', async t => {
  const fx = await fixture(t)
  const { request, alice, bob, carol, calls, settle } = fx
  await liveGroup(fx)
  const call = (cookie, path, body, method) => request('/api/groups/quant-lab/' + path, { cookie, body, method })
  await call(bob, 'members', {})
  const note = (await call(alice, 'resources', { kind: 'note', title: '截止时间', body: '星期三前发给编辑' })).data.resource
  const path = 'memory/' + note.id
  const pin = { enabled: true, version: note.version }
  assert.equal((await call(bob, path, pin)).status, 403)
  assert.equal((await call(carol, 'memory')).status, 403)
  assert.equal((await call(alice, path, pin)).data.items[0].reviewer, '林舟')
  const ask = async () => {
    const { data } = await call(bob, 'messages', { body: '@量化助教 how do we handle the schedule?', standalone: true })
    await settle('quant-lab', bob, data.answer.id)
    return 'evidence/' + data.answer.id
  }
  const first = await ask()
  assert.match(calls.at(-1).messages[1].content, /小组记忆.*\n星期三前发给编辑/)
  assert.equal((await call(carol, first)).status, 403)
  const { sources, turns } = (await call(bob, first)).data
  assert.equal(turns.length, 0)
  assert.ok(sources[0].memory && sources[0].cited)
  assert.equal(sources[0].version, note.version)
  await call(alice, path, { ...pin, enabled: false })
  assert.ok((await call(bob, first)).data.sources[0].released)
  await ask()
  assert.doesNotMatch(calls.at(-1).messages[1].content, /星期三|小组记忆/)
  await call(alice, path, pin)
  const next = (await call(alice, 'resources/' + note.id, { version: note.version, body: '星期四前交付' }, 'PATCH')).data.resource
  assert.equal((await call(bob, 'memory')).data.items.length, 0)
  assert.equal((await call(alice, path, pin)).status, 409)
  const stale = (await call(bob, first)).data.sources[0]
  assert.ok(stale.stale)
  assert.equal(stale.body, undefined)
  await call(alice, path, { ...pin, version: next.version })
  await call(alice, 'resources/' + note.id, undefined, 'DELETE')
  assert.ok((await call(bob, first)).data.sources[0].unavailable)
  assert.deepEqual((await call(alice, 'memory')).data.items, [])
  for (let i = 1; i <= 6; i++) {
    const { data: { resource } } = await call(alice, 'resources', { kind: 'note', title: '约定' + i, body: '字'.repeat(i === 6 ? 601 : 600) })
    const response = await call(alice, 'memory/' + resource.id, { enabled: true, version: resource.version })
    if (i <= 5) assert.equal(response.data.items.length, i)
    else assert.equal(response.data.error.code, 'MEMORY_TOO_LONG')
  }
})

test('ambiguous instructions wait before posting or charging, and a chosen thread excludes other discussions and private pairs', async t => {
  const fx = await fixture(t)
  await liveGroup(fx)
  const { request, alice, bob, calls, settle, sql } = fx
  const call = (cookie, path, body, method) => request('/api/groups/quant-lab/' + path, { cookie, body, method })
  await call(bob, 'members', {})
  const send = async (cookie, body, extra) => (await call(cookie, 'messages', { body, ...extra })).data
  const secret = await send(bob, '只有自己知道的私密要求', { private: true })
  await settle('quant-lab', bob, secret.answer.id)
  assert.equal((await call(alice, 'evidence/' + secret.answer.id)).status, 404)
  assert.equal((await call(bob, 'messages', { body: 'public reply', replyTo: secret.message.id })).status, 404)
  const root = (await send(alice, '蓝色封面旧方案')).message
  await send(alice, '另一个项目用红色封面')
  const size = async () => (await call(bob, 'messages')).data.messages.length
  const count = await size()
  for (const phrase of ['把这个改一下', 'revise it']) {
    const pending = await send(bob, '@量化助教 ' + phrase)
    assert.equal(pending.clarification.choices[1].id, root.id)
    assert.doesNotMatch(JSON.stringify(pending), /私密/)
    assert.equal(await size(), count)
    assert.equal(calls.length, 1)
  }
  await sql('UPDATE lab_groups SET last_seq=last_seq+40 WHERE slug=?', 'quant-lab')
  for (let i = 1; i <= 40; i++) await sql(`INSERT INTO lab_group_messages(id,group_id,seq,rev,kind,body,created_at)
    SELECT ?,id,last_seq-?,last_seq-?,'user',?,updated_at FROM lab_groups WHERE slug=?`,
    'discussion-' + i, 40 - i, 40 - i, '无关话题' + i, 'quant-lab')
  const follow = (await send(alice, '用第二版标题', { replyTo: root.id })).message
  const result = await send(bob, '@量化助教 把这个改一下', { replyTo: follow.id })
  await settle('quant-lab', bob, result.answer.id)
  const prompt = calls.at(-1).messages[1].content
  assert.match(prompt, /蓝色封面旧方案.*用第二版标题/)
  assert.doesNotMatch(prompt, /无关话题|红色封面|私密/)
  const url = 'evidence/' + result.answer.id
  const context = (await call(alice, url)).data
  assert.equal(context.mode, 'thread')
  assert.deepEqual(context.turns.map(row => row.id), [root.id, follow.id])
  await call(alice, 'messages/' + root.id, undefined, 'DELETE')
  assert.deepEqual((await call(bob, url)).data.turns[0], { unavailable: true })
  await call(alice, 'messages/' + result.answer.id, undefined, 'DELETE')
  assert.equal((await call(bob, url)).status, 404)
})

test('project review checks membership, source visibility, revisions and append-only restores', async t => {
  const {api,alice,bob,carol,settle} = await workflow(t)
  const start = await api(alice,'/projects',{action:'create',title:'Expo'})
  assert.equal(start.status,200)
  const path = '/projects/'+start.data.id
  const post = (cookie,revision,action,extra={}) => api(cookie,path,{revision,action,...extra})
  assert.equal((await api(carol,path)).status,403)
  const hidden = (await api(bob,'/messages',{body:'personal',private:true})).data
  await settle('quant-lab',bob,hidden.answer.id)
  assert.equal((await post(bob,1,'task',{title:'Hidden',messageId:hidden.message.id})).status,400)
  const source = (await api(bob,'/messages',{body:'A public idea'})).data.message
  const task = (await post(alice,1,'task',{title:'Edit',messageId:source.id})).data.tasks[0]
  assert.equal(task.messageId,source.id)
  const args = {taskId:task.id}
  assert.equal((await post(bob,2,'claim',args)).status,200)
  assert.equal((await post(alice,2,'claim',args)).status,409)
  assert.equal((await post(alice,3,'submit',args)).status,403)
  assert.equal((await post(bob,3,'submit',args)).status,200)
  assert.equal((await post(bob,4,'accept',args)).status,403)
  assert.equal((await post(alice,4,'accept',args)).data.tasks[0].state,'done')
  const name = 'intro.md'
  assert.equal((await post(bob,5,'write',{name,body:'first',...args})).status,200)
  assert.equal((await post(alice,6,'approve',{name})).status,200)
  assert.equal((await post(bob,7,'write',{name,body:'second'})).status,200)
  assert.equal((await post(bob,8,'restore',{name,version:1})).status,403)
  const file = (await post(alice,8,'restore',{name,version:1})).data.files[0]
  assert.deepEqual(file.versions.map(v=>v.body),['first','second','first'])
  assert.equal(file.approved,1)
  assert.equal(file.versions[2].restoredFrom,1)
  assert.equal(file.versions[2].author.id,file.versions[0].author.id)
  assert.notEqual(file.versions[2].restoredBy.id,file.versions[2].author.id)
  assert.ok(!(await api(alice,'/projects')).data.projects[0].files[0].versions)
})

test('structured memory handles expiration, replacement, conflicting requests and multiple targets',async t=>{
  const {api,alice,bob,settle,calls} = await workflow(t)
  async function note(body) {
    return (await api(alice,'/resources',{kind:'note',title:'Theme',body})).data.resource
  }
  const old = await note('蓝色主题')
  const pin = (n,opts={})=>api(alice,'/memory/'+n.id,{version:n.version,category:'preference',enabled:true,...opts})
  assert.equal((await pin(old,{expiresAt:'2020-01-01T00:00:00.000Z'})).status,400)
  assert.equal((await pin(old)).data.items[0].category,'preference')
  const send = (body,extra={})=>api(bob,'/messages',{body,...extra})
  for (const q of ['把它改成适合手机的版本','按上一版的配色，保留这版的文案','make that one mobile friendly']) {
    assert.ok((await send('@量化助教 '+q)).data.clarification.choices)
  }
  const q = '@量化助教 改成橙色主题'
  const {conflicts} = (await send(q)).data.clarification
  assert.equal(conflicts[0].id,old.id)
  assert.equal(calls.length,0)
  const a = (await send('Topic one')).data.message.id
  const b = (await send('Topic two')).data.message.id
  const opts = {replyTo:a,references:[b],overrides:conflicts}
  const reply = (await send(q,opts)).data.answer
  await settle('quant-lab',bob,reply.id)
  const context = (await api(bob,'/evidence/'+reply.id)).data
  assert.equal(context.override,true)
  assert.deepEqual(context.turns.map(t=>t.id),[b,a])
  const hidden = (await send('personal',{private:true})).data
  await settle('quant-lab',bob,hidden.answer.id)
  assert.equal((await send(q,{...opts,references:[hidden.message.id]})).status,404)
  const next = await note('橙色主题')
  assert.equal((await pin(next,{replaces:old.id,previousVersion:'missing'})).status,409)
  const result = await pin(next,{replaces:old.id,previousVersion:old.version})
  assert.deepEqual(result.data.items.map(x=>x.id),[next.id])
})

test('specialists are selected explicitly, retain their identity and use a single response',async t=>{
  const {api,bob,settle,calls} = await workflow(t)
  for (const name of ['Scout','Pixel','Review','Patch']) {
    const response = await api(bob,'/messages',{body:'@'+name+' inspect this plan'})
    const reply = await settle('quant-lab',bob,response.data.answer.id)
    assert.equal(reply.agentName,name)
    assert.ok(calls.at(-1).messages[0].content.includes('本轮职责'))
  }
  assert.equal(calls.length,4)
  assert.equal((await api(bob,'/messages',{body:'I know @Scout'})).data.answer,undefined)
})

test('public text requires approval and author consent and is revocable and inert',async t=>{
  const {api,alice,bob,base} = await workflow(t)
  const path = '/projects/'+(await api(alice,'/projects',{action:'create',title:'internal-only'})).data.id
  const name = 'demo.html'
  const act = (cookie,revision,action,extra={})=>api(cookie,path,{name,action,revision,confirm:true,...extra})
  const body = '<script>alert("test")</script>'
  assert.equal((await act(bob,1,'write',{body})).status,200)
  assert.equal((await act(alice,2,'consent')).status,403)
  assert.equal((await act(alice,2,'approve')).status,200)
  assert.equal((await act(alice,3,'publish')).status,403)
  assert.equal((await act(bob,3,'consent')).status,200)
  assert.equal((await act(bob,4,'publish')).status,403)
  const result = (await act(alice,4,'publish')).data
  const url=base+'/showcase/quant-lab/'+result.id+'/'+result.files[0].publication.key
  const page = await fetch(url)
  assert.equal(page.status,200)
  const content = await page.text()
  assert.match(content,/&lt;script&gt;/)
  assert.doesNotMatch(content,/<script>|internal-only|周屿|林舟/)
  await act(bob,5,'withdraw')
  assert.equal((await fetch(url)).status,404)
  await act(bob,6,'consent')
  const second = (await act(alice,7,'publish')).data.files[0].publication
  assert.notEqual(second.key,result.files[0].publication.key)
  await act(bob,8,'write',{body:'draft'})
  assert.equal((await fetch(base+'/showcase/quant-lab/'+result.id+'/'+second.key)).status,404)
})
