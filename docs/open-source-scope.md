# NeoHub 0.1.4 · 功能与发布检查

## 从创作到复用

| 功能 | 用户路径 | 主要实现 | 验收要点 |
| --- | --- | --- | --- |
| Chat | 新对话、历史对话 | `src/App.jsx`、`ChatView`、`MessageComposer`、`server/agent/` | 能选择模型、发附件、接收增量回复、取消任务，重开后能查看产物 |
| Build | 侧栏 Chat / Build 切换，窄屏顶部入口 | `VoiceLab`、`server/voice-lab.js`、`server/desktop-voice.js` | 有权限的用户可以说出需求、启动任务、查看结果，退出后回到对话 |
| 绘画 | 输入框中的画图按钮 | `ComposerDraw`、`ImageRun`、`server/image-gen.js`、`server/image-tasks.js` | 选比例、画质、张数和风格，支持生成、参考图编辑、预览、下载和自动归档 |
| 资料库 | `/library` 与对话中的资料选择器 | `LibraryView`、`LibraryPicker`、`server/library.js` | 聊天、Build 和图片产物可查找、预览并带回新对话。桌面端另可关联本机文件及目录 |
| 兴趣小组 | `/groups`、小组分享链接 | `LabGroups`、`LabGroupRoom`、`server/lab-groups.js` | 保留公开预览、私密邀请、申请审核、成员权限、消息、资料架、助教及引用。个人资料库与小组资料架分别管理 |

## 三端怎么分工

- **Web**　根路径进入工作台，未登录时进入登录页。公开小组保留访客预览。React 工作台通过同源 API 访问 Node、SQLite 和任务沙箱。
- **macOS 客户端**　Electron 启动本机 Node 服务并加载同一套工作台。账号、小组、配额、模型请求和管理操作连接自托管服务。对话、文件和任务留在本机执行或存储。模型和语音请求仍需将相应输入发给所配置的服务。桌面应用标识、会话、Cookie 和默认工作目录已与原版分开。
- **管理后台**　沿用 `/admin/<栏目>` 和共用角色校验。管理员可访问数据看板、注册用户、角色权限、入驻申请、邀请码、兴趣小组。运营角色可访问看板、入驻申请、邀请码和小组。普通用户没有后台权限。原有 Free / Pro 作为后台分配的额度和权限档位保留。

## 发布前检查

- 首次注册使用本机地址并限制管理员名单。注册流程仍需加入邮箱验证，确认身份与权限之后再对外提供服务。
- 在独立环境中配置服务和额度，验证真实模型调用、语音和出图。测试不同成员的个人文件隔离，以及公开和私密小组的访问规则。
- 固定版本的 CCB 在 [README_EN.md](https://github.com/claude-code-best/claude-code/blob/77a7934e15d69da13879112ed7db695c9ee7a52a/README_EN.md#license) 声明教育与研究用途。确认接入、补丁和分发权限前不要分发嵌入运行时的桌面安装包。
- 确定项目许可证并核实字体、模板和第三方依赖的授权。随附技能各自的许可见 `resources/builtin-skills/`。
- 保持密钥只存在于服务端环境。检查待提交文件和历史，排除账号数据、日志、本地运行时、证书与配置。源码应从已核查的 Git 提交生成。
