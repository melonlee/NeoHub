<div align="center">

[![NeoHub · AI 原生兴趣小组](docs/media/zh/cover.webp)](docs/media/zh/tour.mp4)

# NeoHub

**和同好、AI 助手一起办一场线上画展。**

[English](README.md) · **简体中文** · [36 秒无声演示](docs/media/zh/tour.mp4) · [技术架构](#技术架构) · [快速开始](#快速开始) · [接入服务](#接入服务)

`Web`　`macOS · Apple Silicon`　`管理后台`　`自托管`　`0.1.4`

</div>

NeoHub 把小组讨论、个人创作和资料库放在同一个工作台。组员可以一起问 AI、查阅共享资料。回到个人空间，你可以画图、生成文件，再把作品带进下一次对话。

## 技术架构

![小组先澄清指代，选择回复链和已确认的记忆，记录回答依据。审核摘录后，可交给 Claude Code Best 执行文件任务。](docs/media/zh/architecture.webp)

**任务在哪里运行？** Web 在服务器上运行 Agent 并保存工作区文件。macOS 通过 Electron 启动本地 Node.js 进程，任务和文件留在 Mac。两端共用自托管服务的账号、小组资料架、模型网关和配额。服务端数据可存入 [MySQL](docs/mysql.md#中文部署说明)。

**助教记得什么？** 组员指定回复对象时，助教沿这条回复链读取最多 6 条公开消息。未指定时，它参考最近 8 条公开消息。管理员可以把资料架里的短笔记确认为「小组记忆」，最多 4 条，每条 600 字。修改笔记后需要重新确认。移除记忆会停止每轮附带，原笔记仍可按问题检索。

**意见不一致时怎么办？** 成员建议、助教回答和已确认的约定分开传给模型。遇到「把这个改一下」这类简短指代，先保留草稿，请提问者选择消息或补充说明。复杂的版本冲突由助教根据提示追问，仍需人工核对。

**CC 内核如何执行任务？** Chat 和 Build 把文件任务交给同一个[运行时适配器](docs/runtime-adapter.md)。安装时用 Bun 构建 **Claude Code Best（CCB）**。运行时，适配器启动 Node.js 子进程，用 `stream-json` 传递指令、恢复会话、处理工具授权。Agent 使用临时令牌访问模型网关。工作台通过 SSE 接收执行进度，生成的文件可从资料库再次使用。

### Build 实时语音

![Build、Node.js 语音中继、Seeduplex 与 CC 内核之间的音频、工具调用和任务事件时序](docs/media/zh/voice-flow.webp)

麦克风按 20 毫秒分帧，发送 16 kHz 单声道 PCM 音频。Node.js 通过 `/api/lab/voice` 建立双向 WebSocket，转发语音和转写，客户端以 24 kHz 播放回复。语音服务密钥保存在服务端。

当你说「把这张画做成一个展页」，Seeduplex 可以调用 `start_task`。Web 直接启动服务器任务，macOS 通过桌面桥接启动本机任务。通话可以继续，工作台会显示新文件，任务完成后语音助手会播报结果。

## 小组里一起讨论，个人空间里动手做

星光画廊的组员想让观众点亮一颗星，打开一幅画。Mia 在群里问「@Nova 按照参展指南，点击星星后该展示什么？」小组助教从资料架找到了答案，还附上了原文引用。

![兴趣小组中，Nova 引用资料架里的参展指南回答组员](docs/media/zh/groups.webp)

点击回答下的依据，核对助教引用的[具体段落](docs/media/zh/citation.webp)。原文修订后会有提醒。选择「带到工作台」，删改摘录，再决定是否发送到 Chat 或交给 Build 的文件任务。

![从小组回答带走摘录和出处](docs/media/zh/handoff.webp)

### 两个版本，助教该改哪一个？

蓝色版点击星星才展示画作，橙色版直接展示全部作品。Mia 说「@Nova 把这个改一下」，先选中蓝色版。打开「回答上下文」，她能核对本轮问题、指定的回复链、提供给助教的资料和实际引用的版本。

| 发送前选定对象 | 回答后核对依据 |
| --- | --- |
| ![从近期公开消息中选中蓝色方案](docs/media/zh/clarify.webp) | ![检查回复链、已确认的小组记忆和资料版本](docs/media/zh/context.webp) |

点「预览工作台简报」，检查并删改问题、已选回复链、回答、有效记忆和引用，再决定要带走什么。近期闲聊不会自动进入简报。新回答的上下文记录只保存消息与资料索引，查看时重新检查权限和版本。私下问答不会自动成为小组记忆。

<details>
<summary>有些问题想先私下问，比如「我能用笔名参展吗？」</summary>

选择「私下问」，这条问答先只对自己可见。

![向 Nova 私下询问能否使用笔名](docs/media/zh/private.webp)

如果其他人也用得上，可以主动分享。小组管理员可以把这条问答收进资料架。

![分享后，组员能在小组里看到问答](docs/media/zh/shared.webp)

</details>

### 绘画 · 画出驶向星空的列车

在输入框打开绘画工具，选好画幅，描述夜空、山脉和列车。拿到第一版后，可以下载图片，或用它做参考继续改图。

![绘画工具、画幅选项和夜空列车插画](docs/media/zh/draw.webp)

### Chat · 把画做成可交互的展页

请 Chat 写一个 HTML 文件。观众点击星星，就能看到画作、署名和一句故事。在右侧打开预览，检查效果，也可以查看源码或下载文件。

![Chat 左侧显示文件任务，右侧打开星光画廊预览](docs/media/zh/preview.webp)

[查看打开预览前的文件卡片](docs/media/zh/chat.webp)

### 资料库 · 用上期展页写下一期征稿启事

在新对话中打开资料库，选中 `starlight-gallery.html`，请助手参考上期展页写一份 Markdown 征稿启事。

![从资料库选择上期展页](docs/media/zh/pick.webp)

[征稿启事生成后](docs/media/zh/followup.webp)，文稿、展页和插画都能按日期找回。**个人资料库与小组资料架分开管理**，加入小组不会自动公开个人文件。

![资料库日历和当天保存的三件作品](docs/media/zh/library.webp)

### 把征稿启事交回小组

在资料库里选一份 Markdown 或一张图片，确认要提交的副本。小组管理员审核通过后，其他人才能在资料架看到它。原文件留在个人资料库，退稿不会影响它。

![向星光画廊投稿一份 Markdown 副本](docs/media/zh/submit.webp)

回到小组，点击「小组简报」可以回顾已决定的事、待回答的问题和新资料。生成前能看到消息数量和用量提示。私问和已删除的消息不参与。点简报条目或精选问答可跳回原讨论。管理员可以修订笔记、查看历史版本，组主还可以导出模板。

### Build · 语音讨论下一步怎么改

切到 Build，接通后可以口述修改意见、发起文件任务。下图是通话前的待机界面。

![Build 语音待机界面](docs/media/zh/build.webp)

### 管理后台 · 审核小组

管理员可以审核小组申请、查看组主和助教配置，也能发放邀请码、分配角色和查看用量。

![后台的兴趣小组列表，星光画廊已上线](docs/media/zh/admin.webp)

> 截图和视频来自实际运行的 NeoHub。演示使用虚构账号、预设模型回复和准备好的插画，未接通真实语音。星光画廊不随安装生成。项目许可证与运行时分发范围见[授权与分发](#授权与分发)。

## 快速开始

本次验证环境为 Apple Silicon Mac、Node.js 24、npm 11。准备 Git 和 Xcode Command Line Tools。完整 Agent 另需 Bun 1.3+ 和系统沙箱。首次从干净源码安装时运行以下命令，已有本机配置时请保留。

```sh
npm ci
cp -n .env.example .env.local
```

### 先试试星光画廊

执行 `npm run demo`，用终端显示的临时地址和账号登录。进入「兴趣小组 → 星光画廊」，发送「@Nova 按参展指南，点击星星后该展示什么？」。核对引用后选「带到工作台」，在 Chat 里补充「请做一个展览网页」。再从资料库选中展页，输入「写一份征稿启事」，把生成的 Markdown 投稿到小组，最后在小组里点「投稿」审核。

演示无需密钥或 CCB。回复、插画和文件均为预设，Build 可查看待机界面。演示使用独立的临时数据库，按 Ctrl+C 退出并清理。

### 自己部署

默认使用本地存储。使用 **MySQL 8.4** 时，请在创建管理员前按[部署说明](docs/mysql.md#中文部署说明)配置独立空库。有旧数据时，先停服备份，再运行 `npm run db:import:mysql`。

1. 保持 `FANTASY_HOST=127.0.0.1`。在开放注册前执行 `npm run admin:init -- you@example.com`，把邮箱换成自己的，按提示输入密码。重复执行不会重置密码或提升已有普通账号。
2. 执行 `npm run dev` 并[登录](http://127.0.0.1:5173/login)。在侧栏进入后台，按需发放 Free 或 Pro 邀请码。首位管理员为 Pro，Build 语音、高清绘画和创建小组需要 Pro。
3. 新安装默认无演示内容。可在首次启动前设置 `FANTASY_LAB_GROUP_SEEDS=1` 加载示例小组。旧的管理员邮箱配置只保留地址，已有角色沿用数据库记录。当前注册流程不验证邮箱所有权，对外开放前请限制注册。

只做 Web 开发且 Electron 下载失败时，可以用 `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci`。运行桌面端前需补装对应的 Electron 二进制。

## 接入服务

只在服务端的 `.env.local` 填写密钥，更改后重启服务。不要将密钥写入 `VITE_*`、前端或桌面安装包。

在服务端把 `LLM_BASE_URL` 设为兼容服务的地址，`LLM_MODEL` 设为模型 ID，密钥填入 `LLMKEY`。若使用小写 `llmkey`，请直接替换示例里的大写变量名。

| 能力 | 配置项 | 服务要求 |
| --- | --- | --- |
| Chat、Build 任务、小组助教 | `LLM_BASE_URL`、`LLMKEY`、`LLM_MODEL`、`FANTASY_MODELS` | 模型列表和兼容 OpenAI 的工具调用。示例中 `*` 允许上游模型，开放给用户前改成允许的模型 ID 列表 |
| 画图、改图 | `IMAGE_API_URL`、`IMAGE_API_KEY`、`IMAGE_MODEL`、`IMAGE_EDIT_MODEL` | 支持 Images 生成、编辑和 Base64 图片返回。编辑模型留空时使用生成模型 |
| Build 语音 | `SEEDUPLEX_API_KEY` | Seeduplex 实时语音服务，浏览器或客户端需麦克风权限 |

### 安装 Claude Code Best（CCB）

源码包只包含适配器、安装脚本和兼容补丁。体验预设演示用 `npm run demo`。小组助教可直接使用上面的语言模型服务，绘画使用图像服务。Chat 和 Build 的真实文件任务需要另装 CCB。

先阅读[上游教育研究用途说明](https://github.com/claude-code-best/claude-code/blob/77a7934e15d69da13879112ed7db695c9ee7a52a/README_EN.md#license)。适用时，在执行任务的机器上准备 Git、Bun 1.3+ 和系统沙箱。完成 `npm ci` 后，在项目根目录执行以下命令。

```sh
npm run agent:prepare
```

脚本从上游获取固定提交 `77a7934`，在 `.runtimes/` 中构建，随后以模拟模型驱动真实 CCB 读取文件、写入并归档 `result.json`。看到 `"status": "completed"` 即通过本地自检，无需模型密钥。配置模型后重启服务。移动项目后重新执行。仅复测时用 `npm run agent:smoke`。其他运行时可参考[适配器接口](docs/runtime-adapter.md)。

## Web 与桌面端共用服务

在项目目录先执行 `npm run build`，然后用 `npm start` 启动 [Web 与 API](http://127.0.0.1:3001)。另开终端执行 `npm run desktop`。桌面端从 `dist` 加载界面，修改前端后请重建。使用独立 HTTPS 服务时，在启动 Electron 的终端设置 `FANTASY_CLOUD_URL`，值只包含协议、主机和端口。

- 账号、用量、小组和后台由服务端管理。Web 的会话和作品保存在本项目的 `.neohub/`。
- 桌面会话和资料库保存在本机，工作目录默认是 `~/NeoHub`，应用数据在 `~/Library/Application Support/NeoHub`。桌面端可以引用本机文件。默认的询问模式会请求操作确认，完全访问模式可操作本机文件和网络。
- 使用全新数据库。此版本已裁剪迁移脚本，不要把 `FANTASY_DATA_DIR` 指向原版数据。
- 桌面活跃统计默认关闭，设置 `FANTASY_USAGE_REPORTS=1` 后发送到指定的自托管服务。Web 登录、注册与工作台活跃统计保存在本服务。

![macOS 客户端工作台](docs/media/mac.webp)

## 验证

创建小组时可导入[画廊](examples/templates/gallery.neohub.json)、[读书会](examples/templates/book-club.neohub.json)或[开发小组](examples/templates/builders.neohub.json)模板。检查助教说明、栏目和笔记，填写新链接后提交审核。

参考[运行时接口](docs/runtime-adapter.md)，执行 `npm run test:runtime` 可独立验证预设适配器。浏览器回归需要 Chrome，执行 `npm install --no-save --package-lock=false playwright-core` 后运行 `npm run test:demo`。

```sh
npm run build
npm test
# 安装了本地 Agent 后，执行包含真实运行时的测试，模型响应由本地测试服务提供
FANTASY_TEST_CCB_REAL=1 npm test
npm run agent:smoke
```

## 授权与分发

这份快照用于本地评估，尚未选择项目许可证。当前 Agent 依赖的 CCB 在固定版本的 [README_EN.md](https://github.com/claude-code-best/claude-code/blob/77a7934e15d69da13879112ed7db695c9ee7a52a/README_EN.md#license) 中限定教育与研究用途。请在使用和分发前核查授权。源码归档排除了 CCB 运行时，保留了接入代码、构建脚本和补丁。桌面打包会嵌入运行时。

源码分发时从已核查的 Git 提交生成归档。不要直接压缩装有依赖、密钥或用户记录的工作目录。详见[开源范围与发布前检查](docs/open-source-scope.md)。
