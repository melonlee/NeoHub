# Always-on Groups · 小组自动化

[English](#english) · [中文](#中文)

## English

### Try a briefing

1. Back up SQLite or MySQL before upgrading the server and clients. Startup creates four tables. Use one running NeoHub server per database. No separate scheduler or vector service is required.
2. Configure a chat model, or try the isolated fixture with `npm run demo`. In **Admin → Interest groups → Automation settings**, enable automations and the discussion digest. Save. Only instance admins can change the policy.
3. As the owner of an active group, open **Automations → New automation**. Choose a daily digest and a UTC time. For 09:00 in China enter 01:00 UTC. Choose **Run now** to test. An on-demand job runs immediately on creation.
4. In **Inbox**, check the source messages and edit the draft. Saving creates a separate group shelf note under the owner's identity, visible under normal shelf permissions. Dismiss to discard. A saved note still needs separate confirmation to become group memory.
5. Close the client and leave the server running. The next occurrence runs on the server. One pending result blocks further runs of that schedule until reviewed or dismissed. Pause to stop running work and hold queued jobs. Resume, edit or remove schedules in **All**. Resolve pending work before editing.

### Choose a task

| Task | Data and permissions | Delivery |
| --- | --- | --- |
| Discussion digest | Up to 40 recent group-visible member messages, current memories, selected text notes and task summaries from up to five projects go to the configured chat model. | Decisions, open questions and progress for review. |
| Knowledge check | Same inputs. Change detection checks a bounded set of source IDs and revisions every 30 seconds. It can coalesce several edits. | Suggested corrections or no report. No automatic memory changes. |
| Source monitor | The server requests up to three owner-selected public HTTPS pages. No query strings, fragments or logins. Page titles, excerpts and the research goal go to the chat model. | A report with numbered sources. This tracks specified pages only. Dynamic pages and PDFs may fail. |
| Server Build | Pro owner, separate admin opt-in and configured server runtime. Each occurrence uses the exact owner prompt in a fresh workspace. No group content is attached automatically. | Private server conversation with progress, approvals and artifacts. Open it in the browser for command approvals. Share files manually. |
| Mac handoff | Pro owner and separate admin opt-in. The server queues the instruction. Open it in NeoHub on the Mac and confirm to start a local run in Ask mode. | The server records handoff. Follow execution on that Mac. Local files stay on the device. The local model requests still use the configured gateway. |

A private group's shared content can reach the model. Unshared private questions, deleted messages, assistant turns and personal files are excluded from briefings. A removed or changed source can invalidate an outstanding draft. Saved notes and artifacts are independent copies. Check them separately. Never put credentials in schedules, prompts or links. Treat pages and model output as untrusted. Review before publishing.

### Operations

- Schedules use UTC. Daily and weekly schedules run after their due time. Periodic checks run every 15 minutes to 12 hours. The server checks for due jobs every 15 seconds. Changes can take another tick. Scheduled summaries and monitors skip model inference on unchanged inputs. Manual runs and explicit retries force a fresh attempt.
- The instance starts disabled. The default cap is **30 starts per UTC day** and **one concurrent run**, adjustable up to four concurrent runs. Starts count even if quiet or failed. Unstarted jobs wait for capacity. Model calls also use the owner's token quota. Each group can have 12 schedules. Server Build and Mac handoff support daily, weekly and on-demand starts only.
- In-app alerts check the latest update every 30 seconds while signed in. Quiet hours default to 22:00–07:00 UTC across groups you own. Equal start and end times allow alerts all day. Mute suppresses alerts without pausing work. Mac notifications require system permission and a running client.
- Missed intervals coalesce. Queued jobs persist across restarts. Interrupted running jobs fail without automatic replay. Inspect prior outputs before **Retry**. Repeated scheduled runs can incur new costs. Pausing cannot undo external effects. Disabling a capability pauses its schedules until owners resume them.
- The console lists counts and audit metadata. It excludes prompts and results. Each schedule shows up to 15 recent runs. Terminal history and audit entries expire after around 30 days. Unreviewed drafts, queued instructions and configuration persist until resolved or removed. Removing a schedule deletes its runs and drafts, leaving saved notes, independent Build conversations and audit metadata.
- Verify with `npm test`, `npm run test:demo` and `npm run test:mysql` on a disposable MySQL server. The offline demo uses scripted replies and a sample file runtime. Its external fetching is disabled.

## 中文

### 先跑一份简报

1. 先备份 SQLite 数据目录或 MySQL 数据库，再一起升级服务端和客户端。启动时新增四张表。每个数据库只运行一个 NeoHub 服务实例，无需额外调度器或向量服务。
2. 配好聊天模型，或运行 `npm run demo` 体验隔离样例。实例管理员进入「管理后台 → 兴趣小组 → 自动化设置」，启用自动化和讨论简报，保存设置。运营角色不能修改。
3. 组主在开放的小组内点击「自动化 → 新建自动化」，选择讨论简报和每天运行的时间。全部时间按 UTC 设置，北京时间每天 09:00 对应 01:00 UTC。创建后点「立即运行」测试。手动任务创建时即运行一次。
4. 打开「待处理」，核对原发言，修改后确认入库或忽略。入库会以组主身份新建独立笔记，沿用小组资料架的可见范围。要写入小组记忆，还需另行确认。
5. 保持服务在线，客户端可以关闭。每个计划最多保留一项未完成工作，待审核期间不重复生成。暂停会中止正在执行的任务，排队任务保留。可以恢复、编辑或删除计划，编辑前先处理待办。

### 任务和权限

| 任务 | 使用的数据和权限 | 结果 |
| --- | --- | --- |
| 讨论简报 | 聊天模型会接收最近最多 40 条组内公开成员发言、有效记忆、部分文字笔记及最多 5 个项目的任务摘要。 | 整理决定、待确认事项和进度，交给组主审核。 |
| 知识维护 | 使用同样的资料。变化触发按约 30 秒间隔检查上述范围的来源和版本，多次变更可能合并处理。 | 提示矛盾、重复或过时信息。允许无结果，不自动修改记忆。 |
| 网页跟踪 | 服务端定期读取组主指定的最多 3 个公开 HTTPS 网页，不接受查询参数、片段和登录凭据。将标题、摘录及研究目标发给聊天模型。 | 带来源编号的报告。仅跟踪指定页面，动态页面和 PDF 可能无法读取。 |
| 服务器 Build | 需要 Pro 组主、后台单独授权及服务端运行时。每次在新工作区使用组主明确填写的指令。不会自动附加讨论或网页内容。 | 在组主的服务器私有对话里查看进度、授权请求和文件。命令需要在 Web 端确认。成果由组主自行分享。 |
| Mac 待办 | 需要 Pro 组主和后台单独授权。服务器保存指令，组主打开 Mac 客户端确认后，以询问权限模式在本机启动。 | 服务器记录转交状态，实际进度在这台 Mac 查看。文件留在设备上，模型请求仍经配置的网关。 |

私密小组的共享内容也可能发给模型。未分享的私问、已删除消息、助教发言和个人文件不进入简报。删除或修改来源可能使待审核草稿失效。已入库笔记和已交付文件独立保存，需要单独检查。计划、指令和网址里不要填写密钥，发布前核查网页和模型生成的内容。

### 运行和恢复

- 每天和每周按 UTC 时间运行，周期巡检的间隔可选 15 分钟到 12 小时。服务每 15 秒检查到期任务，变化触发可能多等一轮。输入未变化时，定时简报、维护及网页跟踪跳过模型推理。立即运行和明确重试会重新处理。
- 全站默认关闭。初始上限为每天 30 次启动、同时运行 1 项，最多并发 4 项。UTC 零点重置。无变化和失败的运行也计数。额度不足时排队，模型调用另计组主额度。每组最多 12 个计划。服务器 Build 和 Mac 待办只支持每天、每周及手动运行。
- 登录后客户端每 30 秒检查最新进展。免打扰默认 UTC 22:00–07:00，作用于本人管理的所有小组。起止相同表示全天可提醒。静音不暂停任务。Mac 系统通知需要客户端运行且系统已授权。
- 停服期间错过的多轮计划合并处理。排队任务重启后保留。中断的执行标记为失败，避免自动重复执行工具。重试前先检查已有成果和用量。暂停无法撤销已发生的外部操作。后台关闭某项能力后，对应计划需由组主手动恢复。
- 后台展示运行计数和审计信息，不展示任务指令与正文。每个计划显示最近 15 次运行。已结束的运行记录和审计信息约保留 30 天。待审草稿、排队指令和计划配置保留至处理或删除。删除计划会删除其运行记录和草稿，保留已保存的资料、独立 Build 对话以及审计信息。
- 可运行 `npm test`、`npm run test:demo`，另用独立临时数据库运行 `npm run test:mysql`。离线演示使用预设回答和示例文件运行时，禁用外部网页抓取。
