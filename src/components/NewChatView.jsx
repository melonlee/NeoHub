import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeftIcon, ArrowRightIcon, CloseIcon, EyeIcon } from '../icons'
import SidebarMenuButton from './SidebarMenuButton'
import { accountIdentity } from '../lib/accountIdentity'
import MessageComposer from './MessageComposer'
import BuildMark from './BuildMark'
import { MODE_COPY, buildLabel } from '../lib/buildIntro'
import { clearLibraryDraft, readLibraryDraft } from '../lib/libraryClient'
import './new-chat.css'

// Starters are the four kinds of work the workspace produces as files (web pages,
// slides, documents, spreadsheets), framed as things students make. Prompts ask the
// student questions first so the work stays theirs.
// They are mixed by format so the first few in the row already show every kind.
const starters = [
  {
    id: 'web', format: 'HTML', preview: '/media/new-chat/web.webp',
    title: { zh: '科学展项目网页', en: 'Science fair page' },
    description: { zh: '把你的实验做成一个链接就能打开的网站', en: 'Your experiment as a site anyone can open' },
    prompt: {
      zh: '帮我给我的科学展项目做一个展示网页。先问我项目名称、研究问题、实验过程和结论，再做成一个单页网站：首屏介绍、实验过程、数据和结论。输出一个能直接在浏览器打开、适配手机的 HTML 文件。',
      en: 'Help me build a showcase page for my science fair project. First ask me the project name, research question, method and findings, then make a single-page site with an intro, the method, the data and the conclusion. Output one HTML file that opens in any browser and works on phones.',
    },
  },
  {
    id: 'slides', format: 'PPTX', preview: '/media/new-chat/slides.webp',
    title: { zh: '课堂展示', en: 'Class presentation' },
    description: { zh: '课堂汇报、小组分享，拿去就能讲', en: 'For class or a group talk, ready to present' },
    prompt: {
      zh: '帮我做一份 8 页左右的课堂展示。先问我主题、要讲给谁听和必须讲到的要点，再做成每页一个观点、配简短要点和讲稿备注的 PPTX 文件。',
      en: 'Help me make an ~8-slide class presentation. First ask me the topic, who it is for and the points I must cover, then make a PPTX with one point per slide, short bullets and speaker notes.',
    },
  },
  {
    id: 'game', format: 'HTML', preview: '/media/new-chat/game.webp',
    title: { zh: '背单词小游戏', en: 'Vocabulary game' },
    description: { zh: '把要背的词做成计时闯关游戏', en: 'Turn your word list into a timed game' },
    prompt: {
      zh: '帮我做一个背单词小游戏。先问我要背哪些单词（可以直接粘贴词表）、是英译中还是中译英，再做成一个限时选择题游戏：有计分、连击和进度条，答错的词最后再出现一次。输出一个能在浏览器里玩的 HTML 文件。',
      en: 'Help me make a vocabulary game. First ask me which words to practise (I can paste a list) and which direction to quiz, then make a timed multiple-choice game with a score, combos and a progress bar, repeating missed words at the end. Output one HTML file I can play in a browser.',
    },
  },
  {
    id: 'data', format: 'XLSX', preview: '/media/new-chat/data.webp',
    title: { zh: '分析实验数据', en: 'Analyse your data' },
    description: { zh: '实验记录、问卷结果，做出图表和结论', en: 'Lab results or a survey, turned into charts and findings' },
    prompt: {
      zh: '我会上传一份实验或问卷的数据表。请先检查数据有没有问题，再找出 3 个最值得关注的发现，配上图表并解释每张图说明了什么，最后把整理好的数据导出为 Excel 文件。',
      en: 'I will upload a spreadsheet of lab or survey results. Check the data for problems first, then find the 3 findings that matter most, add charts and explain what each one shows, and export the tidied data as an Excel file.',
    },
  },
  {
    id: 'doc', format: 'DOCX', preview: '/media/new-chat/doc.webp',
    title: { zh: '研究报告提纲', en: 'Research report outline' },
    description: { zh: '先搭好提纲和要点，正文自己写', en: 'Get the outline right, then write it yourself' },
    prompt: {
      zh: '帮我理清一份研究报告的提纲。先问我研究的问题、已经找到的资料和老师的要求，再按引言、方法、发现、结论的结构，输出一份 Word 文档，列出每一节要写的要点。正文我自己来写。',
      en: 'Help me plan a research report. First ask me my research question, the sources I have and my teacher’s requirements, then output a Word document with an introduction, method, findings and conclusion, listing the points for each section. I will write the report myself.',
    },
  },
  {
    id: 'timeline', format: 'HTML', preview: '/media/new-chat/timeline.webp',
    title: { zh: '历史互动时间线', en: 'Interactive timeline' },
    description: { zh: '把一段历史画成能点开的路线和事件', en: 'A stretch of history you can click through' },
    prompt: {
      zh: '帮我做一个历史互动时间线网页。先问我主题（比如丝绸之路、工业革命）、想放进去的时间点和人物，再做成一条可以点击的时间线或路线图，每个点弹出简短说明和出处。输出一个 HTML 文件。',
      en: 'Help me make an interactive history timeline. First ask me the topic (say, the Silk Road or the Industrial Revolution) and the dates and people to include, then make a clickable timeline or route where each point opens a short note with its source. Output one HTML file.',
    },
  },
  {
    id: 'book', format: 'PPTX', preview: '/media/new-chat/book.webp',
    title: { zh: '读书分享会', en: 'Book talk' },
    description: { zh: '讲清一本书：情节、金句和你的想法', en: 'A book in a few slides: plot, quotes and your take' },
    prompt: {
      zh: '帮我准备一份读书分享的演示稿。先问我书名、我最喜欢的部分和想跟同学分享的观点，再做成 10 页以内的 PPTX：作者和背景、故事梗概、两三句金句、我的观点和一个讨论问题。观点部分只给结构，内容我自己写。',
      en: 'Help me prepare slides for a book talk. First ask me the book, my favourite part and what I want to share, then make a PPTX of up to 10 slides: author and background, the story, two or three quotes, my view and a question for discussion. Give only the structure for my view; I will write it.',
    },
  },
  {
    id: 'study', format: 'XLSX', preview: '/media/new-chat/study.webp',
    title: { zh: '期末复习计划', en: 'Exam revision plan' },
    description: { zh: '按科目和时间排好，每天打勾', en: 'Subjects and slots laid out, ticked off each day' },
    prompt: {
      zh: '帮我做一份期末复习计划表。先问我离考试还有几天、每天能用的时间、各科的考试日期和最担心的科目，再排成一张按天和时段划分的 Excel 表，薄弱科目多排一些，留出休息和错题时间，并加一列完成进度。',
      en: 'Help me make an exam revision plan. First ask me how many days are left, how much time I have each day, each exam date and the subjects I worry about most, then lay out an Excel sheet by day and time slot with more time for weak subjects, breaks and error review, and a progress column.',
    },
  },
  {
    id: 'portfolio', format: 'HTML', preview: '/media/new-chat/portfolio.webp',
    title: { zh: '个人作品集', en: 'Personal portfolio' },
    description: { zh: '把比赛、作品和爱好放进一个网站', en: 'Competitions, projects and hobbies on one site' },
    prompt: {
      zh: '帮我做一个个人作品集网站。先问我想展示的作品、比赛和获奖、兴趣爱好，以及想给谁看（比如申请学校、社团），再做成一个单页网站：自我介绍、作品卡片和获奖经历。输出一个 HTML 文件。不要编造我没提供的经历。',
      en: 'Help me build a personal portfolio site. First ask me the projects, competitions and awards, and hobbies to show, and who it is for (say, a school application or a club), then make a single page with an introduction, project cards and awards. Output one HTML file. Do not invent anything I did not tell you.',
    },
  },
  {
    id: 'club', format: 'PPTX', preview: '/media/new-chat/club.webp',
    title: { zh: '社团招新宣讲', en: 'Club recruiting talk' },
    description: { zh: '几页讲清社团做什么、为什么值得来', en: 'What your club does and why to join, in a few slides' },
    prompt: {
      zh: '帮我做一份社团招新宣讲的 PPTX。先问我社团名称、平时做什么、取得过什么成绩、活动时间和报名方式，再做成 6 页左右、活泼醒目的演示稿，最后一页放报名方式。',
      en: 'Help me make a club recruiting deck. First ask me the club’s name, what it does, what it has achieved, when it meets and how to sign up, then make a lively ~6-slide PPTX ending with how to join.',
    },
  },
  {
    id: 'plan', format: 'DOCX', preview: '/media/new-chat/plan.webp',
    title: { zh: '活动策划书', en: 'Event proposal' },
    description: { zh: '义卖、班会、运动会，流程预算一次理清', en: 'A fundraiser or class event, schedule and budget in order' },
    prompt: {
      zh: '帮我写一份校园活动策划书。先问我活动是什么（比如义卖、班会、运动会）、时间地点、参与人数和预算，再输出一份 Word 文档：活动目的、流程表、分工、预算和安全注意事项。',
      en: 'Help me write a school event proposal. First ask me what the event is (a fundraiser, a class meeting, a sports day), when and where, how many people and the budget, then output a Word document with the purpose, a schedule, roles, the budget and safety notes.',
    },
  },
  {
    id: 'budget', format: 'XLSX', preview: '/media/new-chat/budget.webp',
    title: { zh: '班级活动预算', en: 'Class trip budget' },
    description: { zh: '春游、聚会的花费，每人多少一目了然', en: 'What a trip costs and each person’s share' },
    prompt: {
      zh: '帮我做一份班级活动预算表。先问我活动内容、人数和要花钱的项目（交通、门票、餐饮等）的价格，再做成 Excel 表：每项小计、合计、每人平均，加一张花费占比图，公式要能自动计算。',
      en: 'Help me make a class event budget. First ask me what the event is, how many people are going and the cost of each item (transport, tickets, food), then make an Excel sheet with subtotals, a total, the cost per person and a chart of where the money goes, using formulas that recalculate.',
    },
  },
]

