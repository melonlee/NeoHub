import React, { useState, useEffect } from 'react'
import { groupAction, groupError } from '../lib/groupsClient'
import { apiJson } from '../lib/authClient'
import { Dialog } from './GroupDialog'
import './intelligence.css'

const labels = {
  decision: ['决定', 'Decision'],
  constraint: ['限制', 'Constraint'],
  preference: ['偏好', 'Preference'],
  profile: ['小组目标', 'Group goal'],
  progress: ['进度', 'Progress'],
  question: ['待确认', 'Open question'],
  knowledge: ['知识', 'Knowledge'],
  includes: ['包含任务', 'Includes task'],
  assignedTo: ['领取人', 'Assigned to'],
  references: ['引用', 'References'],
  contains: ['包含文件', 'Contains file'],
  previous: ['上一版', 'Previous version'],
  restoredFrom: ['恢复自', 'Restored from'],
  writtenBy: ['作者', 'Written by'],
  implements: ['交付任务', 'Implements'],
  basedOn: ['依据讨论', 'Based on'],
  saidBy: ['发言人', 'Said by'],
  supersedes: ['替代', 'Supersedes'],
  confirmedBy: ['确认人', 'Confirmed by'],
  resource: ['资料', 'Source'],
  memory: ['记忆', 'Memory'],
  file: ['文件', 'File'],
  task: ['任务', 'Task'],
  message: ['讨论', 'Discussion'],
  project: ['项目', 'Project'],
  member: ['成员', 'Member'],
  keyword: ['关键词', 'Keyword'],
  semantic: ['语义', 'Semantic'],
  hybrid: ['混合检索', 'Hybrid'],
  expired: ['已过期', 'Expired'],
  removed: ['已移除', 'Removed'],
  superseded: ['已被替代', 'Superseded'],
  revision: ['历史版本', 'Earlier version'],
}
export const term = (key, zh) => labels[key]?.[zh ? 0 : 1] || key

