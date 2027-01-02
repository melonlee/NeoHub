import assert from 'node:assert/strict'
import { startDemo } from '../examples/starlight/demo.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core')
const out = process.env.NEOHUB_CAPTURE
const browser = await chromium.launch({ channel: 'chrome', headless: true })

async function check(zh, desktop) {
  const t = (cn, en) => (zh ? cn : en)
  const demo = await startDemo('starlight', t('zh', 'en'))
  const temp = await mkdtemp(join(tmpdir(), 'nh-proxy-'))
  const page = await browser.newPage({
    locale: t('zh-CN', 'en-US'),
    viewport: { width: 1440, height: 1100 },
    deviceScaleFactor: out ? 2 : 1,
  })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  let child
  try {
    let base = demo.url
    if (desktop) {
      child = spawn(process.execPath, ['server/desktop.mjs'], {
        stdio: ['pipe', 'pipe', 'inherit'],
        env: { PATH: process.env.PATH, HOME: temp },
      })
      const lines = createInterface({ input: child.stdout })
      child.stdin.write(
        JSON.stringify({ cloudUrl: demo.url, dataDir: temp, workspaceRoot: join(temp, 'workspace') }) + '\n',
      )
      const [line] = await once(lines, 'line')
      base = JSON.parse(line).url
      assert.ok(base && base !== demo.url)
    }
    const request = async (path, data) => {
      const resp = await page.request.fetch(base + '/api/' + path, { method: data ? 'POST' : 'GET', data })
      assert.ok(resp.ok(), path + ' ' + resp.status())
      return resp.json()
    }
    const save = async (name) => {
      if (!out) return
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(300)
      await page.locator('.lab-toast').waitFor({ state: 'hidden' })
      await page
        .locator(
          name === 'auto-admin' ? '.nh-auto-admin' : name === 'intelligence' ? '.nh-admin' : '.lab-dialog',
        )
        .screenshot({ path: join(out, t('zh', 'en') + name + '.png') })
    }
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const el = (s) => page.locator(s)
    const close = () => page.keyboard.press('Escape')
    const path = 'groups/starlight/'
    const url = base + '/groups/starlight?workspace=1'
    await request('auth/login', { email: demo.email, password: demo.password })
    const note = (
      await request(path + 'resources', {
        kind: 'note',
        title: t('征稿日程', 'Submission schedule'),
        body: t('征集截止日为周五。', 'The deadline for artwork is Friday.'),
      })
    ).resource
    const discussion = t(
      '为了让新成员有时间准备，我们决定把画展征稿延到周五。',
      'We agreed to extend submissions to Friday so new members have time to prepare.',
    )

    const admin = 'admin/lab-groups/intelligence'
    await page.goto(base + '/admin/groups')
    await el('.nh-admin summary').click()
    await el('.nh-toggle input').first().waitFor()
    for (const input of await el('.nh-toggle input').all()) await input.check()
    await btn(t('保存设置', 'Save settings')).click()
    await el('.nh-admin [role=status]')
      .filter({ hasText: /Updated|已更新/ })
      .waitFor()
    for (let i = 0; i < 30 && (await request(admin)).jobs.length; i++) await page.waitForTimeout(100)
    assert.equal((await request(admin)).indexed, 2)
    await el('.nh-admin')
      .getByRole('button', { name: t('刷新', 'Refresh') })
      .click()
    await save('intelligence')
    await page.goto(url)
    await btn(t('知识图谱', 'Knowledge graph')).waitFor()
    await el('textarea[aria-label]')
      .first()
      .fill(t('@Nova 什么时候交画？', '@Nova When should I send my painting?'))
    await el('.lab-send').click()
    await btn(t('回答上下文', 'Answer context')).last().click()
    await el('.lab-dialog')
      .getByText(/语义|Semantic/)
      .first()
      .waitFor()
    await save('semantic')
    await close()
    page.once('dialog', (d) => d.accept())
    await request(path + 'messages', { body: discussion })
    await page.getByText(discussion, { exact: true }).first().hover()
    await el('.lab-message')
      .filter({ hasText: discussion })
      .getByRole('button', { name: t('提炼记忆', 'Suggest memory') })
      .click()
    for (let i = 0; i < 30 && !(await request(path + 'intelligence')).pending.length; i++)
      await page.waitForTimeout(100)
    await btn(t('小组记忆', 'Group memory')).click()
    await el('.nh-quote').waitFor()
    await save('suggestions')
    await btn(t('确认并保存', 'Confirm and save')).click()
    await btn(t('移除记忆', 'Remove from memory')).waitFor()
    await close()
    const memory = (await request(path + 'memory')).items[0]
    const p = await request(path + 'projects', {
      action: 'create',
      title: t('春季画展', 'Spring exhibition'),
    })
    const project = path + 'projects/' + p.id
    const { tasks } = await request(project, {
      action: 'task',
      revision: 1,
      title: t('更新征稿页面', 'Revise the call for entries'),
      noteId: memory.id,
      noteVersion: memory.version,
    })
    const taskId = tasks[0].id
    await request(project, { action: 'claim', revision: 2, taskId })
    await request(project, {
      action: 'write',
      revision: 3,
      taskId,
      name: 'gallery.md',
      body: 'Friday',
      noteId: note.id,
      noteVersion: note.version,
    })
    await btn(t('知识图谱', 'Knowledge graph')).click()
    await el('.lab-dialog select').selectOption('task:' + taskId)
    await el('.nh-node.nh-graph-file').waitFor()
    await save('graph')
    await btn(t('关系列表', 'List')).click()
    await el('.nh-relations')
      .getByText(/领取人|Assigned to/)
      .first()
      .waitFor()
    await close()
    await page.goto(base + '/admin/groups')
    if (out) await page.setViewportSize({ width: 1440, height: 1500 })
    await el('.nh-auto-admin > summary').click()
    const switches = el('.nh-auto-admin input[type=checkbox]')
    await switches.first().check()
    await switches.nth(4).check()
    await switches.nth(5).check()
    await btn(t('保存自动化设置', 'Save automations')).click()
    await el('.nh-auto-admin [role=status]')
      .filter({ hasText: /已保存|Saved/ })
      .waitFor()
    await save('auto-admin')
    await page.goto(url)
    const auto = path + 'automations'
    const create = {
      action: 'create',
      kind: 'build',
      name: t('画廊页面', 'Gallery page'),
      trigger: 'manual',
      goal: t('生成画廊首页 HTML', 'Create the gallery home page in HTML'),
    }
    const build = (await request(auto, create)).jobs[0]
    let result
    for (let i = 0; i < 80; i++) {
      result = (await request(auto)).jobs[0].history[0]
      if (result.state !== 'running' && result.state !== 'queued') break
      await page.waitForTimeout(100)
    }
    assert.equal(result.state, 'delivered', result.code)
    assert.ok(result.files > 0)
    if (!desktop) {
      const tasks = await request('conversations/' + result.conversationId + '/runs')
      assert.equal(tasks.runs[0].origin, 'build')
      assert.ok(tasks.runs[0].artifacts.length > 0)
    }
    await request(auto, {
      action: 'create',
      kind: 'maintenance',
      name: t('检查资料一致性', 'Check the guidelines'),
      trigger: 'event',
    })
    await btn(t('自动化', 'Automations')).click()
    await btn(t('新建自动化', 'New automation')).click()
    await el('.nh-auto-form input[maxlength="64"]').fill(t('每日策展简报', 'Daily gallery briefing'))
    await el('.nh-auto-form textarea').fill(
      t('整理投稿时间和待确认事项', 'Summarize submission dates and open questions'),
    )
    await btn(t('开启自动化', 'Start automation')).click()
    const card = el('.nh-auto-card').first()
    await card.getByRole('button', { name: t('立即运行', 'Run now') }).click()
    await el('.nh-auto-review textarea').waitFor()
    if (out) await page.setViewportSize({ width: 1440, height: 1600 })
    await save('automations')
    await card.getByRole('button', { name: t('确认入库', 'Save to shelf'), exact: true }).click()
    await el('.nh-auto-tag.saved').waitFor()
    await card.getByRole('button', { name: t('暂停', 'Pause') }).click()
    await btn(t('恢复', 'Resume')).click()
    await btn(t('免打扰', 'Quiet hours')).click()
    await el('.nh-auto input[type=checkbox]').check()
    await el('.nh-auto button')
      .filter({ hasText: /^保存$|^Save$/ })
      .click()
    await el('.nh-auto-card').first().waitFor()
    assert.equal((await request(auto)).preferences.mute, true)
    await request(auto, { action: 'remove', id: build.id })
    console.log('Verified scheduled settings, review, pause, quiet hours and sandboxed Build delivery')
    assert.deepEqual(errors, [])
    console.log(
      'Verified',
      desktop ? 'desktop proxy' : 'web',
      t('zh', 'en'),
      'admin, semantic source, memory review and graph',
    )
  } finally {
    await page.close()
    if (child && child.exitCode === null) {
      const done = once(child, 'exit')
      child.stdin.end()
      await done
    }
    await demo.close()
    await rm(temp, { recursive: true, force: true })
  }
}
try {
  await check(true, false)
  await check(false, true)
} finally {
  await browser.close()
}
