// InnoDB baseline for new installations. Keep this migration immutable.
// Column order matches the portable import format. Times are UTC ISO strings.
export const baseline = [
  `CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(128) PRIMARY KEY,
    email VARCHAR(320),
    password_hash VARCHAR(255),
    display_name VARCHAR(128) NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'user' CHECK(role IN ('user','operator','admin')),
    status VARCHAR(32) NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    last_login_at VARCHAR(32),
    plan VARCHAR(32) NOT NULL DEFAULT 'free' CHECK(plan IN ('free','pro')),
    tokens_used BIGINT NOT NULL DEFAULT 0 CHECK(tokens_used >= 0),
    bonus_tokens BIGINT NOT NULL DEFAULT 0 CHECK(bonus_tokens >= 0),
    weekly_token_limit BIGINT CHECK(weekly_token_limit IS NULL OR weekly_token_limit >= 0),
    UNIQUE INDEX users_email(email),
    INDEX users_registered_created(created_at DESC, id DESC)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(255) PRIMARY KEY,
    applied_at VARCHAR(32) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
    id VARCHAR(128) PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    last_seen_at VARCHAR(32) NOT NULL,
    expires_at VARCHAR(32) NOT NULL,
    request_count BIGINT NOT NULL DEFAULT 0,
    INDEX auth_sessions_user(user_id),
    INDEX auth_sessions_expiry(expires_at),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS conversations (
    user_id VARCHAR(128) NOT NULL,
    id VARCHAR(128) NOT NULL,
    title VARCHAR(320) NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    deleted_at VARCHAR(32),
    PRIMARY KEY (user_id, id),
    INDEX conversations_owner_updated(user_id, updated_at DESC, id DESC),
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS runs (
    id VARCHAR(128) PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    conversation_id VARCHAR(128) NOT NULL,
    status VARCHAR(32) NOT NULL CHECK(status IN ('queued','running','waiting_approval','completed','failed','cancelled')),
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    idempotency_key VARCHAR(255),
    request_hash VARCHAR(128),
    snapshot_json LONGTEXT NOT NULL,
    snapshot_seq BIGINT NOT NULL DEFAULT 0,
    last_seq BIGINT NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id, conversation_id) REFERENCES conversations(user_id, id),
    CHECK(snapshot_seq >= 0 AND last_seq >= snapshot_seq),
    INDEX runs_owner_created(user_id, created_at DESC, id DESC),
    INDEX runs_conversation_created(user_id, conversation_id, created_at DESC, id DESC),
    UNIQUE INDEX runs_owner_idempotency(user_id, idempotency_key),
    INDEX runs_active(user_id, conversation_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS run_events (
    run_id VARCHAR(128) NOT NULL,
    seq BIGINT NOT NULL CHECK(seq > 0),
    type VARCHAR(128) NOT NULL,
    timestamp VARCHAR(32) NOT NULL,
    data_json LONGTEXT NOT NULL,
    PRIMARY KEY (run_id, seq),
    FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS runtime_sessions (
    user_id VARCHAR(128) NOT NULL,
    conversation_id VARCHAR(128) NOT NULL,
    runtime_session_id VARCHAR(128) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    PRIMARY KEY (user_id, conversation_id),
    FOREIGN KEY (user_id, conversation_id) REFERENCES conversations(user_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS run_store_migrations (
    name VARCHAR(255) PRIMARY KEY,
    imported_at VARCHAR(32) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS invite_codes (
    code VARCHAR(128) PRIMARY KEY,
    plan VARCHAR(32) NOT NULL DEFAULT 'pro' CHECK(plan IN ('free','pro')),
    created_by VARCHAR(128),
    created_at VARCHAR(32) NOT NULL,
    used_by VARCHAR(128) UNIQUE,
    used_at VARCHAR(32),
    revoked_at VARCHAR(32),
    INDEX invite_codes_created(created_at DESC, code DESC),
    FOREIGN KEY (created_by) REFERENCES users(id),
    FOREIGN KEY (used_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS invite_requests (
    id VARCHAR(128) PRIMARY KEY,
    email VARCHAR(320) NOT NULL UNIQUE,
    status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    note LONGTEXT NOT NULL DEFAULT ('') CHECK(CHAR_LENGTH(note) <= 1000),
    invite_code VARCHAR(128) UNIQUE,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    reviewed_by VARCHAR(128),
    reviewed_at VARCHAR(32),
    sent_at VARCHAR(32),
    CHECK((status = 'approved' AND invite_code IS NOT NULL) OR (status != 'approved' AND invite_code IS NULL)),
    INDEX invite_requests_status_created(status, created_at DESC, id DESC),
    INDEX invite_requests_created(created_at DESC, id DESC),
    FOREIGN KEY (invite_code) REFERENCES invite_codes(code),
    FOREIGN KEY (reviewed_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS token_usage_periods (
    user_id VARCHAR(128) NOT NULL,
    period_start VARCHAR(32) NOT NULL,
    tokens BIGINT NOT NULL DEFAULT 0 CHECK(tokens >= 0),
    PRIMARY KEY (user_id, period_start),
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS token_ledger (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id VARCHAR(128) NOT NULL,
    \`key\` VARCHAR(650) NOT NULL UNIQUE,
    amount BIGINT NOT NULL,
    reason VARCHAR(255) NOT NULL,
    metadata_json LONGTEXT,
    created_at VARCHAR(32) NOT NULL,
    INDEX token_ledger_user(user_id, id DESC),
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS voice_usage_periods (
    user_id VARCHAR(128) NOT NULL,
    period_start VARCHAR(32) NOT NULL,
    tokens BIGINT NOT NULL DEFAULT 0 CHECK(tokens >= 0),
    PRIMARY KEY (user_id, period_start),
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS library_items (
    id VARCHAR(128) PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    kind VARCHAR(32) NOT NULL CHECK(kind IN ('artifact','file','folder')),
    source VARCHAR(32) NOT NULL CHECK(source IN ('chat','build','local')),
    title VARCHAR(320) NOT NULL CHECK(CHAR_LENGTH(title) BETWEEN 1 AND 200),
    conversation_id VARCHAR(128),
    run_id VARCHAR(128),
    artifact_name LONGTEXT,
    artifact_id VARCHAR(128),
    local_path LONGTEXT,
    size BIGINT,
    derived_json LONGTEXT NOT NULL DEFAULT ('[]'),
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    deleted_at VARCHAR(32),
    CHECK((kind = 'artifact' AND run_id IS NOT NULL AND artifact_name IS NOT NULL AND artifact_id IS NOT NULL AND local_path IS NULL)
        OR (kind != 'artifact' AND source = 'local' AND local_path IS NOT NULL AND run_id IS NULL)),
    artifact_key BINARY(32) GENERATED ALWAYS AS (UNHEX(SHA2(artifact_name, 256))) STORED,
    active_path BINARY(32) GENERATED ALWAYS AS (IF(deleted_at IS NULL, UNHEX(SHA2(local_path, 256)), NULL)) STORED,
    UNIQUE INDEX library_items_artifact(run_id, artifact_key),
    UNIQUE INDEX library_items_local(user_id, active_path),
    INDEX library_items_owner_created(user_id, created_at DESC, id DESC),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (run_id) REFERENCES runs(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS site_events (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    day CHAR(10) NOT NULL,
    created_at VARCHAR(32) NOT NULL,
    kind VARCHAR(32) NOT NULL CHECK(kind IN ('pageview','download')),
    visitor VARCHAR(128) NOT NULL,
    user_id VARCHAR(128),
    path VARCHAR(128) NOT NULL,
    entry BIGINT NOT NULL DEFAULT 0 CHECK(entry IN (0,1)),
    source VARCHAR(32) NOT NULL CHECK(source IN ('direct','search','ai','social','referral','campaign')),
    referrer VARCHAR(255),
    utm_source VARCHAR(128),
    utm_campaign VARCHAR(128),
    device VARCHAR(128) NOT NULL CHECK(device IN ('desktop','mobile','tablet')),
    version VARCHAR(128),
    arch VARCHAR(32),
    INDEX site_events_day(day, kind),
    INDEX site_events_visitor(visitor, day)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS client_activity (
    day CHAR(10) NOT NULL,
    surface VARCHAR(32) NOT NULL CHECK(surface IN ('web','desktop')),
    visitor VARCHAR(128) NOT NULL,
    user_id VARCHAR(128),
    opens BIGINT NOT NULL DEFAULT 0 CHECK(opens >= 0),
    minutes BIGINT NOT NULL DEFAULT 0 CHECK(minutes >= 0),
    last_slot BIGINT NOT NULL DEFAULT 0,
    version VARCHAR(128),
    arch VARCHAR(32),
    first_at VARCHAR(32) NOT NULL,
    last_at VARCHAR(32) NOT NULL,
    PRIMARY KEY (day, surface, visitor),
    INDEX client_activity_visitor(surface, visitor, day)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_groups (
    id VARCHAR(128) PRIMARY KEY,
    slug VARCHAR(128) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    description LONGTEXT NOT NULL,
    field VARCHAR(32) NOT NULL,
    tags_json LONGTEXT NOT NULL DEFAULT ('[]'),
    visibility VARCHAR(32) NOT NULL CHECK(visibility IN ('public','private')),
    status VARCHAR(32) NOT NULL CHECK(status IN ('pending','active','rejected','archived')),
    owner_id VARCHAR(128) NOT NULL,
    agent_name VARCHAR(128) NOT NULL,
    agent_instructions LONGTEXT NOT NULL,
    invite_token VARCHAR(128) NOT NULL,
    room_no BIGINT,
    review_note LONGTEXT NOT NULL DEFAULT ('') CHECK(CHAR_LENGTH(review_note) <= 1000),
    reviewed_by VARCHAR(128),
    reviewed_at VARCHAR(32),
    last_seq BIGINT NOT NULL DEFAULT 0,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    INDEX lab_groups_status(status, created_at DESC),
    INDEX lab_groups_owner(owner_id, status),
    UNIQUE INDEX lab_groups_room(field, room_no),
    FOREIGN KEY (owner_id) REFERENCES users(id),
    FOREIGN KEY (reviewed_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_group_members (
    group_id VARCHAR(128) NOT NULL,
    user_id VARCHAR(128) NOT NULL,
    role VARCHAR(32) NOT NULL CHECK(role IN ('owner','admin','member')),
    joined_at VARCHAR(32) NOT NULL,
    PRIMARY KEY (group_id, user_id),
    INDEX lab_group_members_user(user_id),
    FOREIGN KEY (group_id) REFERENCES lab_groups(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_group_messages (
    id VARCHAR(128) PRIMARY KEY,
    group_id VARCHAR(128) NOT NULL,
    seq BIGINT NOT NULL,
    rev BIGINT NOT NULL,
    author_id VARCHAR(128),
    kind VARCHAR(32) NOT NULL CHECK(kind IN ('user','agent','system')),
    body LONGTEXT NOT NULL,
    reply_to VARCHAR(128),
    mentions_json LONGTEXT NOT NULL DEFAULT ('[]'),
    citations_json LONGTEXT NOT NULL DEFAULT ('[]'),
    private_to VARCHAR(128),
    pair_id VARCHAR(128),
    asked_by VARCHAR(128),
    question LONGTEXT,
    agent_status VARCHAR(32) CHECK(agent_status IN ('streaming','done','failed')),
    total_tokens BIGINT,
    saved_resource_id VARCHAR(128),
    created_at VARCHAR(32) NOT NULL,
    deleted_at VARCHAR(32),
    UNIQUE(group_id, seq),
    INDEX lab_group_messages_rev(group_id, rev),
    INDEX lab_group_messages_author(author_id, created_at),
    FOREIGN KEY (group_id) REFERENCES lab_groups(id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users(id),
    FOREIGN KEY (private_to) REFERENCES users(id),
    FOREIGN KEY (asked_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_group_sections (
    id VARCHAR(128) PRIMARY KEY,
    group_id VARCHAR(128) NOT NULL,
    title VARCHAR(320) NOT NULL,
    position BIGINT NOT NULL,
    INDEX lab_group_sections_group(group_id, position),
    FOREIGN KEY (group_id) REFERENCES lab_groups(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_group_resources (
    id VARCHAR(128) PRIMARY KEY,
    group_id VARCHAR(128) NOT NULL,
    section_id VARCHAR(128) NOT NULL,
    position BIGINT NOT NULL,
    kind VARCHAR(32) NOT NULL CHECK(kind IN ('link','note','skill','qa')),
    title VARCHAR(320) NOT NULL,
    summary LONGTEXT NOT NULL DEFAULT (''),
    url LONGTEXT,
    body LONGTEXT NOT NULL DEFAULT (''),
    fetch_status VARCHAR(32) CHECK(fetch_status IN ('pending','done','failed')),
    meta_json LONGTEXT NOT NULL DEFAULT ('{}'),
    source_message_id VARCHAR(128),
    added_by VARCHAR(128),
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    INDEX lab_group_resources_section(group_id, section_id, position),
    FOREIGN KEY (group_id) REFERENCES lab_groups(id) ON DELETE CASCADE,
    FOREIGN KEY (section_id) REFERENCES lab_group_sections(id),
    FOREIGN KEY (added_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_group_chunks (
    rowid BIGINT AUTO_INCREMENT PRIMARY KEY,
    content TEXT NOT NULL,
    resource_id VARCHAR(128) NOT NULL,
    group_id VARCHAR(128) NOT NULL,
    INDEX chunks_by_group(group_id),
    FOREIGN KEY (resource_id) REFERENCES lab_group_resources(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS image_usage_periods (
    user_id VARCHAR(128) NOT NULL,
    period_start VARCHAR(32) NOT NULL,
    images BIGINT NOT NULL DEFAULT 0 CHECK(images >= 0),
    PRIMARY KEY (user_id, period_start),
    FOREIGN KEY (user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_note_history (
    resource_id VARCHAR(128) NOT NULL,
    version VARCHAR(128) NOT NULL,
    title VARCHAR(320) NOT NULL,
    body LONGTEXT NOT NULL,
    editor_id VARCHAR(128) NOT NULL,
    saved_at VARCHAR(32) NOT NULL,
    PRIMARY KEY(resource_id, version),
    rowid BIGINT AUTO_INCREMENT UNIQUE,
    FOREIGN KEY (resource_id) REFERENCES lab_group_resources(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_submissions (
    id VARCHAR(128) PRIMARY KEY,
    group_id VARCHAR(128) NOT NULL,
    author_id VARCHAR(128) NOT NULL,
    title VARCHAR(320) NOT NULL,
    body LONGTEXT NOT NULL,
    image LONGTEXT,
    created_at VARCHAR(32) NOT NULL,
    INDEX lab_submissions_queue(group_id, created_at),
    FOREIGN KEY (group_id) REFERENCES lab_groups(id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_group_art (
    resource_id VARCHAR(128) PRIMARY KEY,
    image LONGTEXT NOT NULL,
    FOREIGN KEY (resource_id) REFERENCES lab_group_resources(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_read_positions (
    group_id VARCHAR(128) NOT NULL,
    user_id VARCHAR(128) NOT NULL,
    seq BIGINT NOT NULL,
    at VARCHAR(32) NOT NULL,
    PRIMARY KEY(group_id,user_id),
    FOREIGN KEY(group_id,user_id) REFERENCES lab_group_members(group_id,user_id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
]

// Version 2 adds references to reviewed notes and an input manifest per answer.
export const groupContext = [
  `CREATE TABLE IF NOT EXISTS lab_group_memory (
    resource_id VARCHAR(128) PRIMARY KEY,
    group_id VARCHAR(128) NOT NULL,
    version VARCHAR(128) NOT NULL,
    confirmed_by VARCHAR(128) NOT NULL,
    confirmed_at VARCHAR(32) NOT NULL,
    INDEX lab_memory_group(group_id, confirmed_at),
    FOREIGN KEY (resource_id) REFERENCES lab_group_resources(id) ON DELETE CASCADE,
    FOREIGN KEY (group_id) REFERENCES lab_groups(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_answer_context (
    message_id VARCHAR(128) PRIMARY KEY,
    context_json LONGTEXT NOT NULL,
    FOREIGN KEY (message_id) REFERENCES lab_group_messages(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
]

export const collaboration = [
  `CREATE TABLE IF NOT EXISTS lab_projects (
    id VARCHAR(128) PRIMARY KEY, group_id VARCHAR(128) NOT NULL,
    revision INT NOT NULL, payload LONGTEXT NOT NULL, updated_at VARCHAR(32) NOT NULL,
    INDEX lab_projects_group(group_id,updated_at),
    FOREIGN KEY (group_id) REFERENCES lab_groups(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS lab_memory_rules (
    resource_id VARCHAR(128) PRIMARY KEY, category VARCHAR(32) NOT NULL,
    expires_at VARCHAR(32) NOT NULL, replaces_id VARCHAR(128) NOT NULL,
    FOREIGN KEY (resource_id) REFERENCES lab_group_memory(resource_id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
]

import { intelligenceTables } from '../intelligence-schema.js'
export const intelligence = intelligenceTables.map(sql => sql
  .replace('CREATE TABLE IF NOT EXISTS lab_ai_jobs (','CREATE TABLE IF NOT EXISTS lab_ai_jobs (INDEX lab_ai_work(state,created_at),')
  .replace('CREATE TABLE IF NOT EXISTS lab_memory_events (','CREATE TABLE IF NOT EXISTS lab_memory_events (INDEX lab_events_group(group_id,resource_id),')
  .replace('CREATE TABLE IF NOT EXISTS lab_ai_suggestions (','CREATE TABLE IF NOT EXISTS lab_ai_suggestions (INDEX lab_suggestions_group(group_id,state),')
  + ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin')

import { automationTables, automationIndexes } from '../automation-schema.js'
export const automations = automationTables.map(sql => {
  const table = sql.match(/EXISTS (\w+)/)[1]
  const index = automationIndexes[table]
  return (index ? sql.replace('(', '(INDEX ' + index + ',') : sql)
    + ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin'
})
