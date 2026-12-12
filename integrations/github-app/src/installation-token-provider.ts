export interface InstallationTokenGrant {
  token: string;
  expiresAt: string;
}

export type InstallationTokenMinter = (
  installationId: number
) => Promise<InstallationTokenGrant>;

export interface InstallationTokenProviderOptions {
  /** Refresh before expiry to avoid handing nearly-expired credentials to callers. */
  refreshSkewMs?: number;
  now?: () => number;
}

interface CachedToken {
  token: string;
  expiresAtMs: number;
}

/** Raised when a token mint completes after its installation credential was invalidated. */
export class InstallationTokenInvalidatedError extends Error {
  constructor() {
    super("Installation token mint was invalidated before completion");
    this.name = "InstallationTokenInvalidatedError";
  }
}

/**
 * Caches short-lived installation tokens in memory only.
 *
 * The host supplies the minter (for example, an Octokit auth strategy backed
 * by an App private key from a secret manager). This class never reads files,
 * environment variables, persists credentials, or logs token material.
 */
export class InstallationTokenProvider {
  private readonly cache = new Map<number, CachedToken>();
  private readonly inFlight = new Map<number, Promise<string>>();
  private readonly generations = new Map<number, number>();
  private generation = 0;
  private readonly now: () => number;
  private readonly refreshSkewMs: number;

  constructor(
    private readonly mint: InstallationTokenMinter,
    options: InstallationTokenProviderOptions = {}
  ) {
    this.now = options.now ?? Date.now;
    this.refreshSkewMs = options.refreshSkewMs ?? 60_000;
    if (!Number.isFinite(this.refreshSkewMs) || this.refreshSkewMs < 0) {
      throw new TypeError("refreshSkewMs must be a non-negative finite number");
    }
  }

  async getToken(installationId: number): Promise<string> {
    assertInstallationId(installationId);
    const cached = this.cache.get(installationId);
    if (cached && cached.expiresAtMs - this.now() > this.refreshSkewMs) {
      return cached.token;
    }

    const pending = this.inFlight.get(installationId);
    if (pending) return pending;

    const request = this.mintAndCache(installationId);
    this.inFlight.set(installationId, request);
    try {
      return await request;
    } finally {
      if (this.inFlight.get(installationId) === request) {
        this.inFlight.delete(installationId);
      }
    }
  }

  /** Drop one installation's cached credential and fence off pending mint operations. */
  invalidate(installationId: number): void {
    assertInstallationId(installationId);
    this.cache.delete(installationId);
    this.inFlight.delete(installationId);
    this.generations.set(installationId, (this.generations.get(installationId) ?? 0) + 1);
  }

  /** Clear in-memory credentials and fence off all pending mint operations. */
  clear(): void {
    this.cache.clear();
    this.inFlight.clear();
    this.generation += 1;
  }

  private async mintAndCache(installationId: number): Promise<string> {
    const globalGeneration = this.generation;
    const installationGeneration = this.generations.get(installationId) ?? 0;
    const grant = await this.mint(installationId);
    if (!grant || typeof grant.token !== "string" ||
        !grant.token || grant.token.trim() !== grant.token ||
        /[\\r\\n\\t ]/.test(grant.token)) {
      throw new TypeError("Installation token minter returned an invalid token");
    }
    if (typeof grant.expiresAt !== "string") {
      throw new TypeError("Installation token minter returned an invalid expiry");
    }
    const expiresAtMs = Date.parse(grant.expiresAt);
    if (!Number.isFinite(expiresAtMs) ||
        expiresAtMs - this.now() <= this.refreshSkewMs) {
      throw new TypeError("Installation token is expired or too close to expiry");
    }

    // Invalidation is a fencing boundary: a caller waiting on an old mint
    // must not receive the credential after a 401 or host shutdown.
    if (globalGeneration !== this.generation ||
        installationGeneration !== (this.generations.get(installationId) ?? 0)) {
      throw new InstallationTokenInvalidatedError();
    }

    this.cache.set(installationId, { token: grant.token, expiresAtMs });
    return grant.token;
  }
}

function assertInstallationId(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("installationId must be a positive safe integer");
  }
}
