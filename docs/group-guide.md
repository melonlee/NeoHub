# From a question to a reviewed file · 从问题到验收

## Three local walkthroughs

Run one command from a clean checkout after `npm ci`. Sign in with the temporary account printed in the terminal. Stop the demo with Ctrl+C before starting another. Every case uses an isolated temporary database, canned responses and fixed files. Do not use real data.

| Command | Ask in Groups | Continue in Chat | Reuse the file |
|---|---|---|---|
| `npm run demo` | In 星光画廊 ask “@Nova What do the gallery guidelines say about clicking a star?” | Check the citation, take it to Chat and request the exhibition page. | Select starlight-gallery.html in the Library and request an open call. |
| `npm run demo -- papers` | In AI 论文研读 ask “@Iris What limitations do our evidence rules require?” | Inspect the sample size, then request an evidence note. | Select evidence.md and ask for a checklist to get review.md. |
| `npm run demo -- builders` | In 周五开发小组 ask “@Forge What are the counter acceptance criteria?” | Request a counter. Preview counter.html, add twice and reset. | Select counter.html and ask for a checklist to get checks.md. |

In each case copy the final Markdown into a shared project. Link a public discussion with **Link project**, claim the task and submit for review. Review the file separately. Restore a previous version and verify that the new revision still needs review.

## What should survive an edit?

A project revision is the concurrency check for a whole project. If two people open revision 7 and one writes first, the second receives a conflict. Copy the unsaved draft before reloading. A restore appends a new file version and records which version it copied. It never reruns an agent. A task can be complete while a newer draft is still unapproved.

The answer manifest holds identifiers and reference versions. Opening evidence rechecks visibility. A version number can remain in a project's history after a note is removed. Content deliberately copied to a shared file is a separate record. Deleting a conversation does not remove that copy. Review for personal data before saving.

## Share safely

In a public group, select a saved file, review its full text, obtain the current author's consent and the manager's approval, then explicitly publish. Anyone with the URL can see the name, version and text. HTML is displayed as source. No automatic sharing of chat, notes, IDs or history. A new draft, withdrawal or changing the group to private revokes the link. Copies saved elsewhere cannot be recalled. Links on a loopback-only instance are local.

## 中文操作

先运行 `npm ci`。一次运行一个案例，使用终端给出的临时账号登录。按 Ctrl+C 退出并清除临时数据。内容、模型回复和文件均为预设，无需真实密钥。

| 命令 | 小组提问 | 带到工作台 | 从资料库复用 |
|---|---|---|---|
| `npm run demo` | 在星光画廊问「@Nova 参展指南要求点击星星后展示什么？」 | 核对引用，要求制作展览网页 | 选展页并要求写征稿启事 |
| `npm run demo -- papers` | 「@Iris 研究规范要求说明哪些局限性？」 | 核对合成样本，要求生成证据记录 | 选择 evidence.md 并要求生成「复核清单」 |
| `npm run demo -- builders` | 「@Forge 计数器的验收清单有哪些？」 | 要求制作计数器，在预览中加两次，再清零 | 选择 counter.html 并要求生成「清单文件」 |

从公开讨论点「关联项目」，创建任务，领取后提交验收。把生成的 Markdown 复制成共享文件，单独审核文件版本。两人同时编辑同一项目时，后提交的人会看到冲突，请复制草稿再刷新。恢复会增加新版本，保留原记录，不会重新调用 Agent。任务已通过也不代表后续新稿件已通过。

回答上下文按当前权限读取。作品中的聊天和资料摘录是另存的副本，删除原消息不会删除副本。请先清除私密内容。仅公开小组允许发布，须当前版本作者同意、管理员审核，再由管理员主动生成链接。公开页只展示文件名、版本和正文。保存新稿、撤回或转为私密小组后，旧链接失效。已被他人复制的内容无法撤回。仅监听本机的实例不能提供外网访问。
