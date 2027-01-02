import { automationTables, automationIndexes } from './automation-schema.js'
import { intelligenceTables } from './intelligence-schema.js'
import Database from 'better-sqlite3'
import { connectMysql } from './mysql/connection.js'
import { randomUUID } from 'node:crypto'
import { mkdir, chmod } from 'node:fs/promises'
import { resolve, join } from 'node:path'

const connections = new Map()

const TERMINAL_SQL = "('completed','failed','cancelled')"

// One schema owns every shared table so identity, chat history and the admin
// console can be opened independently without ordering assumptions.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT, password_hash TEXT, display_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','operator','admin')),
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_login_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email) WHERE email IS NOT NULL;
  CREATE INDEX IF NOT EXISTS users_registered_created ON users(created_at DESC, id DESC) WHERE email IS NOT NULL;
  CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL,
    request_count INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id);
  CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
  CREATE TABLE IF NOT EXISTS conversations (
    user_id TEXT NOT NULL REFERENCES users(id), id TEXT NOT NULL,
    title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    deleted_at TEXT, PRIMARY KEY (user_id, id)
  );
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','running','waiting_approval','completed','failed','cancelled')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    idempotency_key TEXT, request_hash TEXT,
    snapshot_json TEXT NOT NULL, snapshot_seq INTEGER NOT NULL DEFAULT 0,
    last_seq INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id, conversation_id) REFERENCES conversations(user_id, id),
    CHECK(snapshot_seq >= 0 AND last_seq >= snapshot_seq)
  );
  CREATE TABLE IF NOT EXISTS run_events (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL CHECK(seq > 0), type TEXT NOT NULL,
    timestamp TEXT NOT NULL, data_json TEXT NOT NULL,
    PRIMARY KEY (run_id, seq)
  );
  CREATE TABLE IF NOT EXISTS runtime_sessions (
    user_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
    runtime_session_id TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, conversation_id),
    FOREIGN KEY (user_id, conversation_id) REFERENCES conversations(user_id, id)
  );
  CREATE TABLE IF NOT EXISTS run_store_migrations (name TEXT PRIMARY KEY, imported_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS conversations_owner_updated ON conversations(user_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS runs_owner_created ON runs(user_id, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS runs_conversation_created ON runs(user_id, conversation_id, created_at DESC, id DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS runs_owner_idempotency ON runs(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS runs_active ON runs(user_id, conversation_id) WHERE status NOT IN ${TERMINAL_SQL};
  CREATE TABLE IF NOT EXISTS invite_codes (
    code TEXT PRIMARY KEY, plan TEXT NOT NULL DEFAULT 'pro' CHECK(plan IN ('free','pro')),
    created_by TEXT REFERENCES users(id), created_at TEXT NOT NULL,
    used_by TEXT UNIQUE REFERENCES users(id), used_at TEXT, revoked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS invite_codes_created ON invite_codes(created_at DESC, code DESC);
`

// Each step runs once, inside a transaction, and is recorded by name.
const MIGRATIONS = [
  ['2026-10-24-invite-requests', db => {
    db.exec(`
      CREATE TABLE invite_requests (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
        note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 1000),
        invite_code TEXT UNIQUE REFERENCES invite_codes(code),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        reviewed_by TEXT REFERENCES users(id), reviewed_at TEXT, sent_at TEXT,
        CHECK((status = 'approved' AND invite_code IS NOT NULL) OR (status != 'approved' AND invite_code IS NULL))
      );
      CREATE INDEX invite_requests_status_created ON invite_requests(status, created_at DESC, id DESC);
      CREATE INDEX invite_requests_created ON invite_requests(created_at DESC, id DESC);
    `)
  }],
  ['2026-10-22-user-plan-and-usage', db => {
    db.exec("ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free' CHECK(plan IN ('free','pro'))")
    db.exec('ALTER TABLE users ADD COLUMN tokens_used INTEGER NOT NULL DEFAULT 0 CHECK(tokens_used >= 0)')
    // Accounts that registered before invite codes existed keep full access.
    db.exec("UPDATE users SET plan = 'pro' WHERE email IS NOT NULL")
    db.exec(`UPDATE users SET tokens_used = COALESCE((
      SELECT CAST(SUM(json_extract(r.snapshot_json, '$.usage.totalTokens')) AS INTEGER) FROM runs r WHERE r.user_id = users.id
    ), 0)`)
  }],
  ['2026-10-22-weekly-quota-ledger', db => {
    db.exec(`
      ALTER TABLE users ADD COLUMN bonus_tokens INTEGER NOT NULL DEFAULT 0 CHECK(bonus_tokens >= 0);
      CREATE TABLE token_usage_periods (
        user_id TEXT NOT NULL REFERENCES users(id), period_start TEXT NOT NULL,
        tokens INTEGER NOT NULL DEFAULT 0 CHECK(tokens >= 0), PRIMARY KEY (user_id, period_start)
      );
      CREATE TABLE token_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
        key TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL, reason TEXT NOT NULL,
        metadata_json TEXT, created_at TEXT NOT NULL
      );
      CREATE INDEX token_ledger_user ON token_ledger(user_id, id DESC);
    `)
  }],
  ['2026-10-22-user-weekly-token-limit', db => {
    // NULL follows the plan's weekly allowance; a number overrides it per user.
    db.exec('ALTER TABLE users ADD COLUMN weekly_token_limit INTEGER CHECK(weekly_token_limit IS NULL OR weekly_token_limit >= 0)')
  }],
  ['2026-10-27-voice-usage', db => {
    // Lab-mode voice has its own weekly allowance, separate from model tokens.
    db.exec(`CREATE TABLE voice_usage_periods (
      user_id TEXT NOT NULL REFERENCES users(id), period_start TEXT NOT NULL,
      tokens INTEGER NOT NULL DEFAULT 0 CHECK(tokens >= 0), PRIMARY KEY (user_id, period_start)
    )`)
  }],
  ['2026-10-29-library', db => {
    // The library keeps references only: outputs stay in the run archive and
    // local files stay where they are on this computer.
    db.exec(`CREATE TABLE library_items (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL CHECK(kind IN ('artifact','file','folder')),
      source TEXT NOT NULL CHECK(source IN ('chat','build','local')),
      title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
      conversation_id TEXT, run_id TEXT REFERENCES runs(id), artifact_name TEXT, artifact_id TEXT,
      local_path TEXT, size INTEGER, derived_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
      CHECK((kind = 'artifact' AND run_id IS NOT NULL AND artifact_name IS NOT NULL AND artifact_id IS NOT NULL AND local_path IS NULL)
        OR (kind != 'artifact' AND source = 'local' AND local_path IS NOT NULL AND run_id IS NULL))
    );
    CREATE UNIQUE INDEX library_items_artifact ON library_items(run_id, artifact_name) WHERE kind = 'artifact';
    CREATE UNIQUE INDEX library_items_local ON library_items(user_id, local_path) WHERE local_path IS NOT NULL AND deleted_at IS NULL;
    CREATE INDEX library_items_owner_created ON library_items(user_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;`)
    // Earlier outputs join the library on the day their task finished.
    const insert = db.prepare(`INSERT OR IGNORE INTO library_items (id, user_id, kind, source, title, conversation_id, run_id, artifact_name, artifact_id, size, created_at, updated_at)
      VALUES (?, ?, 'artifact', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const rows = db.prepare(`SELECT r.id, r.user_id, r.conversation_id, r.idempotency_key, COALESCE(json_extract(r.snapshot_json, '$.finishedAt'), r.updated_at) AS finished, a.value AS artifact
      FROM runs r, json_each(r.snapshot_json, '$.artifacts') a`).all()
    for (const row of rows) {
      let artifact
      try { artifact = JSON.parse(row.artifact) } catch { continue }
      if (typeof artifact?.id !== 'string' || typeof artifact.name !== 'string' || !artifact.name) continue
      const source = String(row.idempotency_key || '').startsWith('voice-') ? 'build' : 'chat'
      insert.run(randomUUID(), row.user_id, source, artifact.name.split('/').at(-1).slice(0, 200), row.conversation_id, row.id, artifact.name, artifact.id, Number.isSafeInteger(artifact.size) ? artifact.size : null, row.finished, row.finished)
    }
  }],
  ['2026-10-30-analytics', db => {
    // The admin dashboard (server/analytics.js). site_events: one row per website page view or
    // download click. client_activity: one row per day, surface and install or browser, with
    // the app launches and five-minute active slots it saw. Visitors are random ids, never people.
    db.exec(`CREATE TABLE site_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, created_at TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('pageview','download')), visitor TEXT NOT NULL, user_id TEXT,
      path TEXT NOT NULL, entry INTEGER NOT NULL DEFAULT 0 CHECK(entry IN (0,1)),
      source TEXT NOT NULL CHECK(source IN ('direct','search','ai','social','referral','campaign')), referrer TEXT,
      utm_source TEXT, utm_campaign TEXT, device TEXT NOT NULL CHECK(device IN ('desktop','mobile','tablet')),
      version TEXT, arch TEXT
    );
    CREATE INDEX site_events_day ON site_events(day, kind);
    CREATE INDEX site_events_visitor ON site_events(visitor, day);
    CREATE TABLE client_activity (
      day TEXT NOT NULL, surface TEXT NOT NULL CHECK(surface IN ('web','desktop')), visitor TEXT NOT NULL, user_id TEXT,
      opens INTEGER NOT NULL DEFAULT 0 CHECK(opens >= 0), minutes INTEGER NOT NULL DEFAULT 0 CHECK(minutes >= 0),
      last_slot INTEGER NOT NULL DEFAULT 0, version TEXT, arch TEXT, first_at TEXT NOT NULL, last_at TEXT NOT NULL,
      PRIMARY KEY (day, surface, visitor)
    );
    CREATE INDEX client_activity_visitor ON client_activity(surface, visitor, day);`)
  }],
  ['2026-10-30-lab-groups', db => {
    // Interest groups (server/lab-groups.js). A group is created as an application (pending) and
    // goes live when an admin approves it; room_no is assigned then, per field, and never reused.
    // Messages are ordered by seq; rev is the group-wide counter value of their latest change,
    // which is what a reconnecting event stream resumes from. Chunks index the shelf for the assistant.
    db.exec(`CREATE TABLE lab_groups (
      id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL,
      field TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]',
      visibility TEXT NOT NULL CHECK(visibility IN ('public','private')),
      status TEXT NOT NULL CHECK(status IN ('pending','active','rejected','archived')),
      owner_id TEXT NOT NULL REFERENCES users(id), agent_name TEXT NOT NULL, agent_instructions TEXT NOT NULL,
      invite_token TEXT NOT NULL, room_no INTEGER,
      review_note TEXT NOT NULL DEFAULT '' CHECK(length(review_note) <= 1000), reviewed_by TEXT REFERENCES users(id), reviewed_at TEXT,
      last_seq INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX lab_groups_status ON lab_groups(status, created_at DESC);
    CREATE INDEX lab_groups_owner ON lab_groups(owner_id, status);
    CREATE UNIQUE INDEX lab_groups_room ON lab_groups(field, room_no) WHERE room_no IS NOT NULL;
    CREATE TABLE lab_group_members (
      group_id TEXT NOT NULL REFERENCES lab_groups(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id),
      role TEXT NOT NULL CHECK(role IN ('owner','admin','member')), joined_at TEXT NOT NULL,
      PRIMARY KEY (group_id, user_id)
    );
    CREATE INDEX lab_group_members_user ON lab_group_members(user_id);
    CREATE TABLE lab_group_messages (
      id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES lab_groups(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, rev INTEGER NOT NULL, author_id TEXT REFERENCES users(id),
      kind TEXT NOT NULL CHECK(kind IN ('user','agent','system')), body TEXT NOT NULL,
      reply_to TEXT, mentions_json TEXT NOT NULL DEFAULT '[]', citations_json TEXT NOT NULL DEFAULT '[]',
      private_to TEXT REFERENCES users(id), pair_id TEXT, asked_by TEXT REFERENCES users(id), question TEXT,
      agent_status TEXT CHECK(agent_status IN ('streaming','done','failed')), total_tokens INTEGER,
      saved_resource_id TEXT, created_at TEXT NOT NULL, deleted_at TEXT,
      UNIQUE(group_id, seq)
    );
    CREATE INDEX lab_group_messages_rev ON lab_group_messages(group_id, rev);
    CREATE INDEX lab_group_messages_author ON lab_group_messages(author_id, created_at);
    CREATE TABLE lab_group_sections (
      id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES lab_groups(id) ON DELETE CASCADE,
      title TEXT NOT NULL, position INTEGER NOT NULL
    );
    CREATE INDEX lab_group_sections_group ON lab_group_sections(group_id, position);
    CREATE TABLE lab_group_resources (
      id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES lab_groups(id) ON DELETE CASCADE,
      section_id TEXT NOT NULL REFERENCES lab_group_sections(id), position INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('link','note','skill','qa')), title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '', url TEXT, body TEXT NOT NULL DEFAULT '',
      fetch_status TEXT CHECK(fetch_status IN ('pending','done','failed')), meta_json TEXT NOT NULL DEFAULT '{}',
      source_message_id TEXT, added_by TEXT REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX lab_group_resources_section ON lab_group_resources(group_id, section_id, position);
    CREATE VIRTUAL TABLE lab_group_chunks USING fts5(content, resource_id UNINDEXED, group_id UNINDEXED, tokenize = 'trigram');`)
  }],
  ['2026-10-31-image-usage', db => {
    // Drawing has its own monthly allowance, counted in pictures (server/image-gen.js).
    db.exec(`CREATE TABLE image_usage_periods (
      user_id TEXT NOT NULL REFERENCES users(id), period_start TEXT NOT NULL,
      images INTEGER NOT NULL DEFAULT 0 CHECK(images >= 0), PRIMARY KEY (user_id, period_start)
    )`)
  }],
  ['2026-11-05-operator-role', db => {
    // SQLite cannot alter a CHECK constraint, so a third role means rebuilding the
    // table. The other tables name `users` in their foreign keys rather than holding
    // a reference to this particular table, so dropping it and renaming the rebuilt
    // one back into place leaves all of them pointing at the new table.
    db.exec(`
      CREATE TABLE users_rebuilt (
        id TEXT PRIMARY KEY, email TEXT, password_hash TEXT, display_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','operator','admin')),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_login_at TEXT,
        plan TEXT NOT NULL DEFAULT 'free' CHECK(plan IN ('free','pro')),
        tokens_used INTEGER NOT NULL DEFAULT 0 CHECK(tokens_used >= 0),
        bonus_tokens INTEGER NOT NULL DEFAULT 0 CHECK(bonus_tokens >= 0),
        weekly_token_limit INTEGER CHECK(weekly_token_limit IS NULL OR weekly_token_limit >= 0)
      );
      INSERT INTO users_rebuilt (id, email, password_hash, display_name, role, status, created_at, updated_at, last_login_at, plan, tokens_used, bonus_tokens, weekly_token_limit)
        SELECT id, email, password_hash, display_name, role, status, created_at, updated_at, last_login_at, plan, tokens_used, bonus_tokens, weekly_token_limit FROM users;
      DROP TABLE users;
      ALTER TABLE users_rebuilt RENAME TO users;
      CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
      CREATE INDEX users_registered_created ON users(created_at DESC, id DESC) WHERE email IS NOT NULL;
    `)
  }, { withoutForeignKeys: true }],
  ['neohub-group-workflows-v1', db => {
    db.exec(`
      CREATE TABLE lab_note_history (
        resource_id TEXT NOT NULL REFERENCES lab_group_resources(id) ON DELETE CASCADE,
        version TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, editor_id TEXT NOT NULL,
        saved_at TEXT NOT NULL, PRIMARY KEY(resource_id, version)
      );
      CREATE TABLE lab_submissions (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES lab_groups(id) ON DELETE CASCADE,
        author_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, body TEXT NOT NULL,
        image TEXT, created_at TEXT NOT NULL
      );
      CREATE INDEX lab_submissions_queue ON lab_submissions(group_id, created_at);
      CREATE TABLE lab_group_art (
        resource_id TEXT PRIMARY KEY REFERENCES lab_group_resources(id) ON DELETE CASCADE,
        image TEXT NOT NULL
      );
      CREATE TABLE lab_read_positions (
        group_id TEXT NOT NULL, user_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL,
        PRIMARY KEY(group_id,user_id),
        FOREIGN KEY(group_id,user_id) REFERENCES lab_group_members(group_id,user_id) ON DELETE CASCADE
      );
    `)
  }],
  ['neohub-group-context-v1', db => {
    db.exec(`
      CREATE TABLE lab_group_memory (
        resource_id TEXT PRIMARY KEY REFERENCES lab_group_resources(id) ON DELETE CASCADE,
        group_id TEXT NOT NULL REFERENCES lab_groups(id) ON DELETE CASCADE,
        version TEXT NOT NULL, confirmed_by TEXT NOT NULL, confirmed_at TEXT NOT NULL
      );
      CREATE INDEX lab_memory_group ON lab_group_memory(group_id, confirmed_at);
      CREATE TABLE lab_answer_context (
        message_id TEXT PRIMARY KEY REFERENCES lab_group_messages(id) ON DELETE CASCADE,
        context_json TEXT NOT NULL
      );
    `)
  }],
  ['neohub-group-projects-v1', db => {
    db.exec(`
      CREATE TABLE lab_projects (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES lab_groups(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX lab_projects_group ON lab_projects(group_id, updated_at);
      CREATE TABLE lab_memory_rules (
        resource_id TEXT PRIMARY KEY REFERENCES lab_group_memory(resource_id) ON DELETE CASCADE,
        category TEXT NOT NULL, expires_at TEXT NOT NULL, replaces_id TEXT NOT NULL
      );
    `)
  }],
  ['neohub-group-intelligence-v1', db => {
    for (const sql of intelligenceTables) db.exec(sql)
    db.exec('CREATE INDEX lab_ai_work ON lab_ai_jobs(state, created_at); CREATE INDEX lab_events_group ON lab_memory_events(group_id, resource_id); CREATE INDEX lab_suggestions_group ON lab_ai_suggestions(group_id,state)')
  }],
  ['neohub-automations-v1', db => {
    for (const sql of automationTables) db.exec(sql)
    for (const [table, index] of Object.entries(automationIndexes)) db.exec('CREATE INDEX ' + index.replace('(', ' ON ' + table + '('))
  }],
]

function migrate(db) {
  const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?')
  const record = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)')
  for (const [name, step, options] of MIGRATIONS) {
    if (applied.get(name)) continue
    const unguarded = Boolean(options?.withoutForeignKeys)
    const apply = db.transaction(() => {
      step(db)
      // Nothing enforced the references while this step ran, so they are checked
      // here, where a violation can still roll the whole step back.
      if (unguarded) {
        const violations = db.pragma('foreign_key_check')
        if (violations.length) throw new Error(`migration ${name} left ${violations.length} foreign key violations`)
      }
      record.run(name, new Date().toISOString())
    })
    if (!unguarded) { apply(); continue }
    // Dropping a table that 24 others point at needs enforcement off, and
    // `PRAGMA foreign_keys` is silently ignored inside a transaction. Leaving it
    // on would abort the step; worse, the drop would cascade through
    // auth_sessions and sign every account out.
    db.pragma('foreign_keys = OFF')
    try { apply() } finally { db.pragma('foreign_keys = ON') }
  }
}

// One connection per data directory, shared by identity and chat storage.
export async function openDatabase(dataDir, mysql) {
  const root = resolve(dataDir)
  await mkdir(root, { recursive: true, mode: 0o700 })
  let entry = connections.get(root)
  if (entry && arguments.length > 1 && JSON.stringify(entry.mysql) !== JSON.stringify(mysql)) {
    throw new Error('Data directory is already in use with another database configuration')
  }
  if (entry && !entry.db.open) throw new Error('Database connection lost. Restart NeoHub.')
  if (!entry && mysql) {
    entry = { db: connectMysql(mysql), leases: 0, mysql }
    connections.set(root, entry)
  }
  if (!entry) {
    const db = new Database(join(root, 'fantasy.sqlite'))
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    db.pragma('busy_timeout = 5000')
    // WAL + NORMAL keeps one fsync per checkpoint instead of one per streamed
    // event. A process crash keeps every committed transaction; only an OS
    // level crash can lose the newest commits, which a new task can redo.
    db.pragma('synchronous = NORMAL')
    db.pragma('cache_size = -16000')
    db.pragma('mmap_size = 134217728')
    db.exec(SCHEMA)
    migrate(db)
    entry = { db, leases: 0 }
    connections.set(root, entry)
    void chmod(join(root, 'fantasy.sqlite'), 0o600).catch(() => {})
  }
  entry.leases += 1
  return entry.db
}

export function releaseDatabase(dataDir) {
  const root = resolve(dataDir)
  const entry = connections.get(root)
  if (!entry) return
  entry.leases -= 1
  if (entry.leases <= 0) {
    if (entry.db.open) entry.db.close()
    connections.delete(root)
  }
}
