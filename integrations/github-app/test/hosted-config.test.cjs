const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const {
  validateHostedProcessConfig,
  HostedConfigurationError
} = require("../dist/hosted-config.js");

const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).trim();
const grantPublicKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).trim();
const common = {
  DATABASE_URL: "postgresql://uci:secret@db.example.test/uci?sslmode=verify-full",
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: pem,
  GITHUB_WEBHOOK_SECRET: "w".repeat(40),
  UCI_INSTALLATION_ID: "9876",
  UCI_WORKER_ID: "worker-a",
  UCI_API_BASE_URL: "https://uci.example.test",
  UCI_WORKER_HMAC_SECRET: "h".repeat(40),
  UCI_GRANT_PUBLIC_KEYS: JSON.stringify({ "grant-2026": grantPublicKey }),
  UCI_RUNNER_IMAGE: "ghcr.io/example/uci-runner@sha256:" + "a".repeat(64)
};

function rejectsCode(fn, code) {
  assert.throws(fn, error => error instanceof HostedConfigurationError && error.code === code);
}

test("validates webhook API configuration without copying App credentials", () => {
  const config = validateHostedProcessConfig("webhook-api", common);
  assert.equal(config.githubAppId, 12345);
  assert.equal(config.role, "webhook-api");
  assert.equal(Object.hasOwn(config, "githubAppPrivateKey"), false);
  assert.equal(JSON.stringify(config).includes("GITHUB_WEBHOOK_SECRET"), false);
  assert.equal(Object.hasOwn(config, "GITHUB_WEBHOOK_SECRET"), false);
});

test("validates a worker with a digest-pinned runner and a single installation", () => {
  const config = validateHostedProcessConfig("worker", common);
  assert.equal(config.installationId, 9876);
  assert.equal(config.workerId, "worker-a");
  assert.deepEqual(Object.keys(config.grantPublicKeys), ["grant-2026"]);
  assert.equal(config.apiBaseUrl, "https://uci.example.test");
  assert.match(config.runnerImage, /@sha256:[a-f0-9]{64}$/);
  assert.equal(Object.hasOwn(config, "UCI_WORKER_HMAC_SECRET"), false);
});

test("validates the outbox process without requiring an unused webhook secret", () => {
  const { GITHUB_WEBHOOK_SECRET: _unused, ...outboxEnv } = common;
  const config = validateHostedProcessConfig("outbox", outboxEnv);
  assert.equal(config.installationId, 9876);
  assert.equal(config.githubAppId, 12345);
});

test("requires the webhook secret only for the webhook API role", () => {
  const { GITHUB_WEBHOOK_SECRET: _missing, ...apiEnv } = common;
  rejectsCode(() => validateHostedProcessConfig("webhook-api", apiEnv), "HOSTED_CONFIG_REQUIRED");
});

test("rejects PostgreSQL URLs without verified TLS mode, including encryption-only require", () => {
  for (const sslmode of [undefined, "require", "prefer", "disable"]) {
    const url = new URL(common.DATABASE_URL);
    if (sslmode === undefined) url.searchParams.delete("sslmode");
    else url.searchParams.set("sslmode", sslmode);
    rejectsCode(() => validateHostedProcessConfig("worker", {
      ...common,
      DATABASE_URL: url.toString()
    }), "HOSTED_DATABASE_TLS_REQUIRED");
  }
  for (const sslmode of ["verify-ca", "verify-full"]) {
    const url = new URL(common.DATABASE_URL);
    url.searchParams.set("sslmode", sslmode);
    assert.equal(validateHostedProcessConfig("worker", { ...common, DATABASE_URL: url.toString() }).role, "worker");
  }
  const duplicateModes = new URL(common.DATABASE_URL);
  duplicateModes.searchParams.append("sslmode", "disable");
  rejectsCode(() => validateHostedProcessConfig("worker", {
    ...common,
    DATABASE_URL: duplicateModes.toString()
  }), "HOSTED_DATABASE_TLS_REQUIRED");
});

test("rejects malformed IDs, weak secrets, non-HTTPS API origins and mutable runner tags", () => {
  rejectsCode(() => validateHostedProcessConfig("worker", { ...common, UCI_INSTALLATION_ID: "0" }), "HOSTED_INTEGER_INVALID");
  rejectsCode(() => validateHostedProcessConfig("worker", { ...common, UCI_WORKER_HMAC_SECRET: "short" }), "HOSTED_SECRET_TOO_SHORT");
  rejectsCode(() => validateHostedProcessConfig("worker", { ...common, UCI_GRANT_PUBLIC_KEYS: "[]" }), "HOSTED_GRANT_KEYS_INVALID");
  rejectsCode(() => validateHostedProcessConfig("worker", { ...common, UCI_GRANT_PUBLIC_KEYS: JSON.stringify({ key: "-----BEGIN PUBLIC KEY-----\\ninvalid\\n-----END PUBLIC KEY-----" }) }), "HOSTED_GRANT_KEYS_INVALID");
  rejectsCode(() => validateHostedProcessConfig("worker", { ...common, UCI_API_BASE_URL: "http://uci.example.test" }), "HOSTED_API_URL_INVALID");
  rejectsCode(() => validateHostedProcessConfig("worker", { ...common, UCI_RUNNER_IMAGE: "ghcr.io/example/uci-runner:latest" }), "HOSTED_RUNNER_IMAGE_NOT_PINNED");
});

test("rejects missing GitHub credentials, malformed PEM and non-RSA App keys", () => {
  rejectsCode(() => validateHostedProcessConfig("webhook-api", { ...common, GITHUB_WEBHOOK_SECRET: undefined }), "HOSTED_CONFIG_REQUIRED");
  rejectsCode(() => validateHostedProcessConfig("outbox", { ...common, GITHUB_APP_PRIVATE_KEY: "not-a-key" }), "HOSTED_GITHUB_PRIVATE_KEY_INVALID");
  const ed25519 = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).trim();
  rejectsCode(() => validateHostedProcessConfig("outbox", { ...common, GITHUB_APP_PRIVATE_KEY: ed25519 }), "HOSTED_GITHUB_PRIVATE_KEY_INVALID");
});

test("rejects prototype-sensitive execution grant key IDs", () => {
  for (const keyId of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    const keyRing = JSON.stringify({ [keyId]: grantPublicKey });
    rejectsCode(
      () => validateHostedProcessConfig("worker", { ...common, UCI_GRANT_PUBLIC_KEYS: keyRing }),
      "HOSTED_GRANT_KEYS_INVALID"
    );
  }
});

test("bounds the serialized execution grant public-key ring before parsing", () => {
  const oversized = "{\\"key\\":\\"" + "x".repeat(256 * 1024) + "\\"}";
  rejectsCode(
    () => validateHostedProcessConfig("worker", { ...common, UCI_GRANT_PUBLIC_KEYS: oversized }),
    "HOSTED_GRANT_KEYS_INVALID"
  );
});

test("rejects path-bearing or credential-bearing worker API URLs", () => {
  for (const UCI_API_BASE_URL of [
    "https://user:pass@uci.example.test",
    "https://uci.example.test/api",
    "https://uci.example.test?debug=1"
  ]) {
    rejectsCode(() => validateHostedProcessConfig("worker", { ...common, UCI_API_BASE_URL }), "HOSTED_API_URL_INVALID");
  }
});
