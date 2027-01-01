// Shared, additive schema. Source text stays in its original table. The graph
// joins these edges to live project records instead of copying file contents.
export const intelligenceTables = [
  `CREATE TABLE IF NOT EXISTS lab_ai_settings (
    id VARCHAR(128) PRIMARY KEY, payload LONGTEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS lab_ai_usage (
    day_id VARCHAR(10) PRIMARY KEY, calls INT NOT NULL, tokens BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS lab_ai_cursors (
    group_id VARCHAR(128) PRIMARY KEY, last_seq BIGINT NOT NULL,
    FOREIGN KEY(group_id) REFERENCES lab_groups(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS lab_ai_jobs (
    id VARCHAR(64) PRIMARY KEY, group_id VARCHAR(128) NOT NULL, kind VARCHAR(16) NOT NULL,
    source_id VARCHAR(128) NOT NULL, payload LONGTEXT NOT NULL, state VARCHAR(16) NOT NULL, created_at VARCHAR(32) NOT NULL,
    FOREIGN KEY(group_id) REFERENCES lab_groups(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS lab_vectors (
    group_id VARCHAR(128) NOT NULL, resource_id VARCHAR(128) NOT NULL, version VARCHAR(128) NOT NULL,
    model_id VARCHAR(64) NOT NULL, part INT NOT NULL, fingerprint VARCHAR(64) NOT NULL, embedding LONGTEXT NOT NULL,
    PRIMARY KEY(group_id, resource_id, part),
    FOREIGN KEY(resource_id) REFERENCES lab_group_resources(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS lab_ai_suggestions (
    id VARCHAR(64) PRIMARY KEY, group_id VARCHAR(128) NOT NULL, state VARCHAR(16) NOT NULL,
    payload LONGTEXT NOT NULL, created_at VARCHAR(32) NOT NULL,
    FOREIGN KEY(group_id) REFERENCES lab_groups(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS lab_memory_events (
    id VARCHAR(64) PRIMARY KEY, group_id VARCHAR(128) NOT NULL, resource_id VARCHAR(128) NOT NULL,
    version VARCHAR(128) NOT NULL, kind VARCHAR(32) NOT NULL, happened_at VARCHAR(32) NOT NULL,
    related_id VARCHAR(128), related_version VARCHAR(128), evidence_json LONGTEXT NOT NULL,
    FOREIGN KEY(resource_id) REFERENCES lab_group_resources(id) ON DELETE CASCADE
  )`,
]
