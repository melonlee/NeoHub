<div align="center">

[![NeoHub · AI 时代的创作与兴趣社区](docs/media/zh/cover.webp)](docs/media/zh/tour.mp4)

# NeoHub

**用 AI 创作，和同好交流，让作品成为下一次创作的素材。**

[English](README.md) · **简体中文** · [36 秒体验](docs/media/zh/tour.mp4) · [快速开始](#快速开始) · [接入服务](#接入服务)

`Web`　`macOS · Apple Silicon`　`管理后台`　`自托管`　`0.1.4`

</div>

周六清晨，河边掠过一道蓝光。你写了两行笔记，拍到一张模糊的照片。到了下周，观鸟小组要做一套新手图鉴，你还找得到那次记录吗？

NeoHub 让你在同一个工作台里完成三件事。

| AI 创作 | 兴趣小组 | 个人资产 |
| --- | --- | --- |
| 用 Chat 整理笔记，画图、改图，或用 Build 口述任务。 | 找到同好，交换观察，给小组留下一份能查阅的资料。 | 把生成的文件和插画收进个人资料库，下次选中就能接着用。 |

> 当前为自托管预览版。仓库整体许可证和 Agent 运行时分发范围待确认。请先阅读[授权与分发](#授权与分发)。

## 从一条观察记录到一套图鉴

### AI 创作 · 先记下来，再画出来

“周六七点十分，河湾木桥。蓝背、橘胸，从枯枝上扎进水里。”请 Chat 把这段话整理成观察笔记，保留时间、地点、动作，再单独列出下次想探究的问题。让它保存为 Markdown 文件。

![从零散描述生成一份翠鸟观察笔记](docs/media/zh/chat.webp)

打开输入框里的绘画工具，选择横版画幅，试着描述翠鸟的颜色和姿态。可以下载成图，也可以带上参考图继续修改。

![为观察笔记绘制一幅木刻风格的翠鸟插画](docs/media/zh/draw.webp)

有些想法说起来更快。在 Build 里说出卡片正反面各放什么、想请读者观察什么，再发起文件任务。

![Build 语音入口和一条示例指令](docs/media/zh/build.webp)

### 兴趣小组 · 一个人看到的，大家一起研究

组员拍到了入水的瞬间，你记下了它停过的树枝。把要分享的笔记放进小组资料架，让新成员也能翻阅。遇到问题，向小组助教提问，沿着引用回到原文。

![城市观鸟小组的资料架与讨论](docs/media/zh/groups.webp)

### 资产沉淀 · 让上次的作品派上新用场

隔了一周，新开对话，从资料库勾选笔记和插画，发一句“用这两份素材做一张新成员观鸟卡”。下次办活动时，还可以用同一份记录做路线手册。**个人资料库与小组资料架分开管理**，入组不会自动公开个人文件。

![把笔记和插画带入新对话](docs/media/zh/library.webp)

### 自托管 · 管好自己的社区

从后台审核小组申请、发放邀请码、分配成员角色和查看用量。可以先为几位同好开放，再邀请更多人。

![后台查看已上线的城市观鸟小组](docs/media/zh/admin.webp)

演示使用实际工作台、虚构账号、预设模型回复和预制插画。Build 展示待机界面和示例请求，未接通真实语音。示例观鸟小组不随安装生成。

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

| 能力 | 配置项 | 服务要求 |
| --- | --- | --- |
| Chat、Build 任务、小组助教 | `MODEL_CROSS_URL`、`MODEL_CROSS_KEY`、`MODEL_CROSS_MODEL`、`FANTASY_MODELS` | 模型列表和兼容 OpenAI 的工具调用。示例中 `*` 允许上游模型，开放给用户前改成允许的模型 ID 列表 |
| 画图、改图 | `IMAGE_API_URL`、`IMAGE_API_KEY`、`IMAGE_MODEL`、`IMAGE_EDIT_MODEL` | 支持 Images 生成、编辑和 Base64 图片返回。编辑模型留空时使用生成模型 |
| Build 语音 | `SEEDUPLEX_API_KEY` | Seeduplex 实时语音服务，浏览器或客户端需麦克风权限 |

Chat 和 Build 文件任务需另行准备运行时。核实适用范围后，在本地执行 `npm run agent:setup`。该脚本安装固定版本的 Node 和 CCB 并生成本机路径清单，移动项目后需要重新执行。随后用 `npm run agent:smoke` 验证模拟模型、沙箱、读写文件和归档。

## Web 与桌面端共用服务

在项目目录先执行 `npm run build`，然后用 `npm start` 启动 [Web 与 API](http://127.0.0.1:3001)。另开终端执行 `npm run desktop`。桌面端从 `dist` 加载界面，修改前端后请重建。使用独立 HTTPS 服务时，在启动 Electron 的终端设置 `FANTASY_CLOUD_URL`，值只包含协议、主机和端口。

- 账号、用量、小组和后台由服务端管理。Web 的会话和作品保存在本项目的 `.neohub/`。
- 桌面会话和资料库保存在本机，工作目录默认是 `~/NeoHub`，应用数据在 `~/Library/Application Support/NeoHub`。桌面端可以引用本机文件。默认的询问模式会请求操作确认，完全访问模式可操作本机文件和网络。
- 使用全新数据库。此版本已裁剪迁移脚本，不要把 `FANTASY_DATA_DIR` 指向原版数据。
- 桌面活跃统计默认关闭，设置 `FANTASY_USAGE_REPORTS=1` 后发送到指定的自托管服务。Web 登录、注册与工作台活跃统计保存在本服务。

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
