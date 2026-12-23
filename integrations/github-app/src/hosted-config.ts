import { createPrivateKey, createPublicKey } from "node:crypto";
export type HostedProcessRole = "webhook-api" | "worker" | "outbox" | "migration";

export interface HostedProcessConfig {
  role: HostedProcessRole;
  databaseUrl: string;
  installationId?: number;
  workerId?: string;
  apiBaseUrl?: string;
  runnerImage?: string;
  grantPublicKeys?: Readonly<Record<string, string>>;
  githubAppId?: number;
}

export class HostedConfigurationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "HostedConfigurationError";
    this.code = code;
  }
}

/**
 * Validate host-provided configuration before a hosted process starts.
 * The returned object retains DATABASE_URL for pool construction. Treat the
 * entire object as secret-bearing: never serialize it or write it to logs.
 * App private keys, webhook secrets and worker HMAC secrets are validated but
 * deliberately not copied into the returned object.
 */
export function validateHostedProcessConfig(
  role: HostedProcessRole,
  env: Readonly<Record<string, string | undefined>>
): HostedProcessConfig {
  if (!["webhook-api", "worker", "outbox", "migration"].includes(role)) {
    throw new HostedConfigurationError("HOSTED_ROLE_INVALID", "Unsupported hosted process role.");
  }

  const databaseUrl = required(env, "DATABASE_URL");
  let database: URL;
  try { database = new URL(databaseUrl); } catch {
    throw new HostedConfigurationError("HOSTED_DATABASE_URL_INVALID", "DATABASE_URL must be a valid PostgreSQL URL.");
  }
  if (!["postgres:", "postgresql:"].includes(database.protocol) ||
      !database.hostname || !database.pathname || database.pathname === "/") {
    throw new HostedConfigurationError("HOSTED_DATABASE_URL_INVALID", "DATABASE_URL must identify a PostgreSQL database.");
  }
  const sslModes = database.searchParams.getAll("sslmode");
  if (sslModes.length !== 1 || !["verify-ca", "verify-full"].includes(sslModes[0] ?? "")) {
    throw new HostedConfigurationError("HOSTED_DATABASE_TLS_REQUIRED", "DATABASE_URL must use sslmode=verify-ca or verify-full so the PostgreSQL server certificate is verified.");
  }

  const config: HostedProcessConfig = { role, databaseUrl };

  if (role === "webhook-api" || role === "outbox") {
    config.githubAppId = positiveInteger(required(env, "GITHUB_APP_ID"), "GITHUB_APP_ID");
    const privateKey = required(env, "GITHUB_APP_PRIVATE_KEY");
    try {
      const parsedPrivateKey = createPrivateKey(privateKey);
      if (parsedPrivateKey.asymmetricKeyType !== "rsa" ||
          (parsedPrivateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
        throw new Error("GitHub App keys must be RSA with at least 2048 bits.");
      }
    } catch {
      throw new HostedConfigurationError(
        "HOSTED_GITHUB_PRIVATE_KEY_INVALID",
        "GITHUB_APP_PRIVATE_KEY must be a valid RSA PEM private key with at least 2048 bits."
      );
    }
  }
  if (role === "webhook-api") {
    requireSecret(env, "GITHUB_WEBHOOK_SECRET", 32);
  }

  if (role === "worker" || role === "outbox") {
    config.installationId = positiveInteger(required(env, "UCI_INSTALLATION_ID"), "UCI_INSTALLATION_ID");
  }

  if (role === "worker") {
    const workerId = required(env, "UCI_WORKER_ID");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(workerId)) {
      throw new HostedConfigurationError("HOSTED_WORKER_ID_INVALID", "UCI_WORKER_ID has an invalid format.");
    }
    config.workerId = workerId;

    const apiBaseUrl = required(env, "UCI_API_BASE_URL");
    let api: URL;
    try { api = new URL(apiBaseUrl); } catch {
      throw new HostedConfigurationError("HOSTED_API_URL_INVALID", "UCI_API_BASE_URL must be a valid HTTPS origin.");
    }
    if (api.protocol !== "https:" || api.username || api.password ||
        api.pathname !== "/" || api.search || api.hash) {
      throw new HostedConfigurationError("HOSTED_API_URL_INVALID", "UCI_API_BASE_URL must be an HTTPS origin without credentials, path, query or fragment.");
    }
    config.apiBaseUrl = api.origin;

    requireSecret(env, "UCI_WORKER_HMAC_SECRET", 32);
    config.grantPublicKeys = parseGrantPublicKeys(required(env, "UCI_GRANT_PUBLIC_KEYS"));
    const runnerImage = required(env, "UCI_RUNNER_IMAGE");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(runnerImage)) {
      throw new HostedConfigurationError("HOSTED_RUNNER_IMAGE_NOT_PINNED", "UCI_RUNNER_IMAGE must be an immutable OCI image reference pinned by SHA-256 digest.");
    }
    config.runnerImage = runnerImage;
  }

  return config;
}

