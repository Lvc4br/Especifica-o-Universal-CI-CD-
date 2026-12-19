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


test("PostgreSQL migration runner applies once under advisory lock and records checksums", async () => {
  const { applyPostgresMigrations } = await import("../dist/postgres-store.js");
  const records = [];
  const statements = [];
  let releases = 0;
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          statements.push(sql);
          if (sql.startsWith("SELECT version, name, checksum")) return { rows: [...records], rowCount: records.length };
          if (sql.startsWith("INSERT INTO uci_cd_schema_migrations")) {
            records.push({ version: values[0], name: values[1], checksum: values[2] });
          }
          return { rows: [], rowCount: 0 };
        },
        release() { releases += 1; }
      };
    }
  };
  const migrations = [
    { version: 2, name: "second_step", sql: "CREATE TABLE second_step (id INTEGER);" },
    { version: 1, name: "first_step", sql: "CREATE TABLE first_step (id INTEGER);" }
  ];

  const first = await applyPostgresMigrations(pool, migrations);
  assert.deepEqual(first, { applied: [1, 2], alreadyApplied: [] });
  const second = await applyPostgresMigrations(pool, migrations);
  assert.deepEqual(second, { applied: [], alreadyApplied: [1, 2] });
  assert.equal(records.length, 2);
  assert.equal(releases, 2);
  assert.equal(statements.filter(sql => sql.startsWith("SELECT pg_advisory_lock")).length, 2);
  assert.equal(statements.filter(sql => sql.startsWith("SELECT pg_advisory_unlock")).length, 2);
  assert.equal(statements.filter(sql => sql.startsWith("CREATE TABLE first_step")).length, 1);
  assert.equal(statements.filter(sql => sql.startsWith("CREATE TABLE second_step")).length, 1);
});

test("PostgreSQL migration runner fails closed on checksum drift and releases its lock", async () => {
  const { applyPostgresMigrations } = await import("../dist/postgres-store.js");
  const statements = [];
  let releases = 0;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql.startsWith("SELECT version, name, checksum")) {
            return { rows: [{ version: 1, name: "initial", checksum: "0".repeat(64) }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() { releases += 1; }
      };
    }
  };
  await assert.rejects(
    applyPostgresMigrations(pool, [{ version: 1, name: "initial", sql: "SELECT 1;" }]),
    /unknown or modified migration/
  );
  assert.equal(statements.some(sql => sql.startsWith("SELECT pg_advisory_unlock")), true);
  assert.equal(releases, 1);
  assert.equal(statements.includes("SELECT 1;"), false);
});

test("PostgreSQL migration runner rejects an empty migration set before connecting", async () => {
  const { applyPostgresMigrations } = await import("../dist/postgres-store.js");
  let connects = 0;
  const pool = { async connect() { connects += 1; throw new Error("must not connect"); } };
  await assert.rejects(
    applyPostgresMigrations(pool, []),
    /non-empty migration list/
  );
  assert.equal(connects, 0);
});

test("PostgreSQL migration runner rejects duplicate or malformed migrations before connecting", async () => {
  const { applyPostgresMigrations } = await import("../dist/postgres-store.js");
  let connects = 0;
  const pool = { async connect() { connects += 1; throw new Error("must not connect"); } };
  await assert.rejects(
    applyPostgresMigrations(pool, [
      { version: 1, name: "same", sql: "SELECT 1;" },
      { version: 1, name: "other", sql: "SELECT 2;" }
    ]),
    /invalid or duplicate/
  );
  assert.equal(connects, 0);
});


test("PostgreSQL migration runner rejects gaps in the reviewed migration sequence", async () => {
  const { applyPostgresMigrations } = await import("../dist/postgres-store.js");
  let connects = 0;
  const pool = { async connect() { connects += 1; throw new Error("must not connect"); } };
  await assert.rejects(
    applyPostgresMigrations(pool, [
      { version: 1, name: "initial", sql: "SELECT 1;" },
      { version: 3, name: "third", sql: "SELECT 3;" }
    ]),
    /contiguous and start at 1/
  );
  assert.equal(connects, 0);
});


test("PostgreSQL migration runner rejects gaps in the database migration ledger", async () => {
  const { applyPostgresMigrations } = await import("../dist/postgres-store.js");
  let released = false;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          if (sql.startsWith("SELECT version, name, checksum")) {
            return {
              rows: [
                { version: 1, name: "initial", checksum: "0".repeat(64) },
                { version: 3, name: "third", checksum: "0".repeat(64) }
              ],
              rowCount: 2
            };
          }
          return { rows: [], rowCount: 0 };
        },
        release() { released = true; }
      };
    }
  };
  await assert.rejects(
    applyPostgresMigrations(pool, [
      { version: 1, name: "initial", sql: "SELECT 1;" },
      { version: 2, name: "second", sql: "SELECT 2;" },
      { version: 3, name: "third", sql: "SELECT 3;" }
    ]),
    /not contiguous from version 1/
  );
  assert.equal(released, true);
});

