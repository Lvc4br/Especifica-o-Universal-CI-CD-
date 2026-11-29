import { createHash, randomUUID } from "node:crypto";
import {
  validateExecutionRequest,
  validateApprovalGrant
} from "@universal-cicd/contracts";
import type {
  ApprovalGrant,
  ExecutionRequest
} from "@universal-cicd/contracts";

/**
 * Canonical JSON for security-sensitive request hashing.
 *
 * Accepts only JSON primitives, dense arrays and plain data objects.
 * Object keys are sorted; array order and exact string/number values are preserved.
 * Accessors, symbols, cycles, sparse arrays and non-JSON objects are rejected.
 */
export function canonicalizeExecutionValue(value: unknown): string {
  const ancestors = new Set<object>();

  const visit = (current: unknown): string => {
    if (current === null) return "null";
    if (typeof current === "string" || typeof current === "boolean") {
      return JSON.stringify(current);
    }
    if (typeof current === "number") {
      if (!Number.isFinite(current)) throw new TypeError("Canonical JSON does not support non-finite numbers.");
      return Object.is(current, -0) ? "0" : JSON.stringify(current);
    }
    if (typeof current !== "object") {
      throw new TypeError("Canonical JSON accepts only JSON-compatible values.");
    }

    if (ancestors.has(current)) throw new TypeError("Canonical JSON does not support circular references.");
    ancestors.add(current);
    try {
      if (Array.isArray(current)) {
        const ownKeys = Reflect.ownKeys(current);
        if (ownKeys.some(key => typeof key === "symbol" || (key !== "length" && !/^(0|[1-9]\d*)$/.test(String(key))))) {
          throw new TypeError("Canonical JSON arrays cannot contain custom properties or symbols.");
        }
        const values: string[] = [];
        for (let index = 0; index < current.length; index += 1) {
          if (!Object.prototype.hasOwnProperty.call(current, index)) {
            throw new TypeError("Canonical JSON does not support sparse arrays.");
          }
          const descriptor = Object.getOwnPropertyDescriptor(current, String(index));
          if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
            throw new TypeError("Canonical JSON does not support accessor properties.");
          }
          values.push(visit(descriptor.value));
        }
        return "[" + values.join(",") + "]";
      }

      const prototype = Object.getPrototypeOf(current);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError("Canonical JSON accepts only plain objects.");
      }
      const ownKeys = Reflect.ownKeys(current);
      if (ownKeys.some(key => typeof key === "symbol")) {
        throw new TypeError("Canonical JSON does not support symbol keys.");
      }
      const keys = (ownKeys as string[]).sort();
      const entries: string[] = [];
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
          throw new TypeError("Canonical JSON rejects accessor or non-enumerable properties; only enumerable data properties are accepted.");
        }
        entries.push(JSON.stringify(key) + ":" + visit(descriptor.value));
      }
      return "{" + entries.join(",") + "}";
    } finally {
      ancestors.delete(current);
    }
  };

  return visit(value);
}

export function createExecutionRequestDigest(request: ExecutionRequest): string {
  const validation = validateExecutionRequest(request);
  if (!validation.valid) {
    throw new TypeError("Cannot digest an invalid execution request: " + validation.issues.map(issue => issue.code).join(", "));
  }
  return createHash("sha256").update(canonicalizeExecutionValue(request), "utf8").digest("hex");
}

export interface ExplicitApprovalConfirmation {
  readonly confirmed: true;
  readonly source: "trusted-host-ui";
  /** Digest of the exact immutable preview shown to the user. */
  readonly requestDigest: string;
}

export interface GrantIssueOptions {
  readonly now?: number;
  readonly ttlMs?: number;
}

/**
 * In-memory, host-owned, one-use approval grants.
 *
 * This service does not execute processes and is not a sandbox. Callers must
 * evaluate host policy and display a contextual preview before issuing a grant.
 */
export class HostApprovalGrantStore {
  private readonly grants = new Map<string, ApprovalGrant>();

  issueAfterExplicitApproval(
    request: ExecutionRequest,
    confirmation: ExplicitApprovalConfirmation,
    options: GrantIssueOptions = {}
  ): ApprovalGrant {
    const requestDigest = createExecutionRequestDigest(request);
    if (!confirmation || confirmation.confirmed !== true || confirmation.source !== "trusted-host-ui") {
      throw new Error("A trusted-host explicit approval is required.");
    }
    if (confirmation.requestDigest !== requestDigest) {
      throw new Error("Approval does not match the current execution request.");
    }
    if (!request.action.includes("tool-execution") ||
        request.action.some(action => action !== "tool-execution" && action !== "read-only")) {
      throw new Error("Protocol v1 grants support only read-only metadata and tool execution.");
    }

    const now = options.now ?? Date.now();
    const ttlMs = options.ttlMs ?? 60_000;
    if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("Approval time must be a non-negative safe integer.");
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 300_000) {
      throw new RangeError("Grant lifetime must be between 1 ms and 5 minutes.");
    }