/** The row of starters: scrolls sideways, with arrows that page through it. */
function StarterRow({ zh, pick, selectedId, onChoose, onPreview }) {
  const trackRef = useRef(null)
  const [edges, setEdges] = useState({ start: true, end: false })
  const measure = useCallback(() => {
    const track = trackRef.current
    if (track) setEdges({ start: track.scrollLeft <= 2, end: track.scrollLeft + track.clientWidth >= track.scrollWidth - 2 })
  }, [])
  useEffect(() => {
    measure()
    const observer = new ResizeObserver(measure)
    if (trackRef.current) observer.observe(trackRef.current)
    return () => observer.disconnect()
  }, [measure])
  const page = direction => {
    const track = trackRef.current
    if (track) track.scrollBy({ left: direction * track.clientWidth, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }
  return (
    <section className="new-chat-starters" aria-labelledby="new-chat-starters-title">
      <div className="new-chat-starters__head">
        <h2 id="new-chat-starters-title">{zh ? `从一个作品开始 · ${starters.length} 个` : `Start from a project · ${starters.length}`}</h2>
        <div className="new-chat-starters__nav">
          <button type="button" onClick={() => page(-1)} disabled={edges.start} aria-label={zh ? '上一组作品' : 'Previous projects'}><ArrowLeftIcon size={15} strokeWidth={1.8} /></button>
          <button type="button" onClick={() => page(1)} disabled={edges.end} aria-label={zh ? '下一组作品' : 'Next projects'}><ArrowRightIcon size={15} strokeWidth={1.8} /></button>
        </div>
      </div>
      <div className={`new-chat-starters__grid${edges.start ? '' : ' can-back'}${edges.end ? '' : ' can-forward'}`} ref={trackRef} onScroll={measure}>
        {starters.map((starter) => (
          <div className="new-chat-starter-slot" key={starter.id}>
            <button type="button" className={`new-chat-starter${selectedId === starter.id ? ' is-selected' : ''}`} onClick={() => onChoose(starter.id)} aria-pressed={selectedId === starter.id}>
              <span className="new-chat-starter__preview">
                <img src={starter.preview} alt="" loading="lazy" decoding="async" />
                <span className="new-chat-starter__format">{starter.format}</span>
              </span>
              <span className="new-chat-starter__copy">
                <strong>{pick(starter.title)}</strong>
                <small>{pick(starter.description)}</small>
              </span>
            </button>
            <button type="button" className="new-chat-starter__peek" onClick={() => onPreview(starter.id)} aria-label={`${zh ? '预览' : 'Preview'} ${pick(starter.title)}`} title={zh ? '预览效果' : 'Preview'}><EyeIcon size={15} strokeWidth={1.8} /></button>
          </div>
        ))}
      </div>
    </section>
  )
}

/** A starter shown large, with the prompt it fills in; ← and → move through the others. */
function StarterPreview({ zh, pick, id, onMove, onUse, onClose }) {
  const index = starters.findIndex((starter) => starter.id === id)
  const starter = starters[index]
  const dialogRef = useRef(null)
  useEffect(() => {
    const previous = document.activeElement
    dialogRef.current?.querySelector('.new-chat-preview__use')?.focus()
    const keydown = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose() }
      if (event.key === 'ArrowLeft') onMove(-1)
      if (event.key === 'ArrowRight') onMove(1)
    }
    document.addEventListener('keydown', keydown)
    return () => { document.removeEventListener('keydown', keydown); previous?.focus?.() }
  }, [onClose, onMove])
  if (!starter) return null
  return createPortal(
    <div className="new-chat-preview" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="new-chat-preview__dialog" role="dialog" aria-modal="true" aria-labelledby="new-chat-preview-title" ref={dialogRef}>
        <div className="new-chat-preview__stage">
          <img src={starter.preview} alt={zh ? `${pick(starter.title)}的效果示例` : `Example of ${pick(starter.title)}`} />
          <span className="new-chat-starter__format">{starter.format}</span>
          <button type="button" className="new-chat-preview__step is-back" onClick={() => onMove(-1)} aria-label={zh ? '上一个作品' : 'Previous project'}><ArrowLeftIcon size={18} strokeWidth={1.8} /></button>
          <button type="button" className="new-chat-preview__step is-forward" onClick={() => onMove(1)} aria-label={zh ? '下一个作品' : 'Next project'}><ArrowRightIcon size={18} strokeWidth={1.8} /></button>
        </div>
        <div className="new-chat-preview__body">
          <div className="new-chat-preview__title">
            <h2 id="new-chat-preview-title">{pick(starter.title)}</h2>
            <span>{index + 1} / {starters.length}</span>
          </div>
          <p>{pick(starter.description)}</p>
          <div className="new-chat-preview__prompt"><b>{zh ? '会填进对话框的提示词' : 'The prompt it fills in'}</b>{pick(starter.prompt)}</div>
          <p className="new-chat-preview__note">{zh ? '这是示意效果。NeoHub 会先问你自己的内容，做出来的是你的作品。' : 'An example of the result. NeoHub asks for your own content first, so what it makes is yours.'}</p>
          <div className="new-chat-preview__actions">
            <button type="button" className="new-chat-preview__use" onClick={() => onUse(starter.id)}>{zh ? '用这个开始' : 'Start with this'}<ArrowRightIcon size={14} strokeWidth={1.8} /></button>
            <button type="button" onClick={onClose}>{zh ? '再看看' : 'Keep looking'}</button>
          </div>
        </div>
        <button type="button" className="new-chat-preview__close" onClick={onClose} aria-label={zh ? '关闭预览' : 'Close preview'}><CloseIcon size={18} strokeWidth={1.8} /></button>
      </div>
    </div>,
    document.body,
  )
}

