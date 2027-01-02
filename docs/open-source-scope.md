# NeoHub 0.5.0 · 功能与发布检查

## 从创作到复用

| 功能 | 用户路径 | 主要实现 | 验收要点 |
| --- | --- | --- | --- |
| Chat | 新对话、历史对话 | `src/App.jsx`、`ChatView`、`MessageComposer`、`server/agent/` | 能选择模型、发附件、接收增量回复、取消任务，重开后能查看产物 |
| Build | 侧栏 Chat / Build 切换，窄屏顶部入口 | `VoiceLab`、`server/voice-lab.js`、`server/desktop-voice.js` | 有权限的用户可以说出需求、启动任务、查看结果，退出后回到对话 |
| 绘画 | 输入框中的画图按钮 | `ComposerDraw`、`ImageRun`、`server/image-gen.js`、`server/image-tasks.js` | 选比例、画质、张数和风格，支持生成、参考图编辑、预览、下载和自动归档 |
| 资料库 | `/library` 与对话中的资料选择器 | `LibraryView`、`LibraryPicker`、`server/library.js` | 聊天、Build 和图片产物可查找、预览并带回新对话。桌面端另可关联本机文件及目录 |
| 兴趣小组 | `/groups`、小组分享链接 | `LabGroups`、`LabGroupRoom`、`server/lab-groups.js` | 保留公开预览、私密邀请、申请审核、成员权限、消息、资料架、助教及引用。个人资料库与小组资料架分别管理 |
| 小组智能 | 小组记忆、知识图谱、回答上下文 | `server/group-intelligence.js`、`GroupIntelligence` | [配置与验收](group-intelligence.md#中文) |
| 小组自动化 | 自动化、自动化设置 | `server/group-automations.js`、`GroupAutomations` | [调度、审核与运行边界](automations.md#中文) |

## 复现小组协作

- `npm run demo` 在本机临时目录创建星光画廊。使用终端显示的账号登录，向 Nova 提问，核对原文，把回答带到个人工作台，预览展页后复用它写一份征稿启事。演示账号也可以审核投稿。语音待机界面不连接上游。
- 资料库中的 Markdown 和图片可逐件投稿。服务端保留待审核副本，退回时删除。审批通过的作品按小组可见性展示。投稿人需自行检查文字、图片及其元数据。
- 组主和管理员可编辑笔记并查看最近 20 个旧版本。简报每批最多 100 条小组消息，生成时会把每条的前 250 字交给已配置的模型。用户确认已读后才推进位置。
- 组主导出的模板仅包含小组基本信息、助教说明、栏目和主动选中的自建笔记。导入前检查内容和授权。模板中的文字也可能包含隐私或外部链接。
- `npm run test:runtime` 使用预设任务检查运行时。详见[适配器接口](runtime-adapter.md)。

## 三端怎么分工

- **Web**　根路径进入工作台，未登录时进入登录页。公开小组保留访客预览。React 工作台通过同源 API 访问 Node.js 服务。Chat 和 Build 通过 CC 内核执行文件任务，实时语音通过 WebSocket 接入。服务端支持[可选的 MySQL 存储](mysql.md#中文部署说明)。
- **macOS 客户端**　Electron 启动本机 Node 服务并加载同一套工作台。账号、小组、配额、模型请求和管理操作连接自托管服务。对话、文件和任务留在本机执行或存储。模型和语音请求仍需将相应输入发给所配置的服务。桌面应用标识、会话、Cookie 和默认工作目录已与原版分开。
- **管理后台**　沿用 `/admin/<栏目>` 和共用角色校验。管理员可访问数据看板、注册用户、角色权限、入驻申请、邀请码、兴趣小组。运营角色可访问看板、入驻申请、邀请码和小组。普通用户没有后台权限。成员 / 创作者 作为后台分配的额度和权限档位保留。

## 发布前检查

- 先在本机执行 `npm run admin:init -- you@example.com` 创建首位管理员。原来的管理员邮箱配置只能保留地址，已注册账号保留数据库中的角色。注册流程仍需加入邮箱验证，确认身份与权限之后再对外提供服务。
- 在独立环境中配置服务和额度，验证真实模型调用、语音和出图。测试不同成员的个人文件隔离，以及公开和私密小组的访问规则。
- 固定版本的 CCB 在 [README_EN.md](https://github.com/claude-code-best/claude-code/blob/77a7934e15d69da13879112ed7db695c9ee7a52a/README_EN.md#license) 声明教育与研究用途。确认接入、补丁和分发权限前不要分发嵌入运行时的桌面安装包。
- 原创代码使用 Apache-2.0，素材和第三方授权见 [授权范围](../THIRD_PARTY.md)。随附技能各自的许可见 `resources/builtin-skills/`。
- 保持密钥只存在于服务端环境。检查待提交文件和历史，排除账号数据、日志、本地运行时、证书与配置。源码应从已核查的 Git 提交生成。