test("PostgreSQL migration loader reads the complete contiguous release set", async () => {
  const { loadPostgresMigrations } = await import("../dist/postgres-migration-loader.js");
  const migrations = await loadPostgresMigrations();
  assert.equal(migrations.length, 13);
  assert.deepEqual(migrations.map(item => item.version), Array.from({ length: 13 }, (_, index) => index + 1));
  assert.equal(migrations[0].name, "orchestration");
  assert.equal(migrations[12].name, "job_cancelled_check_run_outbox");
  assert.ok(migrations.every(item => typeof item.sql === "string" && item.sql.trim().length > 0));
});

test("PostgreSQL migration readiness requires the exact reviewed ledger and releases its shared lock", async () => {
  const { verifyPostgresMigrationState } = await import("../dist/postgres-migration-readiness.js");
  const { createHash } = require("node:crypto");
  const migrations = [
    { version: 1, name: "initial", sql: "CREATE TABLE initial (id INTEGER);" },
    { version: 2, name: "second", sql: "CREATE TABLE second (id INTEGER);" }
  ];
  const rows = migrations.map(item => ({
    version: item.version,
    name: item.name,
    checksum: createHash("sha256").update(item.sql, "utf8").digest("hex")
  }));
  const statements = [];
  let releases = 0;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql.startsWith("SELECT version, name, checksum")) return { rows, rowCount: rows.length };
          return { rows: [], rowCount: 0 };
        },
        release() { releases += 1; }
      };
    }
  };
  assert.deepEqual(await verifyPostgresMigrationState(pool, migrations), {
    appliedVersion: 2,
    migrationCount: 2
  });
  assert.equal(statements.some(sql => sql.includes("pg_advisory_lock_shared")), true);
  assert.equal(statements.some(sql => sql.includes("pg_advisory_unlock_shared")), true);
  assert.equal(releases, 1);
});