function greeting(zh, hour) {
  if (hour < 5) return zh ? '夜深了' : 'Working late'
  if (hour < 12) return zh ? '早上好' : 'Good morning'
  if (hour < 18) return zh ? '下午好' : 'Good afternoon'
  return zh ? '晚上好' : 'Good evening'
}

export default function NewChatView({ onSendMessage, language, historyLoading, agentError, isGenerating = false, onStopGeneration, isSidebarOpen = true, onToggleSidebar, onOpenLab, t, user, model = '', models = [], modelLoading = false, onModelChange }) {
  const text = (key, fallback, values) => (typeof t === 'function' ? t(key, values) : fallback)
  const [selectedId, setSelectedId] = useState('')
  const [composerKey, setComposerKey] = useState(0)
  const [linkedSkill] = useState(() => {
    if (typeof window === 'undefined') return null
    const id = new URLSearchParams(window.location.search).get('skill')
    return id && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null
  })
  // `/new?library=1` (from the library) starts with the chosen items and a prompt for them.
  const [libraryDraft] = useState(() => {
    if (typeof window === 'undefined' || new URLSearchParams(window.location.search).get('library') !== '1') return null
    return readLibraryDraft()
  })
  useEffect(() => {
    if (libraryDraft) clearLibraryDraft()
    if (linkedSkill || libraryDraft) window.history.replaceState(window.history.state, '', window.location.pathname)
  }, [linkedSkill, libraryDraft])
  const inputRef = useRef(null)
  const zh = String(language || '').toLowerCase().startsWith('zh')
  const pick = (value) => (zh ? value.zh : value.en)
  const selected = starters.find((starter) => starter.id === selectedId)
  const selectedPrompt = selected ? pick(selected.prompt) : libraryDraft?.prompt || ''
  const name = accountIdentity(user).title
  const [now] = useState(() => new Date())
  const today = now.toLocaleDateString(zh ? 'zh-CN' : 'en-US', { month: 'long', day: 'numeric', weekday: 'long' })

  useEffect(() => {
    if (selectedPrompt || libraryDraft) inputRef.current?.focus()
  }, [selectedPrompt, libraryDraft, composerKey])

  const [previewId, setPreviewId] = useState('')
  const closePreview = useCallback(() => setPreviewId(''), [])
  const movePreview = useCallback((step) => setPreviewId((id) => starters[(starters.findIndex((starter) => starter.id === id) + step + starters.length) % starters.length].id), [])
  const handleStarterClick = (id) => {
    setSelectedId(id)
    setComposerKey((key) => key + 1)
  }

  return (
    <div className="new-chat-view">
      <header className="workspace-topbar workspace-topbar--no-upgrade">
        <SidebarMenuButton className="new-chat-view__menu" open={isSidebarOpen} onClick={onToggleSidebar} labelOpen={text('nav.collapseSidebar', 'Collapse sidebar')} labelClosed={text('chat.openList', 'Open conversation list')} />
        <span className="workspace-topbar__title">{text('new.title', 'New chat')}</span>
        {onOpenLab && <button type="button" className="workspace-topbar__lab" onClick={onOpenLab} aria-label={buildLabel(zh)} title={buildLabel(zh)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" /></svg><span>Build<small>{MODE_COPY.build.tagline[zh ? 'zh' : 'en']}</small></span><BuildMark user={user} /></button>}
      </header>
      {agentError && <div className="agent-history-error" role="alert">{agentError}</div>}
      <div className="new-chat-view__scroll">
        <div className="new-chat-stage">
          <header className="new-chat-stage__intro">
            <p className="new-chat-stage__date">{today}</p>
            <h1>
              <span>{greeting(zh, now.getHours())}{name ? (zh ? '，' : ', ') : ''}{name && <em>{name}</em>}{zh ? '。' : '. '}</span>
              <span>{zh ? '今天有什么妙想？' : 'What shall we make today?'}</span>
            </h1>
            <p className="new-chat-stage__hint">{zh ? '说说你想做什么。NeoHub 会边做边把每一步展示给你，做好的文件自动收进资料库。' : 'Say what you want to make. You can watch every step as it works, and the finished files go into your library.'}</p>
          </header>
          {/* The composer leads the empty page; once a message is sent the chat view docks it at the bottom. */}
          <div className="new-chat-stage__composer">
            <MessageComposer t={t} language={language} disabled={historyLoading} key={`${composerKey}-${selectedPrompt}`} inputRef={inputRef} initialValue={selectedPrompt} groupName={!selected && libraryDraft?.groupName} initialSkillIds={linkedSkill && !selected ? [linkedSkill] : undefined} initialLibraryItems={libraryDraft?.items} onSend={onSendMessage} isStreaming={isGenerating} onStop={onStopGeneration} model={model} models={models} modelLoading={modelLoading} onModelChange={onModelChange} />
          </div>
          <StarterRow zh={zh} pick={pick} selectedId={selectedId} onChoose={handleStarterClick} onPreview={setPreviewId} />
          {previewId && <StarterPreview zh={zh} pick={pick} id={previewId} onMove={movePreview} onUse={(id) => { setPreviewId(''); handleStarterClick(id) }} onClose={closePreview} />}
        </div>
      </div>
    </div>
  )
}
