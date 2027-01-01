# Group intelligence · 小组智能

[中文](#中文) · [English](#english)

## English

### Enable only the features you need

1. Back up the SQLite data directory or MySQL database. The server creates the new tables on startup. Upgrade the server and the clients together. To downgrade, restore the backup with the matching server version.
2. For semantic search, put the embedding service settings below in the server's ignored `.env.local`. Leave the key empty for a local service that needs none. Use a trusted HTTPS endpoint for remote providers. Use an address reachable from the server, especially inside Docker. Restart the server or run `docker compose up -d --build --force-recreate`.
3. As an instance **admin**, open **Admin console → Interest groups → Group intelligence**. Review the service origins, model, minimum similarity and daily request cap. Save the desired switches. Operators cannot change them. The embedding service must accept arrays of strings at `POST /v1/embeddings` and return indexed arrays of numbers. Memory suggestions use the existing group chat model. Browsing the graph needs neither service.
4. In a group, choose **Suggest memory** on a public member message. To include related messages, reply to one and add references first. Up to four distinct public member messages are sent from the UI. Owners can also enable automatic batches in **Group memory**. Select **Refresh** to check the review queue. Reviewers should verify the exact quotes, classification and any conflicting notes before approval.

```dotenv
NEOHUB_EMBEDDING_BASE_URL=http://127.0.0.1:11434/v1
NEOHUB_EMBEDDING_MODEL=qwen3-embedding:0.6b
NEOHUB_EMBEDDING_KEY=
```

This example assumes that a compatible service is already running with the named model installed. NeoHub does not download models. The model field in the console overrides the initial model name.

### What leaves the server

- **Retrieval** sends shared shelf text from all groups to the configured embedding provider, including text from private groups. Public group queries may include the selected reply. Private questions skip embedding. As in earlier versions, the chat provider receives the question and permitted context, even for private replies.
- **Extraction** sends up to 1,200 characters per selected member turn to the chat provider, with short aliases for message IDs. Owners opt in per group for every 20 new eligible turns. Explicitly shared messages become public within the group. Unshared private conversations, assistant turns, personal files and pending submissions are excluded. No personal profile is created.
- **Graph** resolves live project records, confirmed notes, revisions and cited public discussions. Relevant relationships, participant display names and excerpts can enter chat prompts. Only current members can open the graph. Public showcase pages do not expose graph records. Do not assume a public group reply is confidential.
- **Review** keeps pending suggestions separate. Approval creates a new, independently stored shelf note, subject to normal shelf visibility. Merging or replacing retires the selected prior version. Removing a source invalidates pending suggestions and hides the original evidence. Approved notes and existing answers are separate records. Review and remove those separately when needed.

### Operations and checks

Keyword and cosine rankings each supply up to 24 passages. Reciprocal rank fusion combines them. A worker scans normalized float32 vectors in pages. A missing model, timeout or exhausted budget leaves keyword retrieval available. Adjust the default similarity threshold of 0.48 on your own data. Model spaces must not be mixed. Rebuild if a provider changes dimensions under the same model name.

The default daily cap is 300 embedding and extraction requests across the instance, reset at UTC midnight. It counts attempts, including indexing batches of up to 16 passages. The token counter includes only usage reported for these calls. Ordinary answers still use the asker's quota. Monitor provider billing separately. Use **Retry failed** after fixing the service. Pending indexing can resume after restart. **Rebuild index** reprocesses shelf text and can incur costs. **Clear derived data** disables extraction and vectors and deletes vectors, job records, suggestions and automatic cursors. It preserves reviewed notes, source data, usage, relationship history and the graph switch. Disabling extraction alone resets automatic opt-ins.

Run `npm run demo` for an isolated scripted fixture. Enable the three settings in the demo admin console. Post “We agreed on Friday”, choose **Suggest memory**, then review the suggestion. The demo uses fixed outputs and checks interface behavior only. For automated checks use `npm test`, then `npm run test:demo` with Chrome and playwright-core installed. Use a disposable MySQL server with `npm run test:mysql`.

## 中文

### 启用与配置

1. 备份 SQLite 数据目录或 MySQL 数据库。服务启动时自动建表。服务端与客户端一起升级，回退时使用旧版本和配套备份。
2. 语义检索使用上方的三项环境变量，写入服务端已忽略的 `.env.local`。示例假设本地已经部署兼容服务并安装对应模型。远端请使用可信 HTTPS 服务。容器中的 localhost 指向容器本身。重启服务或执行 `docker compose up -d --build --force-recreate`。
3. 实例管理员打开「管理后台 → 兴趣小组 → 小组智能」，核对服务地址、模型名、相似度下限、每日调用上限，分别启用并保存。运营角色无权修改。向量服务需接受 `POST /v1/embeddings` 的字符串数组，返回带序号的数值向量。后台模型名优先于初始配置。记忆提炼使用现有聊天模型，浏览图谱无需模型。
4. 在组内公开发言上点「提炼记忆」。可先回复一条消息，再加入其他参考，界面最多提交四条不同的公开成员发言。组主可在「小组记忆」中另行启用自动提炼。刷新后核对候选原话、分类和可能冲突的旧约定，再决定是否确认。

### 数据边界

- **检索**会向向量服务发送所有小组的资料架文字，包括私密小组。组内公开问题可携带回复对象。私问跳过向量服务，聊天模型仍需接收问题和获准使用的上下文。
- **提炼**每条最多取前 1,200 字符，用短编号代替消息 ID。开启后每 20 条新增的有效成员发言触发一次。主动分享的消息按组内公开消息处理。未分享私问、助教回答、个人文件和待审投稿不参与提炼。不建立个人画像。
- **图谱**从实际项目、确认记录、文件版本和关联讨论读取关系。相关人员显示名、消息摘录和任务关系可进入聊天提示。仅当前成员能查看图谱。公开作品页不附带图谱，公开小组中的回答可能被访客看到。
- **审核**通过后会创建独立的资料架笔记，遵循该资料架的可见范围。合并或替代会停用选中的旧版本。删除来源消息后，待审建议失效，原文不再展示。已确认的笔记和已有回答独立保存，需要分别检查和删除。

### 运行与验证

关键词和余弦检索各取最多 24 个片段，通过倒数排名融合。工作线程分页扫描归一化的 float32 向量。模型未配置、超时或预算用尽时仍可全文检索。默认相似度下限为 0.48，请结合自己的模型和资料调节。不同模型的向量不能混用，同名模型更改维度时请重建索引。

向量与提炼合计默认每天最多 300 次请求，全站共享，按 UTC 零点重置。尝试调用即计数，索引每批最多 16 段。用量仅统计这两类调用中服务商返回的 token 数，普通回答仍计入提问者额度。实际费用以服务商为准。修复服务后可重试失败任务，未完成的索引在重启后可继续。重建将重新处理资料架并可能产生费用。清除衍生数据会关闭向量与提炼并删除向量、任务、建议及自动游标，保留已确认笔记、原始资料、用量、关系记录和图谱开关。单独关闭提炼也会重置组主的自动提炼授权。

运行 `npm run demo`，在演示后台开启三项功能。发送「大家决定周五提交」，点「提炼记忆」后审核。演示模型使用固定回复，只验证操作流程。自动测试使用 `npm test` 和 `npm run test:demo`，后者需要 Chrome 与 playwright-core。准备独立的临时 MySQL 服务后可运行 `npm run test:mysql`。
