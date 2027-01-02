// Keep schedules and the last consumed trigger durable across service restarts.
// A single writer owns the queue, as with lab_ai_jobs.
export const automationTables = [
  `CREATE TABLE IF NOT EXISTS lab_automations (
    id VARCHAR(64) PRIMARY KEY, group_id VARCHAR(128) NOT NULL, owner_id VARCHAR(128) NOT NULL,
    config_json LONGTEXT NOT NULL, enabled INT NOT NULL, due_at VARCHAR(32) NOT NULL,
    last_fingerprint VARCHAR(64) NOT NULL, created_at VARCHAR(32) NOT NULL,
    FOREIGN KEY(group_id) REFERENCES lab_groups(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS lab_auto_runs (
    id VARCHAR(64) PRIMARY KEY, job_id VARCHAR(64) NOT NULL, reason VARCHAR(24) NOT NULL,
    state VARCHAR(24) NOT NULL, result_json LONGTEXT NOT NULL, created_at VARCHAR(32) NOT NULL, updated_at VARCHAR(32) NOT NULL,
    FOREIGN KEY(job_id) REFERENCES lab_automations(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS lab_auto_usage (
    day_id VARCHAR(10) PRIMARY KEY, attempts INT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS lab_auto_audit (
    id VARCHAR(64) PRIMARY KEY, job_id VARCHAR(64) NOT NULL, run_id VARCHAR(64) NOT NULL,
    actor_id VARCHAR(128) NOT NULL, action_name VARCHAR(32) NOT NULL, created_at VARCHAR(32) NOT NULL
  )`,
]
export const automationIndexes = {
  lab_automations: 'lab_auto_due(enabled,due_at)',
  lab_auto_runs: 'lab_auto_history(job_id,state,created_at)',
  lab_auto_audit: 'lab_auto_log(created_at)',
}
