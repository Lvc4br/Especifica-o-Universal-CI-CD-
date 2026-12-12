import { CheckRunPublisher, type CheckRunTransport, type CheckRunPublicationAuthorizer } from "./check-run-publisher.js";
import { PostgresCheckRunPublicationStore } from "./check-run-publication-store.js";
import { PostgresCheckRunPublicationAuthorizer } from "./postgres-check-run-publication-authorizer.js";
import type { PgPoolLike } from "./postgres-store.js";

export interface PostgresCheckRunPublisherOptions {
  pool: PgPoolLike;
  transport: CheckRunTransport;
  /** Override only when the host has an equivalent independently reviewed durable authorizer. */
  authorizer?: CheckRunPublicationAuthorizer;
}

/** Compose the production PostgreSQL lock/store + durable authorization around an injected GitHub Checks transport. */
export function createPostgresCheckRunPublisher(
  options: PostgresCheckRunPublisherOptions
): CheckRunPublisher {
  if (!options || !options.pool || typeof options.pool.connect !== "function" ||
      !options.transport || typeof options.transport.create !== "function" ||
      typeof options.transport.findByExternalId !== "function" ||
      typeof options.transport.getById !== "function" ||
      typeof options.transport.update !== "function") {
    throw new TypeError("PostgreSQL pool and complete GitHub Checks transport are required");
  }
  return new CheckRunPublisher(
    options.transport,
    new PostgresCheckRunPublicationStore(options.pool),
    options.authorizer ?? new PostgresCheckRunPublicationAuthorizer(options.pool)
  );
}