    const expiresAtMs = now + ttlMs;
    if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs > 8_640_000_000_000_000) {
      throw new RangeError("Grant expiry must remain within the supported timestamp range.");
    }
    const approvedAt = new Date(now).toISOString();
    const expiresAt = new Date(expiresAtMs).toISOString();
    if ([...this.grants.values()].some(existing => existing.requestDigest === requestDigest)) {
      throw new Error("An approval grant for this exact request is already pending.");
    }

    const grant: ApprovalGrant = Object.freeze({
      grantId: randomUUID(),
      protocolVersion: "1",
      requestDigest,
      workspaceIdentityDigest: request.workspace.identityDigest,
      adapterId: request.adapter.id,
      adapterVersion: request.adapter.version,
      action: Object.freeze([...request.action]) as unknown as ApprovalGrant["action"],
      policyRevision: request.policyRevision,
      approvedAt,
      expiresAt,
      usage: "single",
      issuer: "trusted-host"
    });

    const validation = validateApprovalGrant(grant);
    if (!validation.valid) {
      throw new Error("Host generated an invalid approval grant: " + validation.issues.map(issue => issue.code).join(", "));
    }
    this.grants.set(grant.grantId, grant);
    return grant;
  }

  /**
   * Synchronous consume is atomic with respect to the Extension Host event loop:
   * the grant is deleted before a caller can perform any side effect.
   */
  consume(grantId: string, request: ExecutionRequest, now = Date.now()): ApprovalGrant | undefined {
    if (typeof grantId !== "string" || !Number.isSafeInteger(now) || now < 0) return undefined;
    const grant = this.grants.get(grantId);
    if (!grant) return undefined;

    // A failed attempt never leaves a possibly stale capability available.
    this.grants.delete(grantId);

    const validation = validateApprovalGrant(grant);
    if (!validation.valid || Date.parse(grant.expiresAt) <= now) return undefined;

    let currentDigest: string;
    try {
      currentDigest = createExecutionRequestDigest(request);
    } catch {
      return undefined;
    }

    if (currentDigest !== grant.requestDigest ||
        request.workspace.identityDigest !== grant.workspaceIdentityDigest ||
        request.adapter.id !== grant.adapterId ||
        request.adapter.version !== grant.adapterVersion ||
        request.policyRevision !== grant.policyRevision ||
        request.action.length !== grant.action.length ||
        !request.action.every((action, index) => action === grant.action[index])) {
      return undefined;
    }

    return grant;
  }

  /**
   * Host-only lookup that keeps the grant identifier inside the grant store.
   * Exactly one pending grant must match the request digest.
   */
  consumeForRequest(request: ExecutionRequest, now = Date.now()): ApprovalGrant | undefined {
    if (!Number.isSafeInteger(now) || now < 0) return undefined;
    let digest: string;
    try { digest = createExecutionRequestDigest(request); } catch { return undefined; }
    const matches = [...this.grants.values()].filter(grant => grant.requestDigest === digest);
    if (matches.length !== 1) {
      for (const grant of matches) this.grants.delete(grant.grantId);
      return undefined;
    }
    return this.consume(matches[0].grantId, request, now);
  }

  revokeForRequest(request: ExecutionRequest): void {
    let digest: string;
    try { digest = createExecutionRequestDigest(request); } catch { return; }
    for (const [grantId, grant] of this.grants) {
      if (grant.requestDigest === digest) this.grants.delete(grantId);
    }
  }

  revokeAll(): void {
    this.grants.clear();
  }

  get pendingCount(): number {
    return this.grants.size;
  }
}

const FORBIDDEN_ENVIRONMENT_KEYS = new Set([
  "__PROTO__", "CONSTRUCTOR", "PROTOTYPE",
  "NODE_OPTIONS", "NODE_PATH",
  "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH",
  "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP",
  "RUBYOPT", "PERL5OPT",
  "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "MAVEN_OPTS", "GRADLE_OPTS",
  "BASH_ENV", "ENV", "SHELLOPTS", "COMSPEC", "PSMODULEPATH",
  "GIT_SSH_COMMAND", "GIT_ASKPASS", "GIT_CONFIG_PARAMETERS",
  "NPM_CONFIG_SCRIPT_SHELL", "NPM_CONFIG_USERCONFIG"
]);

/** Blocks secret-bearing and code-injection environment variables at every host boundary. */
export function isForbiddenExecutionEnvironmentKey(key: string): boolean {
  if (typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) return true;
  const normalized = key.toUpperCase();
  return FORBIDDEN_ENVIRONMENT_KEYS.has(normalized) ||
    /(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|AUTH|API[_-]?KEY|SESSION|BEARER|COOKIE|JWT|ACCESS[_-]?KEY|SIGNING[_-]?KEY)/i.test(normalized);
}
