<div align="center">

[![NeoHub · AI 原生兴趣小组](docs/media/zh/cover.webp)](docs/media/zh/tour.mp4)

# NeoHub

**和同好、AI 助手一起办一场线上画展。**

[English](README.md) · **简体中文** · [36 秒无声演示](docs/media/zh/tour.mp4) · [快速开始](#快速开始) · [接入服务](#接入服务)

`Web`　`macOS · Apple Silicon`　`管理后台`　`自托管`　`0.1.4`

</div>

NeoHub 把小组讨论、个人创作和资料库放在同一个工作台。组员可以一起问 AI、查阅共享资料。回到个人空间，你可以画图、生成文件，再把作品带进下一次对话。

## 小组里一起讨论，个人空间里动手做

星光画廊的组员想让观众点亮一颗星，打开一幅画。Mia 在群里问「@Nova 按照参展指南，点击星星后该展示什么？」小组助教从资料架找到了答案，还附上了原文引用。

![兴趣小组中，Nova 引用资料架里的参展指南回答组员](docs/media/zh/groups.webp)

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

1. 在 `.env.local` 的 `FANTASY_ADMIN_EMAILS` 填自己的邮箱。单机评估保持 `FANTASY_HOST=127.0.0.1`。
2. 执行 `npm run dev`，打开 [注册页](http://127.0.0.1:5173/signup)。名单内邮箱首次注册时留空邀请码即可成为管理员。当前注册流程不会验证邮箱所有权，先在本机完成管理员注册，再决定如何开放服务。
3. 登录后从侧栏进入后台。邀请码可选择 Free 或 Pro。沿用原版配额策略，管理员免码注册默认为 Pro。Build 语音、高清绘画和申请创建小组需要 Pro，可在注册用户面板调整。没有购买入口。
4. 不配置模型也能检查账号、菜单、资料库和小组。空白安装不生成演示数据。要体验示例小组，可在首次启动前设置 `FANTASY_LAB_GROUP_SEEDS=1`。

只做 Web 开发且 Electron 下载失败时，可以用 `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci`。运行桌面端前需补装对应的 Electron 二进制。

## 接入服务

只在服务端的 `.env.local` 填写密钥，更改后重启服务。不要将密钥写入 `VITE_*`、前端或桌面安装包。

在服务端把 `LLM_BASE_URL` 设为兼容服务的地址，`LLM_MODEL` 设为模型 ID，密钥填入 `LLMKEY`。若使用小写 `llmkey`，请直接替换示例里的大写变量名。

| 能力 | 配置项 | 服务要求 |
| --- | --- | --- |
| Chat、Build 任务、小组助教 | `LLM_BASE_URL`、`LLMKEY`、`LLM_MODEL`、`FANTASY_MODELS` | 模型列表和兼容 OpenAI 的工具调用。示例中 `*` 允许上游模型，开放给用户前改成允许的模型 ID 列表 |
| 画图、改图 | `IMAGE_API_URL`、`IMAGE_API_KEY`、`IMAGE_MODEL`、`IMAGE_EDIT_MODEL` | 支持 Images 生成、编辑和 Base64 图片返回。编辑模型留空时使用生成模型 |
| Build 语音 | `SEEDUPLEX_API_KEY` | Seeduplex 实时语音服务，浏览器或客户端需麦克风权限 |

Chat 和 Build 文件任务需另行准备运行时。核实适用范围后，在本地执行 `npm run agent:setup`。该脚本安装固定版本的 Node 和 CCB 并生成本机路径清单，移动项目后需要重新执行。随后用 `npm run agent:smoke` 验证模拟模型、沙箱、读写文件和归档。

## Web 与桌面端共用服务

在项目目录先执行 `npm run build`，然后用 `npm start` 启动 [Web 与 API](http://127.0.0.1:3001)。另开终端执行 `npm run desktop`。桌面端从 `dist` 加载界面，修改前端后请重建。使用独立 HTTPS 服务时，在启动 Electron 的终端设置 `FANTASY_CLOUD_URL`，值只包含协议、主机和端口。

- 账号、用量、小组和后台由服务端管理。Web 的会话和作品保存在本项目的 `.neohub/`。
- 桌面会话和资料库保存在本机，工作目录默认是 `~/NeoHub`，应用数据在 `~/Library/Application Support/NeoHub`。桌面端可以引用本机文件。默认的询问模式会请求操作确认，完全访问模式可操作本机文件和网络。
- 使用全新数据库。此版本已裁剪迁移脚本，不要把 `FANTASY_DATA_DIR` 指向原版数据。
- 桌面活跃统计默认关闭，设置 `FANTASY_USAGE_REPORTS=1` 后发送到指定的自托管服务。Web 登录、注册与工作台活跃统计保存在本服务。

![macOS 客户端工作台](docs/media/mac.webp)

## 验证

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
