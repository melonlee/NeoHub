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
  const demo = await startDemo('starlight',t('zh','en'))
  const temp = await mkdtemp(join(tmpdir(), 'nh-proxy-'))
  const page = await browser.newPage({ locale: t('zh-CN', 'en-US'), viewport: { width: 1440, height: 1100 }, deviceScaleFactor:out?2:1 })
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
      await page.locator('.lab-toast').waitFor({state:'hidden'})
      await page.locator(name==='intelligence'?'.nh-admin':'.lab-dialog').screenshot({ path: join(out, t('zh', 'en') + name + '.png') })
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
    await el('textarea[aria-label]').first().fill(t('@Nova 什么时候交画？', '@Nova When should I send my painting?'))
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
    const p = await request(path + 'projects', { action: 'create', title: t('春季画展', 'Spring exhibition') })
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