function Proposal({ item, zh, items, submit, jump }) {
  const t = (cn, en) => (zh ? cn : en)
  const [category, setCategory] = useState(item.category)
  const [body, setBody] = useState(item.body)
  const [action, setAction] = useState('accept')
  const [previous, setPrevious] = useState(item.matches[0]?.id || items[0]?.id || '')
  const prior = items.find((m) => m.id === previous)
  const [until, setUntil] = useState('')
  function change(mode, id) {
    setAction(mode)
    setPrevious(id)
    const old = items.find((m) => m.id === id)
    setBody(mode === 'merge' && old ? old.body + '\n' + item.body : item.body)
  }
  return (
    <article className="nh-proposal group-flow">
      <div className="nh-line">
        <b>{t('AI 建议', 'AI suggestion')}</b>
        <select
          aria-label={t('记忆类型', 'Memory category')}
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          {Object.keys(labels)
            .slice(0, 7)
            .map((k) => (
              <option key={k} value={k}>
                {term(k, zh)}
              </option>
            ))}
        </select>
      </div>
      <textarea
        rows={3}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        aria-label={t('建议内容', 'Suggestion text')}
      />
      <small>
        {t('讨论原文', 'Discussion evidence')} · {item.evidence.length}
      </small>
      {item.evidence.map((e, i) => (
        <button className="nh-quote" key={i} onClick={() => jump(e.id)}>
          <b>{e.author} ↗</b> {e.quote}
        </button>
      ))}
      {item.matches.map((m) => (
        <div key={m.id} className="nh-conflict">
          <b>{m.conflict ? t('可能冲突', 'Possible conflict') : t('相似记忆', 'Related memory')}</b> ·{' '}
          {items.find((i) => i.id === m.id)?.body}
        </div>
      ))}
      {items.length > 0 && (
        <div className="nh-line">
          <select
            value={action}
            aria-label={t('处理方式', 'Review action')}
            onChange={(e) => change(e.target.value, previous)}
          >
            <option value="accept">{t('新增记忆', 'New memory')}</option>
            <option value="merge">{t('合并到新记忆', 'Combine into a new memory')}</option>
            <option value="replace">{t('替代旧记忆', 'Replace a memory')}</option>
          </select>
          {action !== 'accept' && (
            <select
              aria-label={t('原记忆', 'Previous memory')}
              value={previous}
              onChange={(e) => change(action, e.target.value)}
            >
              {items.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {action !== 'accept' && (
        <small>
          {t('确认后以下约定将失效', 'Confirming retires this memory')} · {prior?.body}
        </small>
      )}
      <details>
        <summary>{t('到期时间（可选）', 'Expires (optional)')} {until.replace('T',' ')}</summary>
        <label className="nh-line">
          {t('本地时间', 'Local time')}
          <input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
      </details>
      <div className="nh-line">
        <button className="lab-link" onClick={() => submit({ action: 'reject', id: item.id })}>
          {t('驳回', 'Dismiss')}
        </button>
        <small>{[...body].length} / 600</small>
        <button
          className="lab-button lab-button--dark"
          disabled={!body.trim() || [...body].length > 600 || (action !== 'accept' && !prior)}
          onClick={() =>
            submit({
              action,
              id: item.id,
              category,
              body,
              previous,
              version: prior?.version,
              expiresAt: until ? new Date(until).toISOString() : '',
            })
          }
        >
          {t('确认并保存', 'Confirm and save')}
        </button>
      </div>
    </article>
  )
}

export function Suggestions({ slug, owner, zh, items, refresh, jump }) {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const t = (cn, en) => (zh ? cn : en)
  async function load(body) {
    setBusy(true)
    setError('')
    try {
      const result = await groupAction(slug, 'intelligence', body)
      setData(result)
      if (body) await refresh()
    } catch (e) {
      setError(groupError(e, zh ? 'zh' : 'en'))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    load()
  }, [slug])
  return (
    <fieldset className="nh-review group-flow" disabled={busy}>
      <div className="nh-line">
        <strong>
          {t('待确认建议', 'Pending suggestions')} · {data?.pending.length ?? '…'}
        </strong>
        <button className="lab-link" onClick={() => load()}>
          {t('刷新', 'Refresh')}
        </button>
      </div>
      {owner && data && (
        <label>
          <input
            type="checkbox"
            checked={data.auto}
            onChange={(e) => load({ action: 'auto', enabled: e.target.checked })}
          />{' '}
          {t('每新增 20 条公开成员发言自动提炼', 'Extract after every 20 new public member messages')}
        </label>
      )}
      <small>
        {t(
          '只将组内公开发言发送给聊天模型。也可在消息上手动选择「提炼记忆」。审核通过后才会生效。',
          'Only public member messages go to the chat model. Use “Suggest memory” on a message for manual review. Approval is required.',
        )}
      </small>
      {error && <p role="alert">{error}</p>}
      {data?.tasks.map((j) => (
        <small key={j.state}>
          {j.state === 'failed'
            ? t('失败，请联系管理员重试', 'Failed · ask an admin to retry')
            : t('提炼中', 'Processing')}{' '}
          · {j.n}
        </small>
      ))}
      {data?.pending.map((item) => (
        <Proposal key={item.id} {...{ item, zh, items, jump }} submit={load} />
      ))}
    </fieldset>
  )
}

export function Relations({ data, zh, jump, open, focus }) {
  const t = (cn, en) => (zh ? cn : en)
  const nodes = new Map(data.nodes.map((n) => [n.id, n]))
  const label = (n) => n.label + (n.historical ? ' · ' + term(n.historical, zh) : '')
  const button = (n) => (
    <button
      className="lab-link"
      disabled={!focus && !n.message && !n.resource}
      onClick={() => {
        if (n.message) jump(n.message)
        else if (n.resource) open({ id: n.resource })
        else focus?.(n.id)
      }}
    >
      {label(n)}
    </button>
  )
  return (
    <div className="nh-relations">
      {data.unavailable && (
        <small>{t('部分来源已变化或不可见。', 'Some sources changed or are unavailable.')}</small>
      )}
      {data.edges.map((e) => (
        <div key={e.key}>
          {button(nodes.get(e.from))}
          <small>→ {term(e.kind, zh)} →</small>
          {button(nodes.get(e.to))}
        </div>
      ))}
    </div>
  )
}

export function Graph({ slug, zh, root, onClose, jump, open, ask }) {
  const t = (cn, en) => (zh ? cn : en)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [list, setList] = useState(false)
  const [target, focus] = useState(root)
  useEffect(() => {
    let live = true
    setError('')
    groupAction(slug, 'intelligence', { action: 'graph', root: target })
      .then((d) => {
        if (live) setData(d)
      })
      .catch((e) => {
        if (live) setError(groupError(e, zh ? 'zh' : 'en'))
      })
    return () => {
      live = false
    }
  }, [slug, target])
  const center = data?.nodes.find((n) => n.id === data.root)
  const direct = data?.edges.filter((e) => e.from === data.root || e.to === data.root) || []
  const node = (n, kind) => (
    <button
      className={'nh-node nh-graph-' + n.type}
      onClick={() => {
        if (n.message) jump(n.message)
        else if (n.id === center.id && n.resource) open({ id: n.resource })
        else focus(n.id)
      }}
    >
      <small>
        {kind || term(n.type, zh)}
        {n.historical ? ' · ' + term(n.historical, zh) : ''}
      </small>
      <strong>{n.label}</strong>
      {n.needsReview && <small>{t('原文已删除，需复核', 'Evidence removed · review')}</small>}
    </button>
  )
  return (
    <Dialog title={t('知识图谱', 'Knowledge graph')} zh={zh} onClose={onClose} wide>
      {error && <p role="alert">{error}</p>}
      {data && (
        <div className="group-flow">
          <div className="nh-line">
            <select
              value={data.root || ''}
              aria-label={t('中心节点', 'Focus')}
              onChange={(e) => focus(e.target.value)}
            >
              {center && !data.roots.some((r) => r.id === center.id) && (
                <option value={center.id}>{center.label}</option>
              )}
              {data.roots.map((r) => (
                <option value={r.id} key={r.id}>
                  {term(r.type, zh)} · {r.label}
                </option>
              ))}
            </select>
            <button className="lab-button lab-button--sm" onClick={() => setList(!list)}>
              {list ? t('关系图', 'Map') : t('关系列表', 'List')}
            </button>
          </div>
          {!center && (
            <p>{t('请先确认一条记忆或创建共享项目。', 'Confirm a memory or create a project to start.')}</p>
          )}
          {center && !list && (
            <div className="nh-map">
              <div className="nh-center">{node(center)}</div>
              <div className="nh-branches">
                {direct.map((e) => {
                  const out = e.from === center.id
                  const n = data.nodes.find((x) => x.id === (out ? e.to : e.from))
                  return <div key={e.key}>{node(n, (out ? '→ ' : '← ') + term(e.kind, zh))}</div>
                })}
              </div>
            </div>
          )}
          {center && (
            <div className="nh-line">
              <small>
                {data.nodes.length} {t('个节点', 'nodes')} · {data.edges.length} {t('条关联', 'relations')} ·{' '}
                {t('最多两层', 'Up to two hops')}
              </small>
              {center.type === 'project' && (
                <button className="lab-link" onClick={() => ask(center)}>
                  {t('带着项目提问', 'Ask about this project')} ↗
                </button>
              )}
            </div>
          )}
          {list ? (
            <Relations {...{ data, zh, jump, open, focus }} />
          ) : (
            <details>
              <summary>{t('核对关联来源', 'Check relationship sources')}</summary>
              <Relations {...{ data, zh, jump, open, focus }} />
            </details>
          )}
        </div>
      )}
    </Dialog>
  )
}

export function IntelligenceAdmin({ zh }) {
  const t = (cn, en) => (zh ? cn : en)
  const [data, set] = useState(null)
  const [busy, busySet] = useState(false)
  const [status, show] = useState('')
  async function run(action) {
    if (
      ['clear', 'rebuild'].includes(action) &&
      !window.confirm(
        action === 'clear'
          ? t(
              '关闭向量与提炼，清除全部向量、任务和建议？保留已确认记忆。',
              'Disable indexing and extraction and clear all vectors, jobs and suggestions? Confirmed memories stay.',
            )
          : t('重新生成向量可能产生费用。继续？', 'Rebuilding may incur charges. Continue?'),
      )
    )
      return
    busySet(true)
    show('')
    try {
      const { graph, extract, vectors, model, daily, floor } = data || {}
      const payload = action === 'save' ? { action, graph, extract, vectors, model, daily, floor } : { action }
      set(
        await apiJson(
          '/api/admin/lab-groups/intelligence',
          action ? { method: 'POST', body: JSON.stringify(payload) } : {},
        ),
      )
      if (action) show(t('已更新', 'Updated'))
    } catch (e) {
      show(groupError(e, zh ? 'zh' : 'en'))
    } finally {
      busySet(false)
    }
  }
  const toggle = (key, label, hint) => (
    <label className="nh-toggle">
      <input type="checkbox" checked={data[key]} onChange={(e) => set({ ...data, [key]: e.target.checked })} />
      <span>
        <b>{label}</b>
        <small>{hint}</small>
      </span>
    </label>
  )
  return (
    <details
      className="nh-admin"
      onToggle={(e) => {
        if (e.currentTarget.open && !data) run()
      }}
    >
      <summary>{t('小组智能', 'Group intelligence')}</summary>
      {status && <p role="status">{status}</p>}
      {data && (
        <fieldset disabled={busy} className="group-flow">
          <div className="nh-metrics">
            {[
              [t('已索引片段', 'Indexed passages'), data.indexed],
              [t('今日调用', 'Calls today'), data.calls + ' / ' + data.daily],
              [t('已报告用量', 'Reported tokens'), data.tokens],
              [
                t('待处理 / 失败', 'Pending / failed'),
                ['pending', 'failed']
                  .map((k) => data.jobs.filter((j) => j.state === k).reduce((a, j) => a + j.n, 0))
                  .join(' / '),
              ],
            ].map(([k, v]) => (
              <span key={k}>
                {k}
                <b>{v}</b>
              </span>
            ))}
          </div>
          {toggle(
            'vectors',
            t('语义检索', 'Semantic search'),
            t(
              '全部小组资料架文本及公开问题发送到向量服务，私问除外。',
              'Sends shelf text and public queries from all groups to the embedding service. Excludes private questions.',
            ),
          )}
          <small>
            {data.base ||
              t('请在服务端设置 NEOHUB_EMBEDDING_BASE_URL', 'Set NEOHUB_EMBEDDING_BASE_URL on the server')}
          </small>
          <div className="nh-line">
            <label>
              {t('向量模型', 'Embedding model')}{' '}
              <input value={data.model} onChange={(e) => set({ ...data, model: e.target.value })} />
            </label>
            <label>
              {t('相似度下限', 'Min. similarity')}{' '}
              <input
                type="number"
                min="0"
                max="1"
                step="0.01"
                value={data.floor}
                onChange={(e) => set({ ...data, floor: e.target.valueAsNumber })}
              />
            </label>
          </div>
          {toggle(
            'extract',
            t('记忆提炼', 'Memory suggestions'),
            t(
              '成员可提交公开讨论，组主可另行开启自动提炼。',
              'Members can submit public discussions. Owners can opt into automatic extraction.',
            ),
          )}
          <small>
            {data.chatBase} · {data.chat || t('默认聊天模型', 'Default chat model')}
          </small>
          {toggle(
            'graph',
            t('知识图谱', 'Knowledge graph'),
            t(
              '将本组关联和讨论依据提供给聊天模型。',
              'Include group relationships and discussion evidence in chat prompts.',
            ),
          )}
          <label>
            {t('向量与提炼每日总调用上限（UTC）', 'Daily embedding and extraction calls (UTC)')}{' '}
            <input
              type="number"
              min="1"
              max="100000"
              value={data.daily}
              onChange={(e) => set({ ...data, daily: e.target.valueAsNumber })}
            />
          </label>
          <div className="nh-line">
            {['save', 'retry', 'rebuild', 'clear', ''].map((action, i) => (
              <button
                key={action}
                className={'lab-button ' + (!i ? 'lab-button--dark' : '')}
                disabled={action === 'rebuild' && !data.vectors}
                onClick={() => run(action)}
              >
                {
                  (zh
                    ? ['保存设置', '重试失败任务', '重建索引', '清除衍生数据', '刷新']
                    : ['Save settings', 'Retry failed', 'Rebuild index', 'Clear derived data', 'Refresh'])[i]
                }
              </button>
            ))}
          </div>
        </fieldset>
      )}
    </details>
  )
}
