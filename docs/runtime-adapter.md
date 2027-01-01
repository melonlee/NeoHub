# Writing a NeoHub runtime adapter

The server accepts a runtime object through `createApplication(config, { runtime })`. The [gallery example](../examples/starlight/runtime.js) uses only Node's standard library. It writes predetermined examples and never executes the prompt. Run `npm run test:runtime` with Node 24, without installing CCB or setting a provider key.

## Interface

```js
const app = await createApplication(config, { runtime: createGalleryRuntime() })
```

- `await runtime.check()` returns `{ available: true }` when ready. Return `{ available: false, reason }` for unmet prerequisites.
- `await runtime.start(context)` returns `{ completion, cancel }` promptly. The server can call `await cancel()` before any text arrives. Stop pending work, close children and settle the promise, even after cancellation.
- `context` includes `runId`, `prompt`, `model`, `permissionMode`, session paths, `inputDir`, `outputDir`, optional `resumeSessionId`, gateway credentials and `emit`. [The caller](../server/app.js) prepares the workspace and handles quota, archives, retries and terminal status. Use the per-run gateway only. Keep its token out of logs and generated files.
- Stream text in order with `await emit('message.delta', { text })`. For tool events follow the [store](../server/run-store.js) schema. A successful `tool.completed` for Write, Edit or Bash can trigger an intermediate archive. Write completed artifacts under `outputDir` and leave inputs unchanged.
- Resolve `completion` with `{ content, sessionId }` after all events and writes have settled. Return a session ID only when it identifies the session to resume. Reject on failure with a safe error. A cancelled task rejects with `AbortError` in the example. Do not emit terminal run states from the adapter.

## Check a replacement

```sh
NEOHUB_RUNTIME_FIXTURE=./my-fixture.mjs npm run test:runtime
```

Export `createRuntime()` from a local ES module. Wrap the adapter in a deterministic fixture with no network or production credentials. The [contract tests](../tests/runtime-contract.test.mjs) call it with only `runId`, `outputDir`, `prompt` and `emit`. The fixture provides all other dependencies.

| Input | Expected result |
| --- | --- |
| Gallery | One text delta equal to final content and a starlight-gallery.html containing a details element |
| Open call | One text delta and next-open-call.md containing “Night journeys” |
| Immediate cancellation | AbortError before publication |
| Rejected event callback | Rejection propagates and leaves no output |

These tests exercise the deterministic fixture. Production adapters also need isolation, resource limits, model access controls and integration tests for their own session and tool semantics. The demo is in-process and must never run user-supplied code.

## Native runtime design (deferred)

The first prototype should expose bounded read, write and edit operations on isolated per-run inputs and outputs. Use the existing per-run gateway with its token and caller quota, explicit write approval, and a cancellation signal before publishing. Only archive files after validation. No shell, outbound network or cross-group tools by default. Test rollback, symlinks, size limits, concurrent cancellation and recovery in the contract suite before enabling an adapter. No native executor is selected by this release.

独立内核处于设计阶段。首版计划只在隔离任务目录读写，按任务鉴权、确认写入、检查大小和路径、支持取消，验证后再归档。当前没有启用独立执行器。

## Using an external adapter on the Web server

With a trusted, operator-reviewed module, run `NEOHUB_RUNTIME_MODULE=/absolute/path/adapter.mjs npm start`. The Web and development entry points call its exported `createRuntime()` and validate the two methods described above. Child processes, tool isolation, cleanup and error handling are the adapter author's responsibility. The module runs with server privileges. Never point this setting at an upload or user workspace. An invalid module fails startup. Leave it unset to retain the CCB adapter. The bundled Mac entry point and scripted demo do not use this switch.

在启动 Web 服务的终端中设置 NEOHUB_RUNTIME_MODULE，指向经管理员审查的绝对 .mjs 路径。模块拥有服务端权限，只能使用可信代码。错误模块会阻止启动。默认仍用 CCB 适配器，桌面入口和演示不读取该开关。
