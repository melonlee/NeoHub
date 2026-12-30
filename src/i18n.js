export const LANGUAGE_STORAGE_KEY = 'neohub:language'

export const COPY = Object.freeze({
  en: {
    'brand.name': 'NeoHub', 'brand.headline': 'Create with AI, together.', 'brand.motto': 'Create with AI. Find your people. Keep your work.', 'signup.videoEyebrow': 'Think it, then make it',
    'nav.newChat': 'New chat', 'nav.unread': 'New result', 'nav.search': 'Search conversations', 'nav.closeSearch': 'Close conversation search', 'nav.clearSearch': 'Clear search',
    'nav.yourConversations': 'Your conversations', 'nav.clearList': 'Clear list', 'nav.restoreAll': 'Restore all', 'nav.today': 'Today', 'nav.previous7': 'Previous 7 days', 'nav.earlier': 'Earlier',
    'nav.result': 'result', 'nav.results': 'results', 'nav.settings': 'Settings', 'nav.profile': 'You', 'nav.closeList': 'Close conversation list', 'nav.collapseSidebar': 'Collapse sidebar',
    'nav.searchPlaceholder': 'Search conversations', 'nav.history': 'Conversation history', 'nav.rename': 'Rename conversation', 'nav.delete': 'Delete conversation', 'nav.saveName': 'Save name', 'nav.cancelRename': 'Cancel rename', 'nav.newName': 'New name for {title}',
    'nav.clearTitle': 'Your list is clear', 'nav.noResults': 'No conversations found', 'nav.freshStart': 'A fresh start', 'nav.restoreCopy': 'Your chats are still here. Restore your list whenever you need it.', 'nav.noResultsCopy': 'Try a different title or clear your search.', 'nav.freshStartCopy': 'Start a conversation and find it here when you need it.', 'nav.restoreChats': 'Restore conversations', 'nav.startNew': 'Start a new chat',
    'chat.openList': 'Open conversation list', 'chat.skip': 'Skip to conversation', 'chat.spaceSubtitle': 'Your space to think things through', 'chat.you': 'You', 'chat.edit': 'Edit message', 'chat.editText': 'Edit message text', 'chat.cancel': 'Cancel', 'chat.save': 'Save',
    'chat.assistant': 'NeoHub', 'chat.writing': 'Writing…', 'chat.thinking': 'Thinking…', 'chat.stopped': 'Stopped. Send another message whenever you want to keep going.', 'chat.tryAgain': 'Try again', 'chat.actions': 'Message actions', 'chat.like': 'Like response', 'chat.dislike': 'Dislike response', 'chat.copy': 'Copy response', 'chat.copied': 'Copied', 'chat.copyFailed': 'Copy failed', 'chat.more': 'More response actions', 'chat.moreTitle': 'More actions', 'chat.editPrompt': 'Edit this message', 'chat.regenerate': 'Regenerate', 'chat.jumpLatest': 'Jump to latest message', 'chat.backLatest': 'Back to latest', 'chat.emptyTitle': 'What can I help with?', 'chat.emptyCopy': 'Ask anything, or start with one of your conversations.', 'chat.start': 'Start a conversation', 'chat.loadingHistory': 'Loading conversation…', 'chat.emptyResponse': 'No reply came back this time. Please try again.', 'chat.responseFailed': 'The response could not be completed. Please try again.',
    'composer.placeholder': 'Share an idea, or ask a question…', 'composer.message': 'Message', 'composer.model': 'AI model', 'composer.stop': 'Stop generating', 'composer.send': 'Send message', 'composer.draft': 'You can write your next message while I reply.', 'composer.mistakes': 'AI makes mistakes too. Double-check anything important.', 'composer.enter': 'Enter to send · Shift ↵ for a new line',
    'new.title': 'New chat', 'new.hint': 'Choose a starting point, then make it your own.', 'new.hello': 'Hi there, {name}', 'new.ask': 'What do you want to make today?', 'new.explore': 'Explore', 'new.exploreDescription': 'Make sense of something new.', 'new.create': 'Create', 'new.createDescription': 'Turn a starting point into a plan.', 'new.refine': 'Refine', 'new.refineDescription': 'Give your work a second look.',
    'new.explain': 'Explain a concept', 'new.explainDescription': 'Quantum computing, with everyday examples', 'new.compare': 'Compare two choices', 'new.compareDescription': 'Lay out the pros and cons', 'new.plan': 'Plan a project', 'new.planDescription': 'Turn an idea into steps you can start on', 'new.draft': 'Plan an essay', 'new.draftDescription': 'Build the structure, then write it yourself', 'new.improve': 'Improve my writing', 'new.improveDescription': 'Keep the meaning. Make it clearer.', 'new.review': 'Check my code', 'new.reviewDescription': 'Find the problems and learn the fix', 'new.explainPrompt': 'Explain quantum computing in simple terms, using an everyday analogy and a short example.', 'new.comparePrompt': 'I can’t decide between two elective courses. First ask me their names, what I enjoy and what I want to do later, then compare them in a table and give a short recommendation.', 'new.planPrompt': 'I want to do a science fair project. First ask me the topic and the deadline, then break it into small steps with a timeline and tell me the first thing I can do today.', 'new.draftPrompt': 'I need to write an essay. First ask me the topic, my teacher’s requirements and my argument, then help me outline it with the key points for each paragraph. I will write the essay myself.', 'new.improvePrompt': 'Help me make a piece of writing clearer and more concise while keeping my voice. Ask me to paste it first, then explain each change.', 'new.reviewPrompt': 'Help me find problems in my code. Ask me to paste it and say what it should do, then point out the problems and explain why, so I can fix them myself.',
    'nav.admin': 'Admin console', 'nav.account': 'Account', 'nav.accountMenu': 'Account menu', 'nav.logout': 'Log out', 'nav.loggingOut': 'Logging out…',
    'signup.back': 'Back to chat', 'signup.eyebrow': 'Learn, connect and create in the age of AI', 'signup.title': 'Welcome to NeoHub', 'signup.subtitle': 'Sign up with your invite code and email.', 'signup.film': 'NeoHub', 'signup.email': 'Email address', 'signup.password': 'Password', 'signup.emailPlaceholder': 'you@example.com', 'signup.passwordPlaceholder': 'At least 6 characters', 'signup.emailRequired': 'Please enter your email address.', 'signup.emailInvalid': 'Enter a valid email address.', 'signup.passwordRequired': 'Please enter a password.', 'signup.passwordShort': 'Use at least 6 characters.', 'signup.showPassword': 'Show password', 'signup.hidePassword': 'Hide password', 'signup.success': 'You are signed up.', 'signup.submit': 'Sign up', 'signup.loginPrompt': 'Already have an account?', 'signup.login': 'Login', 'signup.footer': 'Your conversations and work are saved to your account.',
  },
  zh: {
    'brand.name': 'NeoHub', 'brand.headline': '和同好一起用 AI 创作', 'brand.motto': '和同好一起创作，让作品越积越多。', 'signup.videoEyebrow': '想到，就做出来',
    'nav.newChat': '新对话', 'nav.unread': '有新结果', 'nav.search': '搜索对话', 'nav.closeSearch': '关闭对话搜索', 'nav.clearSearch': '清除搜索', 'nav.clearList': '清空列表', 'nav.restoreAll': '恢复全部', 'nav.yourConversations': '你的对话', 'nav.today': '今天', 'nav.previous7': '最近 7 天', 'nav.earlier': '更早',
    'nav.result': '条结果', 'nav.results': '条结果', 'nav.settings': '设置', 'nav.profile': '你', 'nav.closeList': '关闭对话列表', 'nav.collapseSidebar': '收起侧栏', 'nav.searchPlaceholder': '搜索对话', 'nav.history': '对话历史', 'nav.rename': '重命名对话', 'nav.delete': '删除对话', 'nav.saveName': '保存名称', 'nav.cancelRename': '取消重命名', 'nav.newName': '新的对话名称：{title}',
    'nav.clearTitle': '列表已清空', 'nav.noResults': '没有找到对话', 'nav.freshStart': '从这里开始', 'nav.restoreCopy': '对话仍然保留，需要时可以恢复列表。', 'nav.noResultsCopy': '试试其他标题，或清除搜索。', 'nav.freshStartCopy': '开始一段对话，它会出现在这里。', 'nav.restoreChats': '恢复对话', 'nav.startNew': '开始新对话',
    'chat.openList': '打开对话列表', 'chat.skip': '跳到对话内容', 'chat.spaceSubtitle': '在这里理清思路', 'chat.you': '你', 'chat.edit': '编辑消息', 'chat.editText': '编辑消息内容', 'chat.cancel': '取消', 'chat.save': '保存', 'chat.assistant': 'NeoHub', 'chat.writing': 'NeoHub 正在写…', 'chat.thinking': 'NeoHub 正在想…', 'chat.stopped': '已经停下。想继续的话，再发一条消息就行。', 'chat.tryAgain': '重试', 'chat.actions': '消息操作', 'chat.like': '喜欢回复', 'chat.dislike': '不喜欢回复', 'chat.copy': '复制回复', 'chat.copied': '已复制', 'chat.copyFailed': '复制失败', 'chat.more': '更多回复操作', 'chat.moreTitle': '更多操作', 'chat.editPrompt': '修改这条消息', 'chat.regenerate': '重新生成', 'chat.jumpLatest': '跳到最新消息', 'chat.backLatest': '回到最新位置', 'chat.emptyTitle': '我能帮你做什么？', 'chat.emptyCopy': '直接问，或者从左边打开一段已有的对话。', 'chat.start': '开始对话', 'chat.loadingHistory': '正在加载对话…', 'chat.emptyResponse': '这次没有收到回复内容，请再试一次。', 'chat.responseFailed': '这次回复没有完成，请再试一次。',
    'composer.placeholder': '说说你的想法，或者问个问题…', 'composer.message': '消息', 'composer.model': 'AI 模型', 'composer.stop': '停止生成', 'composer.send': '发送消息', 'composer.draft': 'NeoHub 回复的时候，你可以先写下一条。', 'composer.mistakes': 'NeoHub 也会出错，重要的内容请自己再查证。', 'composer.enter': 'Enter 发送 · Shift ↵ 换行',
    'new.title': '新对话', 'new.hint': '选一个起点，再改成你自己的想法。', 'new.hello': '你好，{name}', 'new.ask': '今天想做点什么？', 'new.explore': '探索', 'new.exploreDescription': '弄懂一件新事物。', 'new.create': '创作', 'new.createDescription': '把一个点子变成计划。', 'new.refine': '打磨', 'new.refineDescription': '回头再打磨一遍。', 'new.explain': '解释一个概念', 'new.explainDescription': '用生活里的例子讲懂量子计算', 'new.compare': '比较两个选择', 'new.compareDescription': '把利弊并排摆清楚', 'new.plan': '规划一个项目', 'new.planDescription': '把想法拆成能动手的步骤', 'new.draft': '理清文章思路', 'new.draftDescription': '先搭好结构，正文自己写', 'new.improve': '改进我的文字', 'new.improveDescription': '保留原意，让表达更清楚', 'new.review': '检查我的代码', 'new.reviewDescription': '找出问题，弄懂怎么修', 'new.explainPrompt': '用日常比喻和短例子，简单解释量子计算。', 'new.comparePrompt': '我在纠结选哪门选修课。先问我两门课的名字、我的兴趣和以后的打算，再用表格比较利弊，最后给一个简短建议。', 'new.planPrompt': '我想做一个科学展项目。先问我题目和截止日期，再帮我拆成小步骤、排出时间表，并告诉我今天就能开始的第一步。', 'new.draftPrompt': '我要写一篇文章。先问我题目、老师的要求和我的观点，再帮我列出结构和每段要讲的要点。正文我自己来写。', 'new.improvePrompt': '帮我把一段文字改得更清楚、更简洁，保留我的语气。请先让我贴上原文，再逐条说明为什么这样改。', 'new.reviewPrompt': '帮我检查代码里的问题。请先让我贴上代码并说明它应该做什么，再指出问题、解释原因，让我自己动手修改。',
    'nav.admin': '后台管理', 'nav.account': '账号', 'nav.accountMenu': '账号菜单', 'nav.logout': '退出登录', 'nav.loggingOut': '正在退出…',
    'signup.back': '返回对话', 'signup.eyebrow': '在 AI 时代学习、交流、创造', 'signup.title': '欢迎来到 NeoHub', 'signup.subtitle': '用邀请码和邮箱注册。', 'signup.film': 'NeoHub', 'signup.email': '邮箱地址', 'signup.password': '密码', 'signup.emailPlaceholder': 'you@example.com', 'signup.passwordPlaceholder': '至少 6 个字符', 'signup.emailRequired': '请输入邮箱地址。', 'signup.emailInvalid': '请输入有效的邮箱地址。', 'signup.passwordRequired': '请输入密码。', 'signup.passwordShort': '请至少使用 6 个字符。', 'signup.showPassword': '显示密码', 'signup.hidePassword': '隐藏密码', 'signup.success': '注册成功。', 'signup.submit': '注册', 'signup.loginPrompt': '已经有账号？', 'signup.login': '登录', 'signup.footer': '你的对话和作品会保存在账号里。',
  },
})

export function normalizeLanguage(language) {
  return String(language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function createTranslator(language = 'en') {
  const locale = normalizeLanguage(language)
  return (key, values = {}) => {
    const template = COPY[locale][key] || COPY.en[key] || key
    return template.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '')
  }
}

export function readBrowserLanguage() {
  if (typeof navigator === 'undefined') return 'en'
  const primary = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages[0]
    : navigator.language
  return primary ? normalizeLanguage(primary) : 'en'
}

export function readStoredLanguage() {
  if (typeof window === 'undefined') return 'zh'
  try {
    const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)
    if (stored) return normalizeLanguage(stored)
  } catch { /* storage is optional */ }
  return 'zh'
}

export function persistLanguage(language) {
  if (typeof window === 'undefined') return
  try { window.localStorage.setItem(LANGUAGE_STORAGE_KEY, normalizeLanguage(language)) } catch { /* storage is optional */ }
}