function required(env: Readonly<Record<string, string | undefined>>, key: string): string {
  const value = env[key];
  if (typeof value !== "string" || value.trim() !== value || value.length === 0) {
    throw new HostedConfigurationError("HOSTED_CONFIG_REQUIRED", key + " is required and must not contain surrounding whitespace.");
  }
  return value;
}

function requireSecret(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  minimumLength: number
): void {
  const value = required(env, key);
  if (Buffer.byteLength(value, "utf8") < minimumLength) {
    throw new HostedConfigurationError("HOSTED_SECRET_TOO_SHORT", key + " does not meet the minimum secret length.");
  }
}

function positiveInteger(value: string, key: string): number {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new HostedConfigurationError("HOSTED_INTEGER_INVALID", key + " must be a positive integer.");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new HostedConfigurationError("HOSTED_INTEGER_INVALID", key + " exceeds the safe integer range.");
  }
  return parsed;
}

function parseGrantPublicKeys(value: string): Readonly<Record<string, string>> {
  // Bound parsing work before JSON.parse; the key ring is deployment config,
  // not an unbounded request payload.
  if (Buffer.byteLength(value, "utf8") > 256 * 1024) {
    throw new HostedConfigurationError("HOSTED_GRANT_KEYS_INVALID", "UCI_GRANT_PUBLIC_KEYS exceeds the 256 KiB configuration limit.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch {
    throw new HostedConfigurationError("HOSTED_GRANT_KEYS_INVALID", "UCI_GRANT_PUBLIC_KEYS must be a JSON object of key IDs to PEM public keys.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HostedConfigurationError("HOSTED_GRANT_KEYS_INVALID", "UCI_GRANT_PUBLIC_KEYS must be a JSON object.");
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length < 1 || entries.length > 16) {
    throw new HostedConfigurationError("HOSTED_GRANT_KEYS_INVALID", "UCI_GRANT_PUBLIC_KEYS must contain between 1 and 16 keys.");
  }
  // A null-prototype map prevents special JSON property names from mutating
  // the keyring object's prototype or shadowing inherited object methods.
  const result = Object.create(null) as Record<string, string>;
  for (const [keyId, publicKey] of entries) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId) ||
        Object.prototype.hasOwnProperty.call(Object.prototype, keyId) ||
        typeof publicKey !== "string" ||
        !publicKey.startsWith("-----BEGIN PUBLIC KEY-----") ||
        !publicKey.includes("-----END PUBLIC KEY-----") ||
        publicKey.length > 16_384) {
      throw new HostedConfigurationError("HOSTED_GRANT_KEYS_INVALID", "UCI_GRANT_PUBLIC_KEYS contains an invalid key ID or PEM public key.");
    }
    try {
      if (createPublicKey(publicKey).asymmetricKeyType !== "ed25519") {
        throw new Error("unexpected key algorithm");
      }
    } catch {
      throw new HostedConfigurationError("HOSTED_GRANT_KEYS_INVALID", "Execution grant public keys must be valid Ed25519 PEM keys.");
    }
    result[keyId] = publicKey;
  }
  return Object.freeze(result);
}