test("PostgreSQL migration readiness fails closed on missing or modified migration history", async () => {
  const { verifyPostgresMigrationState } = await import("../dist/postgres-migration-readiness.js");
  const migration = { version: 1, name: "initial", sql: "SELECT 1;" };
  const pool = {
    async connect() {
      return {
        async query(sql) {
          if (sql.startsWith("SELECT version, name, checksum")) {
            return { rows: [{ version: 1, name: "initial", checksum: "0".repeat(64) }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  await assert.rejects(
    verifyPostgresMigrationState(pool, [migration]),
    error => error.code === "MIGRATION_HISTORY_MISMATCH"
  );
});

test("compiled release layout loads SQL migrations from the sibling migrations directory", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { pathToFileURL } = require("node:url");
  const packageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uci-github-app-release-"));
  const stagedDist = path.join(packageRoot, "dist");
  const stagedMigrations = path.join(packageRoot, "migrations");

  try {
    fs.cpSync(path.join(__dirname, "..", "dist"), stagedDist, { recursive: true });
    fs.cpSync(path.join(__dirname, "..", "migrations"), stagedMigrations, { recursive: true });

    const stagedLoaderUrl = pathToFileURL(path.join(stagedDist, "postgres-migration-loader.js")).href;
    const { loadPostgresMigrations } = await import(stagedLoaderUrl);
    const migrations = await loadPostgresMigrations();

    assert.equal(migrations.length, 13);
    assert.deepEqual(
      migrations.map(item => item.version),
      Array.from({ length: 13 }, (_, index) => index + 1)
    );
    assert.ok(migrations.every(item => item.sql.trim().length > 0));
  } finally {
    fs.rmSync(packageRoot, { recursive: true, force: true });
  }
});

test("compiled GitHub App package resolves its shared contracts dependency from a staged release tree", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const { pathToFileURL } = require("node:url");
  const root = path.resolve(__dirname, "..", "..", "..");
  const packageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uci-github-app-runtime-"));
  const appRoot = path.join(packageRoot, "integrations", "github-app");
  const contractsRoot = path.join(packageRoot, "shared", "contracts");

  try {
    fs.mkdirSync(path.join(appRoot, "node_modules", "@universal-cicd"), { recursive: true });
    fs.cpSync(path.join(__dirname, "..", "dist"), path.join(appRoot, "dist"), { recursive: true });
    fs.cpSync(path.join(__dirname, "..", "migrations"), path.join(appRoot, "migrations"), { recursive: true });
    fs.copyFileSync(
      path.join(__dirname, "..", "package.json"),
      path.join(appRoot, "package.json")
    );
    fs.mkdirSync(contractsRoot, { recursive: true });
    fs.cpSync(path.join(root, "shared", "contracts", "dist"), path.join(contractsRoot, "dist"), { recursive: true });
    fs.copyFileSync(
      path.join(root, "shared", "contracts", "package.json"),
      path.join(contractsRoot, "package.json")
    );
    fs.cpSync(
      contractsRoot,
      path.join(appRoot, "node_modules", "@universal-cicd", "contracts"),
      { recursive: true }
    );

    const stagedEntry = pathToFileURL(path.join(appRoot, "dist", "index.js")).href;
    const stagedLoader = pathToFileURL(path.join(appRoot, "dist", "postgres-migration-loader.js")).href;
    const runtime = await import(stagedEntry);
    const { loadPostgresMigrations } = await import(stagedLoader);

    assert.equal(typeof runtime.runHostedPostgresMigrationJob, "function");
    assert.equal(typeof runtime.runHostedProbotWebhookProcess, "function");
    assert.equal(typeof runtime.runHostedPostgresSandboxWorkerHost, "function");
    assert.equal((await loadPostgresMigrations()).length, 13);
  } finally {
    fs.rmSync(packageRoot, { recursive: true, force: true });
  }
});


test("runtime staging creates an isolated npm workspace with compiled app, contracts and migrations", () => {
  const { spawnSync } = require("node:child_process");
  const os = require("node:os");
  const root = path.resolve(__dirname, "..", "..", "..");
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "uci-runtime-stage-test-"));
  const output = path.join(parent, "runtime");
  try {
    const result = spawnSync(process.execPath, [
      path.join(root, "scripts", "package-github-app-runtime.mjs"), "--output", output
    ], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const manifest = JSON.parse(fs.readFileSync(path.join(output, "package.json"), "utf8"));
    assert.deepEqual(manifest.workspaces, ["packages/contracts", "packages/github-app"]);
    const appRoot = path.join(output, "packages", "github-app");
    const contractsRoot = path.join(output, "packages", "contracts");
    const appManifest = JSON.parse(fs.readFileSync(path.join(appRoot, "package.json"), "utf8"));
    const contractsManifest = JSON.parse(fs.readFileSync(path.join(contractsRoot, "package.json"), "utf8"));
    assert.equal(appManifest.dependencies["@universal-cicd/contracts"], contractsManifest.version);
    assert.equal(appManifest.dependencies.probot, "^14.3.7");
    assert.equal(appManifest.devDependencies, undefined);
    assert.equal(fs.existsSync(path.join(appRoot, "dist", "index.js")), true);
    assert.equal(fs.existsSync(path.join(contractsRoot, "dist", "index.js")), true);
    assert.equal(fs.existsSync(path.join(appRoot, "migrations", "013_job_cancelled_check_run_outbox.sql")), true);
    assert.equal(fs.existsSync(path.join(appRoot, "HOSTED_DEPLOYMENT.md")), true);
    assert.equal(fs.existsSync(path.join(appRoot, "src")), false);
    assert.equal(fs.existsSync(path.join(output, "package-lock.json")), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("runtime staging refuses to write inside the source repository", () => {
  const { spawnSync } = require("node:child_process");
  const root = path.resolve(__dirname, "..", "..", "..");
  const result = spawnSync(process.execPath, [
    path.join(root, "scripts", "package-github-app-runtime.mjs"), "--output",
    path.join(root, ".runtime-package-test")
  ], { encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /outside the source repository/);
});


test("staged runtime installs production dependencies and imports the compiled GitHub App outside the monorepo", { timeout: 240_000 }, () => {
  const { spawnSync } = require("node:child_process");
  const os = require("node:os");
  const root = path.resolve(__dirname, "..", "..", "..");
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "uci-runtime-install-test-"));
  const output = path.join(parent, "runtime");

  try {
    const stage = spawnSync(process.execPath, [
      path.join(root, "scripts", "package-github-app-runtime.mjs"), "--output", output, "--lockfile"
    ], { encoding: "utf8", timeout: 210_000 });
    assert.equal(stage.status, 0, stage.stderr || stage.stdout);

    const install = spawnSync("npm", [
      "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"
    ], { cwd: output, encoding: "utf8", timeout: 180_000 });
    assert.equal(install.status, 0, install.stderr || install.stdout);
    assert.equal(fs.existsSync(path.join(output, "package-lock.json")), true);
    const lockfile = JSON.parse(fs.readFileSync(path.join(output, "package-lock.json"), "utf8"));
    assert.ok(lockfile.lockfileVersion >= 2);
    assert.ok(lockfile.packages["packages/github-app"]);
    assert.ok(lockfile.packages["packages/contracts"]);

    const imported = spawnSync(process.execPath, [
      "--input-type=module", "-e",
      "const app = await import('@universal-cicd/github-app'); if (typeof app.runHostedPostgresMigrationJob !== 'function' || typeof app.runHostedProbotWebhookProcess !== 'function' || typeof app.runHostedPostgresSandboxWorkerHost !== 'function') process.exit(9);"
    ], { cwd: output, encoding: "utf8", timeout: 30_000 });
    assert.equal(imported.status, 0, imported.stderr || imported.stdout);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});


test("runtime staging rejects output paths that resolve into the source repository through a symlink", {
  skip: process.platform === "win32"
}, () => {
  const { spawnSync } = require("node:child_process");
  const os = require("node:os");
  const root = path.resolve(__dirname, "..", "..", "..");
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "uci-runtime-symlink-test-"));
  const link = path.join(parent, "repository-link");
  const output = path.join(link, ".runtime-package-test");

  try {
    fs.symlinkSync(root, link, "dir");
    const result = spawnSync(process.execPath, [
      path.join(root, "scripts", "package-github-app-runtime.mjs"), "--output", output
    ], { encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /symbolic link|resolve outside the source repository/);
    assert.equal(fs.existsSync(path.join(root, ".runtime-package-test")), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
