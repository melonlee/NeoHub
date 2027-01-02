import React, { useState, useEffect, useRef } from 'react'
import { Dialog } from './GroupDialog'
import { groupAction, groupError } from '../lib/groupsClient'
import { apiJson } from '../lib/authClient'
import { createRun } from '../lib/agentClient'
import { isDesktop, websiteOrigin } from '../lib/desktop'
import './automations.css'

const labels = {
  digest: ['讨论简报', 'Discussion digest'],
  maintenance: ['知识维护', 'Knowledge check'],
  research: ['网页跟踪', 'Source monitor'],
  build: ['服务器 Build', 'Server Build'],
  mac: ['Mac 待办', 'Mac handoff'],
  manual: ['手动运行', 'On demand'],
  heartbeat: ['周期巡检', 'Periodic check'],
  daily: ['每天', 'Daily'],
  weekly: ['每周', 'Weekly'],
  event: ['小组内容变化时', 'On group changes'],
  waiting: ['等待授权', 'Approval required'],
  quiet: ['无新内容', 'No changes'],
  queued: ['排队中', 'Queued'],
  running: ['运行中', 'Running'],
  review: ['待审核', 'For review'],
  device: ['等待 Mac 确认', 'Waiting for Mac'],
  saved: ['已入库', 'Saved'],
  cancelled: ['已取消', 'Cancelled'],
  dismissed: ['已忽略', 'Dismissed'],
  retried: ['已重试', 'Retried'],
  retry: ['重试', 'Retry'],
  failed: ['失败', 'Failed'],
  delivered: ['已交付', 'Delivered'],
  handedOff: ['已转交本机', 'Handed off'],
  stale: ['来源已变更', 'Source changed'],
  enabled: ['启用自动化', 'Enable automations'],
}
const term = (k, zh) => labels[k]?.[zh ? 0 : 1] || k
const tools = ['digest', 'maintenance', 'research', 'build', 'mac']
const date = (at) => at?.slice(0, 16).replace('T', ' ') + ' UTC'
const tFor = (zh) => (cn, en) => (zh ? cn : en)
const clock = (k, v, update, label) => (
  <label key={k}>
    {label}
    <input type="time" required value={v[k]} onChange={(e) => update({ ...v, [k]: e.target.value })} />
  </label>
)
function Editor({ zh, options, save, close, pro, edit }) {
  const t = tFor(zh)
  const available = tools.filter((k) => options[k] && (pro || !['build', 'mac'].includes(k)))
  const [v, set] = useState(
    edit
      ? {
          id: edit.id,
          version: edit.version,
          name: edit.name,
          kind: edit.kind,
          trigger: edit.trigger,
          time: edit.time,
          weekday: edit.weekday,
          minutes: edit.minutes,
          goal: edit.goal,
          sources: edit.sources.join('\n'),
        }
      : {
          name: '',
          goal: '',
          kind: available[0],
          time: '09:00',
          trigger: 'daily',
          minutes: 60,
          weekday: 1,
          sources: '',
        },
  )
  const file = ['build', 'mac'].includes(v.kind)
  const update = (key) => (e) =>
    set({ ...v, [key]: e.target.value, ...(key === 'kind' ? { trigger: 'daily' } : {}) })
  const triggers = [
    'daily',
    'weekly',
    'manual',
    ...(file ? [] : v.kind === 'research' ? ['heartbeat'] : ['heartbeat', 'event']),
  ]
  if (!available.length)
    return (
      <p>
        {t(
          '没有可用的任务类型。请检查后台权限和账号方案。',
          'No available tools. Check admin permissions and plan.',
        )}
      </p>
    )
  return (
    <form
      className="nh-auto-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (
          v.kind === 'build' &&
          !window.confirm(
            t(
              '允许服务器在无人值守时按此指令使用 Build 工具和组主额度？请勿填入密钥。',
              'Allow unattended server Build tools with this exact prompt and your quota? Never enter secrets.',
            ),
          )
        )
          return
        save({ ...v, action: edit ? 'edit' : 'create', en: !zh, sources: v.sources.trim().split(/\s+/) })
      }}
    >
      <div className="nh-auto-grid">
        <label>
          {t('任务名称', 'Name')}
          <input required maxLength={64} value={v.name} onChange={update('name')} />
        </label>
        <label>
          {t('任务类型', 'Task')}
          <select disabled={!!edit} value={v.kind} onChange={update('kind')}>
            {available.map((k) => (
              <option value={k} key={k}>
                {term(k, zh)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('触发条件', 'Trigger')}
          <select value={v.trigger} onChange={update('trigger')}>
            {triggers.map((k) => (
              <option value={k} key={k}>
                {term(k, zh)}
              </option>
            ))}
          </select>
        </label>
        {['daily', 'weekly'].includes(v.trigger) && clock('time', v, set, t('时间 (UTC)', 'Time (UTC)'))}
        {v.trigger === 'weekly' && (
          <label>
            {t('星期', 'Weekday')}
            <select value={v.weekday} onChange={(e) => set({ ...v, weekday: +e.target.value })}>
              {t(
                ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
                ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
              ).map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        )}
        {v.trigger === 'heartbeat' && (
          <label>
            {t('检查间隔', 'Interval')}
            <select value={v.minutes} onChange={(e) => set({ ...v, minutes: +e.target.value })}>
              {[15, 30, 60, 180, 360, 720].map((n) => (
                <option key={n} value={n}>
                  {n} min
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {v.kind === 'research' && (
        <label>
          {t(
            '公开 HTTPS 网页（最多三个，每行一个，不含查询参数）',
            'Public HTTPS pages (up to three, one per line, no query strings)',
          )}
          <textarea rows={3} required value={v.sources} onChange={update('sources')} />
        </label>
      )}
      <label>
        {file ? t('完整 Build 指令', 'Exact Build prompt') : t('关注重点', 'Focus')}
        <textarea
          rows={3}
          maxLength={1500}
          required={file || v.kind === 'research'}
          value={v.goal}
          onChange={update('goal')}
        />
      </label>
      <p>
        {file
          ? v.kind === 'mac'
            ? t(
                '任务保留在队列中，须在 Mac 上确认执行。本机文件留在设备上。',
                'Confirm on the Mac before execution. Local files stay on the device.',
              )
            : t(
                '使用组主额度和服务器运行时，在独立工作区中执行。不会自动读取讨论或上传成果。',
                'Uses your quota and server runtime in a fresh workspace. No group messages or automatic sharing.',
              )
          : v.kind === 'research'
            ? t(
                '按计划抓取指定来源并把摘录交给聊天模型。只使用公开地址。',
                'Fetches these pages and sends excerpts to the chat model. Use public URLs only.',
              )
            : t(
                '将近期组内公开发言、有效记忆、文字笔记和任务摘要发送给聊天模型，使用组主额度。',
                'Sends recent public group messages, active memories, notes and task summaries to the chat model using your quota.',
              )}
      </p>
      <div className="nh-auto-bar">
        <button className="lab-button lab-button--dark">
          {edit
            ? t('保存修改', 'Save changes')
            : v.trigger === 'manual'
              ? t('创建并运行', 'Create and run')
              : t('开启自动化', 'Start automation')}
        </button>
        <button type="button" className="lab-button" onClick={close}>
          {t('取消', 'Cancel')}
        </button>
      </div>
    </form>
  )
}

function Job({ job: j, zh, send, jump, options, local, edit }) {
  const t = tFor(zh),
    r = j.history[0]
  const action = (action, more) => send({ id: j.id, version: j.version, run: r?.id, action, ...more })
  const enabled = options.enabled && options[j.kind] && j.enabled
  return (
    <article className="nh-auto-card">
      <div className="nh-auto-bar">
        <span className={'nh-auto-dot ' + (enabled ? 'on' : '')} />
        <strong>{j.name}</strong>
        <span className="nh-auto-spacer" />
        {r && (
          <span className={'nh-auto-tag ' + r.state}>
            {term(r.stale ? 'stale' : r.waiting ? 'waiting' : r.state, zh)}
          </span>
        )}
        {!enabled && <span className="nh-auto-tag">{t('暂停', 'Paused')}</span>}
      </div>
      <p>
        {term(j.kind, zh)} · {term(j.trigger, zh)} {j.trigger === 'heartbeat' ? j.minutes + ' min' : ''}
        {j.due &&
          ['daily', 'weekly', 'heartbeat'].includes(j.trigger) &&
          ' · ' + t('下次 ', 'Next ') + date(j.due)}
      </p>
      {j.goal && <div className="nh-auto-goal">{j.goal}</div>}
      {j.sources.map((s) => (
        <small key={s}>{s}</small>
      ))}
      {r?.state === 'review' && (
        <div key={r.id} className="nh-auto-review">
          {r.stale ? (
            <p>
              {t('原始依据已变更，无法保存。请忽略后重新运行。', 'Evidence changed. Dismiss and run again.')}
            </p>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                action('approve', { text: e.target.elements.result.value })
              }}
            >
              <label>
                {t('核对后保存至小组资料架', 'Review before saving to the group shelf')}
                <textarea name="result" rows={5} required maxLength={10000} defaultValue={r.text} />
              </label>
              <div className="nh-auto-bar">
                {r.messages?.map((id, i) => (
                  <button type="button" className="lab-link" key={id} onClick={() => jump(id)}>
                    {t('发言', 'Message')} {i + 1}
                  </button>
                ))}
              </div>
              <button className="lab-button lab-button--dark" disabled={!enabled}>
                {t('确认入库', 'Save to shelf')}
              </button>
            </form>
          )}
        </div>
      )}
      {r?.state === 'device' && (
        <p>
          {isDesktop ? (
            <button className="lab-button" disabled={!enabled} onClick={() => local(j, r)}>
              {t('在本机确认执行', 'Confirm on this Mac')}
            </button>
          ) : (
            t('在 Mac 客户端打开此任务并确认。', 'Open this job on your Mac to confirm.')
          )}
        </p>
      )}
      {r?.conversationId && ['running', 'failed', 'cancelled'].includes(r.state) && (
        <a href={websiteOrigin() + '/chat?conversation=' + encodeURIComponent(r.conversationId)}>
          {t('查看执行进度与授权请求', 'View progress and tool approvals')}
        </a>
      )}
      {r?.state === 'delivered' && (
        <a href={websiteOrigin() + '/chat?conversation=' + encodeURIComponent(r.conversationId)}>
          {t('打开服务器对话及文件', 'Open server conversation and files')} ({r.files})
        </a>
      )}
      {r?.state === 'failed' && (
        <p role="alert">
          {r.code} · {t('重试前请检查已产生的文件和用量。', 'Check artifacts and usage before retrying.')}
        </p>
      )}
      <div className="nh-auto-bar">
        {j.pending && ['queued', 'device', 'review'].includes(r.state) && (
          <button type="button" className="lab-button" onClick={() => action('reject')}>
            {t('忽略', 'Dismiss')}
          </button>
        )}
        {!j.pending && enabled && (
          <button className="lab-button" onClick={() => action(r?.state === 'failed' ? 'retry' : 'run')}>
            {r?.state === 'failed' ? term('retry', zh) : t('立即运行', 'Run now')}
          </button>
        )}
        {!j.pending && options.enabled && options[j.kind] && (
          <button className="lab-button" onClick={() => edit(j)}>
            {t('编辑', 'Edit')}
          </button>
        )}
        <button
          className="lab-button"
          disabled={!j.enabled && (!options.enabled || !options[j.kind])}
          onClick={() => action(j.enabled ? 'pause' : 'resume')}
        >
          {j.enabled ? t('暂停', 'Pause') : t('恢复', 'Resume')}
        </button>
        <span className="nh-auto-spacer" />
        <button
          className="lab-link"
          disabled={r?.state === 'running'}
          onClick={() =>
            window.confirm(
              t(
                '删除计划和运行记录？已入库内容和工作区文件会保留。',
                'Remove the schedule and run history? Saved notes and workspace files remain.',
              ),
            ) && action('remove')
          }
        >
          {t('删除', 'Remove')}
        </button>
      </div>
      {!!r && (
        <details>
          <summary>
            {t('运行记录', 'Run history')} · {j.history.length}
          </summary>
          {j.history.map((v) => (
            <p key={v.id}>
              {date(v.at)} · {term(v.reason, zh)} · {term(v.stale ? 'stale' : v.state, zh)}{' '}
              {v.tokens ? ' · ' + v.tokens + ' tokens' : ''}{' '}
              {v.conversationId && (
                <a href={websiteOrigin() + '/chat?conversation=' + encodeURIComponent(v.conversationId)}>
                  {t('查看', 'Open')}
                </a>
              )}
            </p>
          ))}
        </details>
      )}
    </article>
  )
}

export function Automations({ slug, zh, onClose, jump, pro }) {
  const t = tFor(zh)
  const [data, set] = useState(null),
    [busy, lock] = useState(false),
    [error, show] = useState(''),
    [panel, open] = useState('all')
  const seq = useRef(0)
  async function send(input) {
    const n = ++seq.current
    if (input) lock(true)
    show('')
    try {
      const value = await groupAction(slug, 'automations', input)
      if (n === seq.current) set(value)
      if (['create', 'edit', 'preferences'].includes(input?.action)) open('all')
      return true
    } catch (e) {
      show(groupError(e, t('zh', 'en')))
      return false
    } finally {
      if (input) lock(false)
    }
  }
  useEffect(() => {
    send()
  }, [slug])
  useEffect(() => {
    if (busy || !data || !['all', 'review'].includes(panel)) return
    const timer = setTimeout(
      () => send(),
      data.jobs.some((j) => ['running', 'queued'].includes(j.history[0]?.state)) ? 1800 : 20000,
    )
    return () => clearTimeout(timer)
  }, [data, busy, panel])
  async function local(j, r) {
    if (
      !isDesktop ||
      !window.confirm(
        t('在本机以询问权限模式启动以下任务？', 'Start with Ask permissions on this Mac?') + '\n\n' + j.goal,
      )
    )
      return
    if (!(await send({ action: 'handoff', id: j.id, run: r.id }))) return
    try {
      const conversationId = crypto.randomUUID()
      await createRun({
        conversationId,
        prompt: j.goal,
        permissionMode: 'ask',
        idempotencyKey: 'mac-' + r.id,
      })
      location.assign('/chat?conversation=' + conversationId)
    } catch (e) {
      await send({ action: 'handoffFailed', id: j.id, run: r.id })
      show(
        groupError(e, t('zh', 'en')) +
          ' · ' +
          t('请先检查本机任务记录。', 'Check local history before rerunning.'),
      )
    }
  }
  const review =
    data?.jobs.filter((j) => j.history[0]?.waiting || ['review', 'device'].includes(j.history[0]?.state)) ||
    []
  const opts = data?.options
  return (
    <Dialog title={t('小组自动化', 'Group automations')} wide zh={zh} onClose={onClose}>
      {error && <p role="alert">{error}</p>}
      {data && (
        <fieldset className="nh-auto" disabled={busy}>
          <div className="nh-auto-band">
            <div>
              <strong>Always-on Groups</strong>
              <p>
                {t('全站今日运行', 'Instance runs today')} {opts.used} / {opts.daily} · UTC
              </p>
            </div>
            <button className="lab-button" disabled={!opts.enabled} onClick={() => open('create')}>
              {t('新建自动化', 'New automation')}
            </button>
          </div>
          {!opts.enabled && (
            <p>
              {t(
                '请先在管理后台 → 兴趣小组 → 自动化设置中启用。',
                'Enable automations in Admin → Interest groups → Automation settings.',
              )}
            </p>
          )}
          <div className="nh-auto-bar">
            {[
              ['all', t('全部', 'All') + ' ' + data.jobs.length],
              ['review', t('待处理', 'Inbox') + ' ' + review.length],
              ['prefs', t('免打扰', 'Quiet hours')],
            ].map(([key, label]) => (
              <button className="lab-button" key={key} aria-pressed={panel === key} onClick={() => open(key)}>
                {label}
              </button>
            ))}
            <span className="nh-auto-spacer" />
            <button className="lab-link" onClick={() => send()}>
              {t('刷新', 'Refresh')}
            </button>
          </div>
          {panel === 'create' || panel?.id ? (
            <Editor
              key={panel.id || 'new'}
              edit={panel.id ? panel : null}
              {...{ zh, pro, options: opts, save: send }}
              close={() => open('all')}
            />
          ) : panel === 'prefs' ? (
            <Preferences zh={zh} initial={data.preferences} send={send} />
          ) : (
            <>
              {(panel === 'review' ? review : data.jobs).map((job) => (
                <Job key={job.id} edit={open} {...{ job, zh, send, jump, options: opts, local }} />
              ))}
              {!(panel === 'review' ? review : data.jobs).length && (
                <p>
                  {panel === 'review'
                    ? t('暂无待处理事项。', 'Nothing to review.')
                    : t(
                        '可以先创建每日简报，或在资料更新时检查知识冲突。',
                        'Try a daily digest or check for conflicting notes when the group changes.',
                      )}
                </p>
              )}
            </>
          )}
        </fieldset>
      )}
    </Dialog>
  )
}
function Preferences({ initial, send, zh }) {
  const [p, set] = useState(initial),
    t = tFor(zh)
  return (
    <form
      className="nh-auto-form"
      onSubmit={(e) => {
        e.preventDefault()
        send({ ...p, action: 'preferences' })
      }}
    >
      <p>
        {t(
          '适用于你管理的所有小组。仅静音通知，任务照常运行。起止相同表示全天可提醒。',
          'Applies to all groups you own. Jobs continue during quiet hours. Equal times allow alerts all day.',
        )}
      </p>
      {isDesktop && window.Notification && Notification.permission === 'default' && (
        <button className="lab-button" type="button" onClick={() => Notification.requestPermission()}>
          {t('允许 Mac 系统通知', 'Allow Mac notifications')}
        </button>
      )}
      <label>
        <input type="checkbox" checked={p.mute} onChange={(e) => set({ ...p, mute: e.target.checked })} />
        {t('始终静音', 'Mute all')}
      </label>
      <div className="nh-auto-grid">
        {clock('from', p, set, t('开始 (UTC)', 'Start (UTC)'))}
        {clock('to', p, set, t('结束 (UTC)', 'End (UTC)'))}
      </div>
      <button className="lab-button">{t('保存', 'Save')}</button>
    </form>
  )
}
export function AutomationAdmin({ zh }) {
  const t = tFor(zh),
    [data, set] = useState(null),
    [status, show] = useState(''),
    [busy, lock] = useState(false)
  async function load(save) {
    lock(true)
    show('')
    try {
      const body = save
        ? JSON.stringify(
            Object.fromEntries(['enabled', ...tools, 'daily', 'parallel'].map((k) => [k, data[k]])),
          )
        : null
      set(await apiJson('/api/admin/lab-groups/automations', body ? { method: 'POST', body } : {}))
      if (save) show(t('已保存', 'Saved'))
    } catch (e) {
      show(groupError(e, t('zh', 'en')))
    } finally {
      lock(false)
    }
  }
  return (
    <details
      className="nh-auto-admin"
      onToggle={(e) => {
        if (e.currentTarget.open && !data && !busy) load(false)
      }}
    >
      <summary>{t('自动化设置', 'Automation settings')}</summary>
      {data && (
        <fieldset className="nh-auto" disabled={busy}>
          <div className="nh-auto-band">
            <div>
              <strong>Always-on Groups</strong>
              <p>
                {t('今日运行', 'Runs today')} {data.used} / {data.daily} · {t('运行中', 'Active')}{' '}
                {data.running} · {t('排队中', 'Queued')} {data.queued}
              </p>
            </div>
          </div>
          <p>
            {t(
              '仅组主可创建。关闭功能会暂停相关任务，恢复时需组主重新启用。网页跟踪访问指定公开网页，服务器 Build 允许无人值守执行工具。',
              'Only owners can schedule jobs. Disabling a capability pauses affected jobs until owners resume them. Monitors fetch public pages. Server Build allows unattended tools.',
            )}
          </p>
          <div className="nh-auto-grid">
            {['enabled', ...tools].map((k) => (
              <label className="nh-check" key={k}>
                <input
                  type="checkbox"
                  checked={data[k]}
                  onChange={(e) => set({ ...data, [k]: e.target.checked })}
                />
                {term(k, zh)}
              </label>
            ))}
          </div>
          <div className="nh-auto-grid">
            {['daily', 'parallel'].map((k) => (
              <label key={k}>
                {k === 'daily'
                  ? t('全站每日运行上限 (UTC)', 'Daily run cap (UTC)')
                  : t('并发上限 (1–4)', 'Concurrent runs (1–4)')}
                <input
                  type="number"
                  min="1"
                  max={k === 'daily' ? 10000 : 4}
                  value={data[k]}
                  onChange={(e) => set({ ...data, [k]: +e.target.value })}
                />
              </label>
            ))}
          </div>
          <div className="nh-auto-bar">
            <button className="lab-button lab-button--dark" onClick={() => load(true)}>
              {t('保存自动化设置', 'Save automations')}
            </button>
            <button className="lab-button" onClick={() => load(false)}>
              {t('刷新', 'Refresh')}
            </button>
          </div>
          <details>
            <summary>
              {t('审计记录', 'Audit log')} · {data.audit.length}
            </summary>
            {data.audit.map((e, i) => (
              <p key={i}>
                {date(e.created_at)} · {e.action_name} · {e.actor_id.slice(0, 8)} · {e.job_id.slice(0, 8)} ·{' '}
                {e.run_id.slice(0, 8)}
              </p>
            ))}
          </details>
        </fieldset>
      )}
      <span role="status">{status}</span>
    </details>
  )
}
