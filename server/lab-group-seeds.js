// Example interest groups written once when the platform starts with interest groups enabled,
// so the corridor is not empty on day one. Their members are placeholder accounts
// (no email, disabled, so nobody can sign in as them or claim them). Times count
// back from the moment they are written: `h` is hours ago. In each answer, [n]
// points at the n-th key in `cites`. The admin console shows them with the review
// note below, so they can be closed once real groups take their place.

export const SEED_NOTE = '冷启动示例小组：成员是占位账号。真实小组多起来以后，可以在这里下架。'

export const SEED_PEOPLE = {
  daniel: 'Daniel 学长', wang: '王教练', lin: '林老师', yuki: 'Yuki', mia: 'Mia 陈',
  leo: 'Leo 周', anan: '许安安', chuan: '王小川', iris: 'Iris', tangguo: '唐果',
  ethan: 'Ethan', susu: '苏苏', kevin: 'Kevin Z', nuo: '陈一诺',
}

export const LAB_GROUP_SEEDS = [
  {
    slug: 'ai-makers', name: 'AI 小发明社', field: 'ai', tags: ['做小应用', '提示词', 'Python'], h: 400,
    description: '每周用 AI 做一个能用的小东西：单词卡、课表助手、社团报名表。不比谁懂得多，比谁先做出来。',
    agentName: '小助教', owner: 'lin', members: ['mia', 'leo', 'anan', 'ethan', 'nuo', 'iris'],
    agentInstructions: '面向初高中生。先给能马上动手的一步，再解释原理。涉及代码时给完整可运行的最小示例，并提醒不要把 API Key 写进代码或发到群里。',
    sections: [
      { title: '先看这些', items: [
        { key: 'guide', kind: 'note', title: '新人上手：第一周做什么',
          body: '第一周只做一件事：用 Build 模式做一个「单词卡」网页。\n1. 在 Build 里描述你想要的样子，比如「左边是英文，点一下翻过来看中文，可以标记会了/不会」。\n2. 跑起来以后，至少改三次：改颜色、加一个功能、修一个 bug。每次只提一个要求，比一次说一大段更容易成功。\n3. 做完把截图和你用的提示词发到小组里，别人能照着做出来，才算真的会了。\n常见卡点：页面空白时先让 AI「检查控制台报错」；改坏了就说「回到上一个能用的版本」。' },
        { key: 'prompt', kind: 'note', title: '提示词四件套：角色、任务、限制、例子',
          body: '写提示词时可以按四件套检查：\n角色：你希望 AI 以什么身份回答，例如「你是一位耐心的高中物理老师」。\n任务：要它做什么，越具体越好，例如「把这段笔记整理成 5 道选择题」。\n限制：字数、格式、难度、不要做什么，例如「每题四个选项，只有一个正确，不要出超纲内容」。\n例子：给一道你满意的题当样板，AI 会照着风格出。\n少了哪一件，结果通常就在哪一方面跑偏。先补「限制」，效果提升最明显。' },
        { key: 'pguide', kind: 'link', title: 'Prompt Engineering Guide（中文版）', url: 'https://www.promptingguide.ai/zh',
          body: '提示工程指南。介绍零样本、少样本、思维链等提示技巧，每种技巧都附有示例提示和输出。适合在会写基本提示词以后系统地看一遍。' },
      ] },
      { title: '工具与 Skill', items: [
        { key: 'slides', kind: 'skill', name: 'frontend-slides', description: '把一个主题或一份笔记做成可以在浏览器里播放的网页幻灯片。' },
        { key: 'pytut', kind: 'link', title: 'Python 官方教程（中文）', url: 'https://docs.python.org/zh-cn/3/tutorial/',
          body: 'Python 官方入门教程。从把 Python 当计算器用开始，依次介绍变量、流程控制、函数、数据结构、模块和文件读写。每节都有可以直接运行的小例子。' },
      ] },
    ],
    messages: [
      { key: 'm1', by: 'anan', h: 50, body: '这周的单词卡我做出来了！加了一个「只看不会的」按钮，复习的时候超好用' },
      { by: 'mia', h: 49, body: '求提示词！我做的翻转动画一直是卡的', replyTo: 'm1' },
      { key: 'q1', by: 'leo', h: 26, body: '@小助教 我让 AI 出练习题，它总是出得太难或者超纲，怎么让它稳定一点？', ask: true },
      { agent: 'q1', h: 26, tokens: 640, cites: ['prompt', 'guide'],
        body: '多半是提示词里缺了「限制」这一项 [1]。可以这样补：\n1. 写清年级和范围：「初二物理，只考浮力这一章」。\n2. 写清题型和数量：「5 道选择题，每题四个选项」。\n3. 给一道你觉得难度刚好的题当例子，让它照着出。\n出完以后挑一道不满意的，直接告诉它哪里不对，再让它重出，比整组重来更快 [2]。' },
      { by: 'leo', h: 25, body: '加了例子以后好多了，难度一下就对上了 👍' },
      { system: 'iris', h: 8, body: 'Iris加入了小组' },
      { key: 'm2', by: 'iris', h: 3, body: '大家好，我想给我们社团做一个报名表，报完自动排好面试时间，这个难吗？' },
      { by: 'ethan', h: 2, body: '不难，我上学期做过类似的。先让 Build 做表单，再让它把报名结果导出成表格，排时间那一步单独问', replyTo: 'm2' },
      { by: 'mia', h: 0.9, body: '单词卡的翻转动画我解决了！让 AI 用 CSS 的 transform 写，比用 JS 顺滑多了' },
      { by: 'anan', h: 0.7, body: '求分享提示词 🙏' },
      { by: 'mia', h: 0.5, body: '「卡片点击时绕 Y 轴翻转 180 度，背面显示中文，动画 0.4 秒，只用 CSS」，就这一句' },
      { key: 'q2', by: 'iris', h: 0.2, body: '@小助教 做报名表的时候，大家填的手机号放在哪里比较安全？', ask: true },
      { agent: 'q2', h: 0.2, tokens: 520, cites: ['guide'],
        body: '先想清楚是不是真的需要手机号：社团面试通常留班级和姓名就够了，少收一项就少一份风险。\n如果一定要收：\n1. 不要把报名数据直接写在网页代码里，也不要发到公开的群聊。\n2. 表格只分享给负责面试的同学，用完按时删除。\n3. 页面上写一句「信息只用于本次面试安排」。\n做法上可以先按资料里的流程把表单做出来 [1]，存储的部分再单独问我。' },
    ],
    featured: ['q1'],
  },
  {
    slug: 'quant-101', name: '量化入门实验室', field: 'quant', tags: ['回测', 'Python', '数据'], h: 380,
    description: '用 Python 和公开数据学习怎么验证一个交易想法。只做研究和模拟，不荐股、不带单。',
    agentName: 'Q助教', owner: 'daniel', members: ['kevin', 'ethan', 'chuan', 'nuo', 'yuki'],
    agentInstructions: '只讲方法和代码，不预测行情、不推荐具体股票。涉及收益的问题都要提醒：回测结果不代表未来，本组内容不构成投资建议。',
    sections: [
      { title: '入门路线', items: [
        { key: 'rules', kind: 'note', title: '组规：我们只做研究',
          body: '本组只讨论研究方法：怎么拿数据、怎么写回测、怎么判断一个结果靠不靠谱。\n不讨论「明天买什么」，不晒实盘收益，不拉人带单。违反的消息会被删除。\n未成年人不能自己开证券账户，所有练习都用历史数据和模拟账户完成。' },
        { key: 'pitfalls', kind: 'note', title: '回测里最常见的三个坑',
          body: '1. 未来函数：用到了当时还不知道的数据，比如用当天收盘价决定当天开盘买入。检查方法：每一笔交易只能用信号产生之前的数据。\n2. 幸存者偏差：只用今天还在交易的股票做回测，把中途退市的都漏掉了，结果会偏好。\n3. 过度拟合：参数调到历史上刚好最好看，换一段时间就失效。办法是把数据分成两段，前一段调参，后一段只验证、不再改。\n另外别忘了手续费和滑点，很多「高收益」策略扣掉成本就没了。' },
        { key: 'ma', kind: 'note', title: '练习一：双均线策略的最小实现',
          body: '思路：短期均线（例如 5 日）上穿长期均线（例如 20 日）时持有，下穿时空仓。\n步骤：\n1. 用 pandas 读入日线收盘价，按日期排序。\n2. df["fast"] = df.close.rolling(5).mean()，df["slow"] = df.close.rolling(20).mean()。\n3. 信号：df["pos"] = (df.fast > df.slow).astype(int).shift(1)。shift(1) 是为了避免未来函数：今天的信号明天才执行。\n4. 收益：df["ret"] = df.close.pct_change() * df.pos。\n5. 和一直持有对比，画两条累计收益曲线。' },
      ] },
      { title: '数据与工具', items: [
        { key: 'pandas', kind: 'link', title: 'pandas 入门文档', url: 'https://pandas.pydata.org/docs/getting_started/index.html',
          body: 'pandas 官方入门。介绍 DataFrame 和 Series、读取 CSV、筛选行列、按时间处理数据、分组统计和画图。rolling 窗口函数可以用来计算移动平均。' },
        { key: 'backtest', kind: 'link', title: 'What Is Backtesting?（Investopedia）', url: 'https://www.investopedia.com/terms/b/backtesting.asp',
          body: '回测是用历史数据检验交易策略的方法。好的回测要包含足够长、覆盖不同市场环境的数据，考虑交易成本，并警惕过度拟合与幸存者偏差。回测表现好并不保证未来表现。' },
        { key: 'story', kind: 'skill', name: 'data-storytelling', description: '把一组数据和图表整理成有结论、有重点的一页报告。' },
      ] },
    ],
    messages: [
      { by: 'kevin', h: 70, body: '双均线跑通了！但收益比一直持有还低，是我写错了吗' },
      { key: 'q1', by: 'chuan', h: 30, body: '@Q助教 为什么我的回测收益特别高，年化 80%，感觉不太对', ask: true },
      { agent: 'q1', h: 30, tokens: 710, cites: ['pitfalls', 'ma'],
        body: '年化 80% 先别高兴，优先排查未来函数 [1]：\n1. 看信号那一列有没有 shift(1)。没有的话，就是用今天的收盘价决定了今天的持仓，收益会虚高 [2]。\n2. 看股票池是不是只有现在还在交易的股票，这会带来幸存者偏差。\n3. 把手续费加进去再跑一次。\n三项都排除了还很高，再把数据分成前后两段分别看。另外提醒一句：回测结果不代表未来，本组内容不构成投资建议。' },
      { by: 'chuan', h: 29, body: '……果然是没 shift，改完变成 9% 了 😂' },
      { by: 'daniel', h: 29, body: '这就是为什么第一课先讲坑。9% 才是真实的样子' },
      { by: 'nuo', h: 5, body: '有没有人试过把成交量也加进信号里？' },
      { key: 'q2', by: 'yuki', h: 2, body: '@Q助教 回测做完以后，怎么写一份让别人看得懂的报告？', ask: true },
      { agent: 'q2', h: 2, tokens: 480, cites: ['backtest'],
        body: '一份能看懂的回测报告，按这个顺序写：\n1. 一句话结论：策略在什么时间段、相对什么基准、表现如何。\n2. 测试条件：数据区间、股票池、手续费假设 [1]。\n3. 两三张图：累计收益对比、最大回撤。\n4. 局限：哪些情况没测、可能过度拟合的地方。\n资料架里的 data-storytelling 可以帮你把图表整理成一页。' },
    ],
    featured: ['q1'],
  },
  {
    slug: 'tennis-lab', name: '网球实验室', field: 'sports', tags: ['正手', '发球', '训练计划'], h: 360,
    description: '上传练球视频、记录训练、互相纠动作。周末有线下约球，水平不限。',
    agentName: '小教练', owner: 'wang', members: ['susu', 'tangguo', 'leo', 'kevin', 'mia'],
    agentInstructions: '先问清对方的水平和具体问题，再给一两个最关键的改进点，不要一次给太多。涉及疼痛或受伤时，建议先停练并咨询医生或专业教练。',
    sections: [
      { title: '技术要点', items: [
        { key: 'forehand', kind: 'note', title: '正手五步检查表',
          body: '1. 准备：分腿垫步，看到来球方向马上转肩，而不是先拉拍。\n2. 引拍：肩膀先转，拍子跟着肩膀走到身后，拍头略高于手腕。\n3. 击球点：在身体侧前方，大约前脚斜前一臂远。击球点太靠后，是新手出界最常见的原因。\n4. 发力：蹬地、转髋、转肩，最后才是手臂，力量从下往上传。\n5. 随挥：拍子收到对侧肩膀上方，收拍完整，球才稳。' },
        { key: 'serve', kind: 'note', title: '发球：先求进，再求快',
          body: '新手发球先练「进区率」。一盘里一发进区率低于 50%，比发得慢更吃亏。\n1. 抛球是发球的一半：抛到前脚斜前方、球拍能够到的最高点，抛不好就接住重抛。\n2. 握拍用大陆式，像握锤子。东方式握拍发不出旋转。\n3. 二发用上旋或侧旋，宁可慢也要进。\n每次练习 50 个发球，记下进了几个，一周对比一次。' },
        { key: 'shots', kind: 'link', title: 'Tennis shots（维基百科）', url: 'https://en.wikipedia.org/wiki/Tennis_shots',
          body: '网球击球技术总览：正手、反手（单手与双手）、发球、截击、高压、挑高球、放小球等，并介绍平击、上旋、下旋几种旋转的区别和各自用途。' },
      ] },
      { title: '训练计划', items: [
        { key: 'plan', kind: 'note', title: '四周入门训练计划（每周两次）',
          body: '第 1 周：对墙正手 3 组×30 个，重点是击球点在身前。\n第 2 周：底线对拉，正手斜线 10 分钟，数一数能连续几拍。\n第 3 周：加入反手，正反手交替各 20 个；发球 50 个，记录进区数。\n第 4 周：打计分练习赛，赛后写下最常丢分的一种情况，带到组里讨论。\n每次热身 10 分钟、拉伸 5 分钟，不要省。' },
      ] },
    ],
    messages: [
      { by: 'susu', h: 90, body: '今天对墙打了 100 个正手，手腕有点酸，是不是姿势有问题' },
      { by: 'wang', h: 89, body: '手腕酸多半是在用手腕甩拍。先停两天，下次注意转肩带拍。如果是疼不是酸，一定要先停练' },
      { key: 'q1', by: 'tangguo', h: 20, body: '@小教练 我正手老是出底线，怎么改？', ask: true },
      { agent: 'q1', h: 20, tokens: 590, cites: ['forehand', 'shots'],
        body: '正手出底线，最常见的原因是击球点太靠后，拍面在击球瞬间是打开的 [1]。先只改一个点：\n1. 把击球点提前到前脚斜前方，宁可早一点也别晚。\n2. 收拍收到对侧肩膀上方，让球带上旋，上旋会让球往下坠，更容易落在界内 [2]。\n练的时候让同伴喂慢球，十个里有七个落在发球线和底线之间，再加速度。' },
      { by: 'tangguo', h: 6, body: '按这个练了两次，十个能进六七个了！' },
      { key: 'm1', by: 'kevin', h: 4, body: '周六下午有人约球吗？地点在学校网球场' },
      { by: 'leo', h: 3.5, body: '我可以！3 点以后', replyTo: 'm1' },
      { by: 'mia', h: 0.1, body: '打卡：发球 50 个，进 31 个，比上周多了 7 个 🎾' },
    ],
    featured: ['q1'],
  },
  {
    slug: 'indie-games', name: '独立游戏工坊', field: 'making', tags: ['Godot', '像素美术', 'Game Jam'], h: 340,
    description: '一起做小游戏：从一个能跳的方块开始，到参加一次 Game Jam。程序、美术、音乐都欢迎。',
    agentName: '工坊助教', owner: 'yuki', members: ['ethan', 'nuo', 'anan', 'chuan'],
    agentInstructions: '优先推荐 Godot 4 和免费素材。回答代码问题时用 GDScript，给出能直接粘贴的片段，并说明放在哪个节点的脚本里。',
    sections: [
      { title: '从这里开始', items: [
        { key: 'first', kind: 'note', title: '第一个游戏：会跳的方块',
          body: '目标：一个能左右移动、能跳的方块，掉下平台就重来。\n1. 新建场景，根节点用 CharacterBody2D，加一个 ColorRect 当身体、一个 CollisionShape2D。\n2. 用 Godot 自带的「CharacterBody2D 基础移动」脚本模板，就已经能走能跳。\n3. 平台用 StaticBody2D 加碰撞形状。\n4. 在玩家脚本里判断 position.y > 800 时调用 get_tree().reload_current_scene()，掉下去就重来。\n做到这一步再考虑美术，不要一开始就画角色。' },
        { key: 'godot', kind: 'link', title: 'Godot 官方文档：逐步教程', url: 'https://docs.godotengine.org/en/stable/getting_started/step_by_step/index.html',
          body: 'Godot 引擎的入门教程：节点与场景、创建实例、脚本语言、编写第一个脚本、监听玩家输入、使用信号。最后带你从头做完一个完整的 2D 小游戏。' },
      ] },
      { title: '比赛与素材', items: [
        { key: 'jams', kind: 'link', title: 'itch.io Game Jams', url: 'https://itch.io/jams',
          body: 'itch.io 上正在进行和即将开始的 Game Jam 列表。大多数 Jam 为期 48 小时到一周，有指定主题，任何人都可以报名，作品发布在 itch.io 上供大家试玩和评分。' },
        { key: 'scope', kind: 'note', title: 'Game Jam 生存法则',
          body: '1. 第一天结束前就要有能玩的版本，哪怕全是方块。\n2. 只做一个核心玩法，想到的新点子写进「以后再说」清单。\n3. 最后半天只修 bug 和打包，不加新功能。\n4. 美术用统一的小尺寸像素（16×16 或 32×32），风格统一比画得精细重要。' },
      ] },
    ],
    messages: [
      { by: 'ethan', h: 120, body: '会跳的方块做好了，跳起来有点飘，大家是怎么调手感的？' },
      { key: 'q1', by: 'ethan', h: 119, body: '@工坊助教 跳跃手感太飘怎么改？', ask: true },
      { agent: 'q1', h: 119, tokens: 560, cites: ['first', 'godot'],
        body: '「飘」通常是上升和下落用了同样的重力。在玩家脚本里改两处 [1]：\n1. 下落时加大重力：if velocity.y > 0: velocity.y += gravity * 1.5 * delta。\n2. 松开跳跃键时截断上升：if Input.is_action_just_released("ui_accept") and velocity.y < 0: velocity.y *= 0.5。\n这样按得久跳得高、松手就落，手感会利落很多。输入处理的写法可以看资料里的逐步教程 [2]。' },
      { by: 'nuo', h: 60, body: '下个月有个主题 Jam，有人想组队吗？我可以画像素' },
      { by: 'chuan', h: 58, body: '我来写程序！' },
    ],
    featured: ['q1'],
  },
  {
    slug: 'debate-club', name: '英文辩论角', field: 'language', tags: ['WSDC', '立论', '反驳'], h: 300,
    description: '每周一道辩题，练立论、反驳和即兴发言。目标是比赛，也欢迎只想把英语说流利的同学。',
    agentName: 'Coach', owner: 'iris', members: ['mia', 'susu', 'nuo', 'kevin', 'tangguo'],
    agentInstructions: 'Answer in the language the student uses. Give structure and concrete example lines, but do not write a whole speech for them. Encourage them to try first, then give feedback.',
    sections: [
      { title: 'Basics', items: [
        { key: 'peel', kind: 'note', title: '论点结构：PEEL',
          body: 'Point：一句话说出论点。\nExplanation：为什么成立，讲清因果链。\nEvidence / Example：数据、案例或类比。\nLink：回扣辩题，说明这一点为什么让我方赢。\n新手最常缺的是 Explanation：只有观点和例子，没有「为什么」。评委打分时，分析比例子更重要。' },
        { key: 'rebuttal', kind: 'note', title: '反驳四种方式',
          body: '1. 否认事实：对方说的情况不存在或不常见。\n2. 否认逻辑：就算事实成立，也推不出对方的结论。\n3. 否认重要性：成立，但比起我方的影响小得多。\n4. 反转：这一点其实支持我方。\n反驳时先说「They told you X」，再说用的是哪一种，最后说明为什么这一点让我方更占优。' },
        { key: 'wsdc', kind: 'link', title: 'World Schools Debating Championships（维基百科）', url: 'https://en.wikipedia.org/wiki/World_Schools_Debating_Championships',
          body: '世界中学生辩论锦标赛（WSDC）介绍：每队三名辩手，每人 8 分钟陈词加 4 分钟总结，有准备辩题和即兴辩题。评分看内容、风格和策略三个方面。' },
      ] },
      { title: 'This week', items: [
        { key: 'motion', kind: 'note', title: '本周辩题：THBT schools should ban smartphones',
          body: '本周辩题：This House Believes That schools should ban smartphones。\n周三前在组里发你的第一论点（用 PEEL 结构，100 词以内）。\n周五晚上 8 点线上模拟赛，正反方抽签决定。' },
      ] },
    ],
    messages: [
      { key: 'm1', by: 'mia', h: 28, body: 'Prop first point: phones damage focus. Studies show students check phones every few minutes, so banning them lets students concentrate in class.' },
      { by: 'iris', h: 27, body: 'Nice start! Your explanation is still thin — why does checking a phone hurt learning more than, say, daydreaming?', replyTo: 'm1' },
      { key: 'q1', by: 'susu', h: 4, body: '@Coach 反方的话，怎么反驳「手机影响专注」这个点？', ask: true },
      { agent: 'q1', h: 4, tokens: 610, cites: ['rebuttal', 'motion'],
        body: '可以试试第三种和第四种方式 [1]：\n1. 否认重要性：专注问题可以用「上课收手机」解决，不需要全天禁止，正方的方案比问题本身大。\n2. 反转：学会管理手机本身就是学校该教的能力，全面禁止反而让学生离开学校后更不会自控。\n例句：They told you phones hurt focus. Even if true, a classroom rule solves that; a total ban throws away the chance to teach self-control.\n先写你自己的版本，周五模拟赛前发上来我帮你看 [2]。' },
      { by: 'nuo', h: 2.5, body: 'Reversal 这个思路好用！我去改一下我的反驳稿' },
    ],
    featured: [],
  },
  {
    slug: 'study-habits', name: '高效学习研究所', field: 'life', tags: ['番茄钟', '记忆', '时间管理'], h: 260,
    description: '把学习方法当实验来做：每人选一个方法试两周，记录数据，回来分享哪些真的有用。',
    agentName: '研究员', owner: 'lin', members: ['anan', 'yuki', 'chuan', 'iris', 'ethan', 'susu'],
    agentInstructions: '回答时尽量说明背后的研究依据和适用条件，不夸大效果。鼓励学生用小实验验证，而不是照单全收。涉及睡眠、情绪等健康问题时建议和家长、老师或专业人士沟通。',
    sections: [
      { title: '方法卡片', items: [
        { key: 'pomodoro', kind: 'link', title: 'Pomodoro Technique（维基百科）', url: 'https://en.wikipedia.org/wiki/Pomodoro_Technique',
          body: '番茄工作法：把工作切成 25 分钟的专注时段，中间休息 5 分钟，每四个番茄后休息更久。核心是减少中断、把大任务拆小，并记录完成的番茄数。' },
        { key: 'spaced', kind: 'link', title: 'Spaced repetition（维基百科）', url: 'https://en.wikipedia.org/wiki/Spaced_repetition',
          body: '间隔重复：在逐渐拉长的间隔后复习同一内容，利用间隔效应提高长期记忆。常见做法是记忆卡片配合 Leitner 盒子或算法安排复习时间。' },
        { key: 'recall', kind: 'note', title: '主动回忆：合上书再说一遍',
          body: '读完一节以后合上书，用自己的话把要点讲出来或写下来，再翻书对照漏了什么。\n比反复重读更累，但记得更久。研究里把这叫「测试效应」：提取记忆这个动作本身就在加强记忆。\n简单做法：每节课后花 3 分钟，在笔记本背面写下这节课的三个关键词。' },
      ] },
      { title: '两周实验', items: [
        { key: 'experiment', kind: 'note', title: '实验模板：怎么验证一个学习方法',
          body: '1. 选一个方法和一门课，比如「用间隔重复背生物名词」。\n2. 记录基线：用方法之前，一次小测能对多少。\n3. 坚持两周，每天记录用时。\n4. 再测一次，和基线比较。\n5. 写三行总结：效果、花的时间、会不会继续用。\n一次只改一个变量，不然分不清是哪个方法起了作用。' },
      ] },
    ],
    messages: [
      { by: 'chuan', h: 100, body: '番茄钟第一周数据：平均每天 6 个番茄，作业时间从 3 小时降到 2 小时 20 分' },
      { by: 'anan', h: 75, body: '间隔重复背单词两周，小测从 62 分到 81 分！但是每天都要坚持有点难' },
      { key: 'q1', by: 'yuki', h: 22, body: '@研究员 背历史年代总是记了又忘，有什么方法？', ask: true },
      { agent: 'q1', h: 22, tokens: 530, cites: ['spaced', 'recall'],
        body: '「记了又忘」说明复习间隔没安排好，可以把两种方法组合起来：\n1. 把年代做成卡片，按 1 天、3 天、7 天、14 天的间隔复习 [1]。\n2. 复习时先遮住答案自己说，说不出来再看，这一步就是主动回忆 [2]。\n3. 给每个年代配一个事件画面，比单记数字更牢。\n建议按资料架里的实验模板记录两周，回来告诉大家效果。' },
      { by: 'iris', h: 7, body: '有没有人试过早上学习和晚上学习的效果对比？' },
      { by: 'susu', h: 0.15, body: '我在做！目前一周，早上背单词正确率高一点，下周发数据' },
    ],
    featured: ['q1'],
  },
]
