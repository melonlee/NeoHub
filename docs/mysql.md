# NeoHub with MySQL

[中文部署说明](#中文部署说明) · [README](../README.md)

NeoHub defaults to local storage. The optional MySQL backend covers accounts and sessions, invitations, conversations, run events, groups, reference passages, Library records, quotas and analytics. The Mac client continues to run tasks and store personal history locally. It reaches shared services through the API.

## New installation

1. Install dependencies with `npm ci`. Prepare an empty, dedicated **MySQL 8.4** database. Give a dedicated application account `SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, REFERENCES` on that database only. NeoHub initializes the InnoDB tables on first connection. It refuses an existing database without its schema marker.
2. Configure the server in `.env.local` or its environment. Supply the password through the server environment or private configuration. Keep credentials out of Git, client builds and `VITE_*` variables.

```dotenv
NEOHUB_DB=mysql
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_DATABASE=neohub
MYSQL_USER=neohub
MYSQL_PASSWORD=
```

3. For a remote server, use the DNS name on its TLS certificate. NeoHub checks the certificate chain and hostname. Set `MYSQL_SSL_CA` to a PEM CA file for a private issuer. For a local Unix socket, set `MYSQL_SOCKET` to its path. Socket authentication can omit the password.
4. Run `npm run admin:init -- you@example.com`, then `npm run dev` for development or `npm run build` and `npm start` for the built app. Verify login and a test group. A connection failure stops database operations. Restore connectivity and restart NeoHub.

## Moving an existing instance

1. Back up the **entire** data directory (`FANTASY_DATA_DIR`, default `.neohub`). Upgrade the local instance to this revision, start it once with `NEOHUB_DB=local` to finish migrations, then stop every writer and take a fresh backup.
2. Configure the empty target above. Keep the same data directory. **Before** running admin setup or starting the server, run `npm run db:import:mysql` once.
3. The importer opens the local source read-only, checks column names, copies 29 tables in dependency order and checks each row count. It refuses a populated target. A failed copy rolls back data writes. Empty tables created during initialization may remain. After an interrupted connection, check the target before retrying.
4. Restart, check existing accounts, group citations and saved files before accepting new writes. Switching back to `NEOHUB_DB=local` uses the old local snapshot. Changes made in MySQL do not sync back.

Keep backing up both MySQL and the file directory. Attachments, generated files, skills and runtime state still use the filesystem. Treat backups as private, including authentication records and conversation content.

## Operating limits and tests

Use one NeoHub server with a nearby database. Synchronous store operations wait for one worker-owned connection, so network latency or a long query can delay other requests. Multiple app replicas and automatic failover are untested. Group search ranks passages by matching terms within the group. Ranking can differ from local mode, and very large shelves can take longer to search.

`npm run test:mysql` reads exported `MYSQL_*` settings from the shell. Use a disposable test server with permission to create and drop temporary databases and triggers. Each test fixture creates a random database and cleans up only the databases it created. The suite ignores the configured application database name.

## 中文部署说明

默认使用本地存储。MySQL 可承载账号与会话、邀请、对话与任务事件、小组与资料片段、资料库记录、配额及统计。Mac 通过 API 访问共享服务，个人任务、历史记录和文件仍在本机。

### 新部署

1. 执行 `npm ci`。在 MySQL 8.4 上准备独立空库。仅在该库给应用账号授予 `SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, REFERENCES`。首次连接自动建表。已有其他表且没有 NeoHub 版本标记时会拒绝初始化。
2. 按上方示例设置服务端 `.env.local` 或环境变量。填写实际库名、账号和密码。不要将凭据写入 Git、客户端或 `VITE_*` 变量。
3. 远程数据库须使用与 TLS 证书匹配的域名。私有 CA 通过 `MYSQL_SSL_CA` 指定 PEM 文件路径。本机也可设置 `MYSQL_SOCKET`，使用套接字认证时可留空密码。
4. 运行 `npm run admin:init -- you@example.com`。开发时执行 `npm run dev`，部署构建版本时依次执行 `npm run build` 和 `npm start`。登录并创建测试小组。数据库连接失败时会停止读写，请恢复连接后重启服务。

### 迁移已有数据

1. 备份整个数据目录（`FANTASY_DATA_DIR`，默认为 `.neohub`）。升级到当前版本后，先用 `NEOHUB_DB=local` 启动一次，完成本地表结构升级。停止所有写入进程，再做一次完整备份。
2. 保留原数据目录，配置独立空库并设置 `NEOHUB_DB=mysql`。在**启动服务或初始化管理员之前**执行一次 `npm run db:import:mysql`。
3. 迁移命令以只读方式打开源库，检查字段，按依赖顺序复制 29 张表，核对每张表的行数。目标库已有业务数据时会拒绝导入。复制出错会回滚写入，初始化创建的空表可能保留。连接中断后先核查目标库，再决定是否重试。
4. 重启后，先核对账号登录、小组引用和资料库文件，再开放写入。切回 `NEOHUB_DB=local` 会读取原来的本地快照，MySQL 上的新写入不会自动同步回来。

附件、生成文件、Skills 和运行时状态仍在文件系统中。请同时备份数据库和数据目录，妥善保管含登录信息及对话内容的备份。

### 运行边界与验证

建议单个 NeoHub 服务实例就近连接数据库。存储接口同步等待工作线程的单条连接，网络延迟和慢查询会影响其他请求。多副本部署和自动故障切换尚未验证。小组检索按组内片段的命中词数排序，结果顺序可能与本地模式不同，大型资料架的查询耗时也可能增加。

使用独立测试实例，在终端导出 `MYSQL_*` 连接参数后执行 `npm run test:mysql`。测试账号需要创建和删除临时数据库及触发器的权限。测试忽略业务库名，使用随机库名，只清理本次创建的库。
