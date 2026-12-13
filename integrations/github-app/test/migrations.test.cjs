const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("GitHub App SQL migrations have unique, ordered numeric prefixes", () => {
  const directory = path.join(__dirname, "..", "migrations");
  const files = fs.readdirSync(directory).filter(name => name.endsWith(".sql"));
  const entries = files.map(name => {
    const match = /^(\d{3})_[a-z0-9_-]+\.sql$/.exec(name);
    assert.ok(match, "migration filename must use NNN_name.sql: " + name);
    return { name, version: Number(match[1]) };
  }).sort((a, b) => a.version - b.version);

  const versions = entries.map(entry => entry.version);
  assert.equal(new Set(versions).size, versions.length, "migration version prefixes must be unique");
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b));
});

test("lease-expiry Check Run outbox migration is durable and idempotent", () => {
  const file = path.join(__dirname, "..", "migrations", "006_check_run_outbox.sql");
  const sql = fs.readFileSync(file, "utf8");
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS uci_cd_check_run_outbox"));
  assert.ok(sql.includes("REFERENCES uci_cd_jobs(id)"));
  assert.ok(sql.includes("UNIQUE (job_id, event_type)"));
  assert.ok(sql.includes("delivered_at IS NULL"));
  assert.ok(sql.includes("attempts INTEGER NOT NULL DEFAULT 0"));
});

test("outbox claim migration fences stale workers and permits abandoned-claim recovery", () => {
  const file = path.join(__dirname, "..", "migrations", "007_check_run_outbox_claim_fencing.sql");
  const sql = fs.readFileSync(file, "utf8");
  assert.ok(sql.includes("ADD COLUMN IF NOT EXISTS claim_token UUID"));
  assert.ok(sql.includes("ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ"));
  assert.ok(sql.includes("uci_cd_check_run_outbox_reclaim_idx"));
  assert.ok(sql.includes("WHERE delivered_at IS NULL"));
});

test("installation repository registry migration stores active trusted links", () => {
  const file = path.join(__dirname, "..", "migrations", "008_installation_repository_registry.sql");
  const sql = fs.readFileSync(file, "utf8");
  assert.ok(sql.includes("uci_cd_installation_repositories"));
  assert.ok(sql.includes("PRIMARY KEY (installation_id, repository_id)"));
  assert.ok(sql.includes("repository_full_name"));
  assert.ok(sql.includes("WHERE active = TRUE"));
});

test("installation repository registry migration enforces durable installation and repository identity", () => {
  const file = path.join(__dirname, "..", "migrations", "008_installation_repository_registry.sql");
  const sql = fs.readFileSync(file, "utf8");
  assert.ok(sql.includes("installation_id BIGINT NOT NULL"));
  assert.ok(sql.includes("repository_id BIGINT NOT NULL"));
  assert.ok(sql.includes("CHECK (repository_full_name"));
  assert.ok(sql.includes("PRIMARY KEY (installation_id, repository_id)"));
});


test("installation-scoped worker dispatch has a matching active-link index", () => {
  const file = path.join(__dirname, "..", "migrations", "009_installation_worker_dispatch_index.sql");
  const sql = fs.readFileSync(file, "utf8");
  assert.ok(sql.includes("uci_cd_installation_repositories_worker_dispatch_idx"));
  assert.ok(sql.includes("(installation_id, lower(repository_full_name))"));
  assert.ok(sql.includes("WHERE active = TRUE"));
});
