const test = require("node:test");
const assert = require("node:assert/strict");
const modulePromise = import("../dist/postgres-installation-repository-store.js");

function harness(options = {}) {
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          if (sql.includes("SELECT TRUE AS authorized")) return {
            rows: options.authorized === false ? [] : [{ authorized: true }],
            rowCount: options.authorized === false ? 0 : 1
          };
          if (sql.includes("SELECT installation_id")) return {
            rows: options.rows ?? [{ installation_id: "11" }], rowCount: (options.rows ?? [{ installation_id: "11" }]).length
          };
          return { rows: [], rowCount: 1 };
        },
        release() { calls.push({ sql: "RELEASE", values: [] }); }
      };
    }
  };
  return { pool, calls };
}

test("activates trusted repository/install links with an upsert", async () => {
  const { PostgresInstallationRepositoryStore } = await modulePromise;
  const h = harness();
  const store = new PostgresInstallationRepositoryStore(h.pool);
  await store.activate({
    installationId: 11, repositoryId: 22, repositoryFullName: "owner/repo",
    updatedAt: "2026-12-12T12:00:00.000Z"
  });
  assert.match(h.calls[0].sql, /INSERT INTO uci_cd_installation_repositories/);
  assert.match(h.calls[0].sql, /ON CONFLICT \(installation_id, repository_id\) DO UPDATE/);
  assert.deepEqual(h.calls[0].values, [11, 22, "owner/repo", "2026-12-12T12:00:00.000Z"]);
});

test("deactivates one or all repositories for an installation", async () => {
  const { PostgresInstallationRepositoryStore } = await modulePromise;
  const h = harness();
  const store = new PostgresInstallationRepositoryStore(h.pool);
  await store.deactivate(11, [22, 23], "2026-12-12T12:00:00.000Z");
  await store.deactivate(11, undefined, "2026-12-12T12:01:00.000Z");
  assert.match(h.calls[0].sql, /repository_id = ANY\(\$2::bigint\[\]\)/);
  assert.match(h.calls[0].sql, /UPDATE uci_cd_jobs AS job/);
  assert.match(h.calls[0].sql, /state = 'cancelled'/);
  assert.match(h.calls[0].sql, /RETURNING job\\.id/);
  assert.match(h.calls[0].sql, /INSERT INTO uci_cd_check_run_outbox/);
  assert.match(h.calls[0].sql, /SELECT id, 'job_cancelled', '\\{\\}'::jsonb/);
  assert.match(h.calls[0].sql, /ON CONFLICT \\(job_id, event_type\\) DO NOTHING/);
  assert.match(h.calls[0].sql, /UPDATE uci_cd_execution_grants AS execution_grant/);
  assert.match(h.calls[0].sql, /consumed_at IS NULL/);
  assert.deepEqual(h.calls[0].values, [11, [22, 23], "2026-12-12T12:00:00.000Z"]);
  assert.match(h.calls[2].sql, /installation_id = \$1 AND active = TRUE/);
});

test("resolves only one unambiguous active installation mapping", async () => {
  const { PostgresInstallationRepositoryStore } = await modulePromise;
  const unique = harness({ rows: [{ installation_id: "11" }] });
  assert.equal(await new PostgresInstallationRepositoryStore(unique.pool).resolveInstallationId("owner/repo"), 11);
  const ambiguous = harness({ rows: [{ installation_id: "11" }, { installation_id: "12" }] });
  assert.equal(await new PostgresInstallationRepositoryStore(ambiguous.pool).resolveInstallationId("owner/repo"), undefined);
  const missing = harness({ rows: [] });
  assert.equal(await new PostgresInstallationRepositoryStore(missing.pool).resolveInstallationId("owner/repo"), undefined);
});

test("rejects malformed identifiers and repository names", async () => {
  const { PostgresInstallationRepositoryStore } = await modulePromise;
  const h = harness();
  const store = new PostgresInstallationRepositoryStore(h.pool);
  await assert.rejects(() => store.activate({
    installationId: 0, repositoryId: 22, repositoryFullName: "owner/repo",
    updatedAt: "2026-12-12T12:00:00.000Z"
  }), /installationId/);
  await assert.rejects(() => store.resolveInstallationId("../repo"), /owner\/repository/);
  await assert.rejects(() => store.deactivate(11, [0]), /repositoryIds/);
});


test("authorizes PR ingress only for the exact active unambiguous installation/repository link", async () => {
  const { PostgresInstallationRepositoryStore } = await modulePromise;
  const active = harness();
  const store = new PostgresInstallationRepositoryStore(active.pool);
  assert.equal(await store.isActive({
    installationId: 11, repositoryId: 22, repositoryFullName: "owner/repo"
  }), true);
  assert.match(active.calls[0].sql, /selected\.installation_id = \$1/);
  assert.match(active.calls[0].sql, /selected\.repository_id = \$2/);
  assert.match(active.calls[0].sql, /COUNT\(\*\)/);
  assert.deepEqual(active.calls[0].values, [11, 22, "owner/repo"]);

  const inactive = harness({ authorized: false });
  assert.equal(await new PostgresInstallationRepositoryStore(inactive.pool).isActive({
    installationId: 11, repositoryId: 22, repositoryFullName: "owner/repo"
  }), false);
});
