# Roadmap · 版本计划

## Next TODO · 下一阶段待办

### v0.7 — Autonomous Collaboration · 自主协作

Build on [v0.6 Always-on Groups](docs/automations.md). Start with one group goal and follow it from planning through review and delivery. All items below are proposed.

沿用 v0.6 的调度、权限、预算和审计机制。下一阶段先让多个 Agent 围绕同一个小组目标完成分工、交接和验收。以下均为待办。

#### P0 · Group collaboration · 小组协作

- [ ] **长期目标自动拆解 / Goal planning**
  组主设定目标和截止时间，Agent 提出子任务、依赖关系和验收标准。组主可修改计划，确认后才开始执行。
  Turn a goal and deadline into tasks with dependencies and acceptance criteria. Let the owner edit and approve the plan before execution.
- [ ] **多 Agent 分工与任务交接 / Agent delegation and handoff**
  每个子任务有明确的负责人。交接时附上来源、产物版本和未决问题。接手方能从上次进度继续，重启后不重复交付。
  Assign each task to one person or agent. Pass along sources, artifact versions and open questions. Resume after a restart without duplicating deliveries.
- [ ] **Agent 交叉审核 / Independent agent review**
  由另一个 Agent 按验收标准逐项核对成果，附上证据或退回理由。修订后重新审核，发布和写入小组记忆仍需人工确认。
  Have a second agent verify each criterion, cite evidence and request revisions when needed. Require human approval for publication and shared memory updates.

#### P1 · Personal agents and devices · 个人与跨端协作

- [ ] **个人 Agent 与个人记忆 / Personal agents and memory**
  成员可查看、修改和删除个人记忆。默认按用户隔离，仅经本人确认的内容可分享至指定小组，其他成员和小组无法读取原始记录。
  Let members inspect, edit and delete their own memories. Keep originals private and share only explicitly approved excerpts with a selected group.
- [ ] **跨设备任务接续 / Cross-device task continuity**
  Web 和 macOS 可接续同一任务，展示当前执行设备和最近进度。设备离线时保留待办，重连后避免重复执行。本机文件访问仍需本人授权。
  Resume a task across Web and macOS with a visible execution device and checkpoint. Queue offline work, prevent duplicate execution on reconnect and preserve local file permissions.

**验收场景 / Acceptance scenario**

组主要求周五前上线画展。Scout 整理参展要求，Patch 制作页面，Review 对照要求发现缺少署名并退回。Patch 修订后，组主在 Mac 上核对新版并确认发布。全程可以追溯每次交接、审核意见和文件版本。

The owner sets a Friday launch date for a gallery. Scout gathers submission rules, Patch builds the page and Review flags missing credits. Patch revises the page. The owner checks the new version on Mac and approves publication. Every handoff, review and file version remains traceable.

## Previous milestones · 已有版本

- 0.2 · Self-hosted Core, configuration checks, source releases and contribution workflow / 自托管和贡献流程
- 0.3 · Reviewed group decisions, context selection, shared tasks and file history / 小组记忆、上下文和共享项目
- 0.4 · Specialist assistants, templates, examples and opt-in showcases / 多助教、模板、案例与自愿公开的作品
- 0.5 · Hybrid retrieval, reviewed memory suggestions and a group knowledge graph / 混合检索、记忆提炼审核和小组知识图谱
- 0.6 · [Always-on Groups](docs/automations.md) · Scheduled tasks, review inbox, resource monitoring and Build delivery / 小组自动化、审核、网页跟踪和 Build 交付

## Deferred · 暂缓事项

- Standalone native execution, hosted playground, standalone website and desktop binary distribution / 独立执行内核、托管演示、官网与安装包暂不发布
