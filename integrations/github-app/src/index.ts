import type { Probot } from "probot";

/**
 * Probot entry point.
 *
 * This first milestone deliberately observes repository events only.
 * It does not create check runs, dispatch workflows, comment on PRs,
 * or trigger deployments until the engine-to-GitHub contract and
 * permission model have been reviewed.
 */
export default (app: Probot): void => {
  app.on("pull_request.opened", async (context) => {
    context.log.info(
      {
        repository: context.payload.repository.full_name,
        pullRequest: context.payload.pull_request.number,
        headSha: context.payload.pull_request.head.sha
      },
      "Universal CI/CD received pull_request.opened"
    );
  });

  app.on("pull_request.synchronize", async (context) => {
    context.log.info(
      {
        repository: context.payload.repository.full_name,
        pullRequest: context.payload.pull_request.number,
        headSha: context.payload.pull_request.head.sha
      },
      "Universal CI/CD received pull_request.synchronize"
    );
  });

  app.on("installation.created", async (context) => {
    context.log.info(
      { installationId: context.payload.installation.id },
      "Universal CI/CD installation created"
    );
  });
};

export { GitHubCheckRunHttpTransport } from "./github-check-run-http-transport.js";
export { CheckRunPublisher } from "./check-run-publisher.js";
export type { CheckRunTransport, CheckRunPublicationStore, CheckRunPublicationAuthorizer, PublishCheckRunInput, RemoteCheckRun } from "./check-run-publisher.js";
export { PostgresCheckRunPublicationStore } from "./check-run-publication-store.js";
export { createPostgresCheckRunPublisher } from "./postgres-check-run-publisher.js";
export type { PostgresCheckRunPublisherOptions } from "./postgres-check-run-publisher.js";

export { InstallationTokenProvider, InstallationTokenInvalidatedError } from "./installation-token-provider.js";
export type {
  InstallationTokenGrant,
  InstallationTokenMinter,
  InstallationTokenProviderOptions
} from "./installation-token-provider.js";

export { verifyGitHubWebhook } from "./github-webhook-signature.js";
export type { VerifiedGitHubWebhook } from "./github-webhook-signature.js";

export { ingestGitHubWebhook } from "./github-webhook-ingress.js";
export type { GitHubWebhookIngressInput, GitHubWebhookIngressResult } from "./github-webhook-ingress.js";

export { ingestProbotVerifiedWebhook } from "./probot-webhook-ingress.js";
export type { ProbotIngressOptions, ProbotIngressResult, ProbotVerifiedWebhook } from "./probot-webhook-ingress.js";

export { createGitHubApp, createPostgresGitHubApp, registerGitHubAppHandlers } from "./probot-runtime.js";
export type { GitHubAppHandlerDependencies, PostgresGitHubAppDependencies } from "./probot-runtime.js";

export { createInstallationChecksApi } from "./installation-checks-api.js";
export { createProbotInstallationTokenMinter, createProbotInstallationChecksClientFactory, createProbotPostgresInstallationCheckRunOutbox, runProbotPostgresInstallationCheckRunOutbox, createProbotPostgresQualityGateFinalizer } from "./probot-installation-auth.js";
export type { ProbotPostgresCheckRunOutboxOptions, RunProbotPostgresCheckRunOutboxOptions, ProbotPostgresQualityGateFinalizerOptions } from "./probot-installation-auth.js";
export type { InstallationChecksApiOptions, InstallationChecksClientFactory, InstallationTokenAccess } from "./installation-checks-api.js";

export { buildQualityGateCheckRunOutput } from "./quality-gate-check-run.js";
export { PostgresCheckRunPublicationAuthorizer } from "./postgres-check-run-publication-authorizer.js";
export { PostgresQualityGateResultReader, publishStoredQualityGateResult } from "./quality-gate-check-run-finalizer.js";
export type { StoredQualityGateResult, QualityGateResultReader, QualityGateCheckRunFinalizerOptions, QualityGateCheckRunFinalization } from "./quality-gate-check-run-finalizer.js";
export type { QualityGateCheckRunInput, CheckRunAnnotation } from "./quality-gate-check-run.js";

export { validateTrustedQualityGateArtifact } from "./quality-gate-artifact.js";
export type {
  TrustedQualityGateArtifact,
  QualityGateArtifactValidation
} from "./quality-gate-artifact.js";

export { authenticateWorkerRequest, verifyWorkerRequest, buildWorkerRequestCanonical, WorkerAuthenticationError } from "./worker-authentication.js";
export type {
  WorkerAuthenticationInput,
  WorkerAuthenticationOptions,
  WorkerCredentialProvider,
  WorkerNonceStore,
  VerifiedWorkerRequest
} from "./worker-authentication.js";

export { PostgresWorkerNonceStore } from "./postgres-worker-nonce-store.js";

export {
  acceptWorkerQualityGateArtifact,
  WorkerArtifactIngressError,
  WorkerArtifactAuthenticationError,
  WORKER_ARTIFACT_INGRESS_PATH
} from "./worker-artifact-ingress.js";
export type {
  WorkerArtifactIngressOptions,
  WorkerArtifactIngressStatus,
  WorkerCurrentHeadResolver
} from "./worker-artifact-ingress.js";

export { handleWorkerArtifactHttpRequest } from "./worker-artifact-http-adapter.js";

export { PostgresJobLeaseStore } from "./lease-store.js";
export type { JobLeaseStore, LeasedPipelineJob } from "./lease-store.js";

export { signWorkerArtifactRequest } from "./worker-artifact-client.js";
export type { SignWorkerArtifactRequestInput, SignedWorkerArtifactRequest } from "./worker-artifact-client.js";

export {
  issueExecutionGrant,
  verifyExecutionGrant,
  executionPolicyDigest,
  EXECUTION_GRANT_SCHEMA_VERSION,
  EXECUTION_GRANT_MIN_TTL_SECONDS,
  EXECUTION_GRANT_MAX_TTL_SECONDS,
  EXECUTION_CAPABILITIES
} from "./execution-grant.js";
export type {
  ExecutionGrantClaims,
  ExecutionGrantBinding,
  IssueExecutionGrantInput,
  VerifyExecutionGrantOptions,
  ExecutionGrantValidation,
  ExecutionCapability
} from "./execution-grant.js";

export {
  issueDurableExecutionGrant,
  consumeDurableExecutionGrant,
  revokeDurableExecutionGrant,
  PostgresExecutionGrantStore
} from "./execution-grant-service.js";
export type {
  DurableExecutionGrantRecord,
  ExecutionGrantPersistence,
  IssueDurableExecutionGrantInput,
  DurableExecutionGrantServiceOptions
} from "./execution-grant-service.js";

export { PostgresWorkerDispatcher } from "./worker-dispatcher.js";
export type { WorkerDispatchOptions, DispatchedWorkerJob } from "./worker-dispatcher.js";

export {
  renewWorkerHeartbeat,
  WORKER_HEARTBEAT_PATH
} from "./worker-heartbeat.js";
export type {
  WorkerHeartbeatInput,
  WorkerHeartbeatOptions,
  WorkerHeartbeatResult
} from "./worker-heartbeat.js";

export { handleWorkerHttpRequest } from "./worker-http-router.js";
export type { WorkerHttpRoutesOptions } from "./worker-http-router.js";

export { signWorkerHeartbeatRequest } from "./worker-heartbeat-client.js";

export { runWorkerHeartbeatLoop } from "./worker-runtime.js";

export { runLeasedWorkerTask } from "./leased-worker-task.js";

export { createDurableWorkerGrantConsumer } from "./worker-grant-consumer.js";

export { runWorkerService } from "./worker-service.js";
export type { WorkerServiceOptions, WorkerServiceResult, WorkerServiceDispatcher, WorkerJobOutcome } from "./worker-service.js";
export type { LeasedWorkerTaskOptions, LeasedWorkerTaskResult } from "./leased-worker-task.js";
export type {
  WorkerHeartbeatTransport,
  WorkerHeartbeatResponse,
  WorkerRuntimeClock,
  WorkerHeartbeatRuntimeOptions,
  WorkerHeartbeatLoopResult
} from "./worker-runtime.js";
export type {
  SignWorkerHeartbeatRequestInput,
  SignedWorkerHeartbeatRequest
} from "./worker-heartbeat-client.js";

export { runIsolatedWorkerJob } from "./isolated-runner.js";
export type {
  IsolatedRunnerProvider,
  IsolatedRunnerHandle,
  IsolatedRunnerRequest,
  IsolatedRunnerResult,
  IsolatedRunnerCapabilityOutput,
  RunnerResourceLimits,
  RunIsolatedWorkerJobOptions,
  IsolatedRunnerOutcome
} from "./isolated-runner.js";

export { VercelSandboxProvider } from "./vercel-sandbox-provider.js";
export type {
  VercelSandboxFile,
  VercelSandboxSession,
  VercelSandboxSdk,
  VercelSandboxCreateOptions,
  VercelSandboxProviderOptions
} from "./vercel-sandbox-provider.js";

export { createVercelSandboxSdkAdapter } from "./vercel-sandbox-sdk.js";
export type { VercelSandboxSdkApi, VercelSandboxSdkInstance } from "./vercel-sandbox-sdk.js";

export { GitHubTrustedSourceResolver } from "./github-trusted-source-resolver.js";
export type { GitHubTrustedSourceResolverOptions, GitHubApiFetch } from "./github-trusted-source-resolver.js";

export { createGitHubVercelSandboxProvider } from "./github-vercel-sandbox-provider.js";
export type { GitHubVercelSandboxProviderOptions } from "./github-vercel-sandbox-provider.js";

export { createVercelSandboxApprovedExecutor } from "./vercel-sandbox-approved-executor.js";
export type { VercelSandboxApprovedExecutorOptions } from "./vercel-sandbox-approved-executor.js";

export { WorkerHeartbeatTransportError } from "./worker-runtime.js";
export { createFetchWorkerHeartbeatTransport, createFetchWorkerArtifactTransport } from "./worker-http-client.js";
export type { WorkerHttpClientOptions, WorkerArtifactTransport } from "./worker-http-client.js";

export { runPostgresWorkerService } from "./postgres-worker-service.js";
export type { PostgresWorkerServiceOptions } from "./postgres-worker-service.js";

export { PostgresCheckRunOutbox } from "./postgres-check-run-outbox.js";
export type {
  CheckRunOutboxRecord,
  CheckRunOutboxPublicationContext,
  CheckRunOutboxContextResolver,
  PostgresCheckRunOutboxOptions,
  CheckRunOutboxBatchResult
} from "./postgres-check-run-outbox.js";

export { GitHubCheckRunOutboxContextResolver } from "./github-check-run-outbox-context.js";
export type {
  GitHubPullRequestLookupApi,
  InstallationPullRequestClientFactory,
  GitHubCheckRunOutboxContextResolverOptions
} from "./github-check-run-outbox-context.js";
export { createInstallationCheckRunOutbox, runInstallationCheckRunOutboxWorker, createPostgresInstallationCheckRunOutbox, runPostgresInstallationCheckRunOutboxWorker } from "./installation-check-run-outbox.js";
export type {
  InstallationCheckRunApiClient,
  InstallationCheckRunOutboxOptions,
  RunInstallationCheckRunOutboxOptions,
  PostgresInstallationCheckRunOutboxOptions,
  RunPostgresInstallationCheckRunOutboxOptions
} from "./installation-check-run-outbox.js";

export { PostgresInstallationRepositoryStore } from "./postgres-installation-repository-store.js";
export type { InstallationRepositoryLink } from "./postgres-installation-repository-store.js";
export type { InstallationRepositoryRegistry } from "./probot-runtime.js";

export { runCheckRunOutboxLoop } from "./check-run-outbox-runtime.js";
export type {
  CheckRunOutboxProcessor,
  CheckRunOutboxRuntimeOptions,
  CheckRunOutboxRuntimeResult
} from "./check-run-outbox-runtime.js";

export { applyPostgresMigrations } from "./postgres-store.js";
export type { PostgresMigration, PostgresMigrationResult } from "./postgres-store.js";
export { loadPostgresMigrations } from "./postgres-migration-loader.js";

export { validateHostedProcessConfig, HostedConfigurationError } from "./hosted-config.js";
export type { HostedProcessRole, HostedProcessConfig } from "./hosted-config.js";

export { createWorkerArtifactFinalizer, WorkerArtifactNotAcceptedError } from "./worker-artifact-finalizer.js";
export type { WorkerArtifactFinalizerOptions } from "./worker-artifact-finalizer.js";

export { runPostgresSandboxWorkerService } from "./postgres-sandbox-worker-service.js";
export type { PostgresSandboxWorkerServiceOptions } from "./postgres-sandbox-worker-service.js";

export { createTrustedQualityGateArtifactBuilder } from "./quality-gate-output-parser.js";
export type { CapabilityJsonEnvelope, TrustedQualityGateArtifactBuilderOptions } from "./quality-gate-output-parser.js";

export { runPostgresSandboxWorkerHost } from "./postgres-sandbox-worker-host.js";
export type { PostgresSandboxWorkerHostOptions, PostgresSandboxWorkerHostResult } from "./postgres-sandbox-worker-host.js";

export { verifyPostgresMigrationState, PostgresMigrationReadinessError } from "./postgres-migration-readiness.js";
export { createHostedPostgresPool } from "./hosted-postgres-pool.js";
export type { HostedPostgresPool, HostedPostgresPoolConfig, HostedPostgresPoolOptions, PostgresPoolDriver } from "./hosted-postgres-pool.js";
export { openHostedPostgresRuntime } from "./hosted-postgres-runtime.js";
export type { OpenHostedPostgresRuntimeOptions, HostedPostgresRuntime } from "./hosted-postgres-runtime.js";
export { runHostedPostgresProcess } from "./hosted-postgres-process.js";
export type { RunHostedPostgresProcessOptions } from "./hosted-postgres-process.js";

export { runHostedPostgresSandboxWorkerHost } from "./hosted-postgres-worker-host.js";
export type { RunHostedPostgresSandboxWorkerHostOptions } from "./hosted-postgres-worker-host.js";

export { runHostedProbotWebhookProcess } from "./hosted-probot-webhook-process.js";
export type { RunHostedProbotWebhookProcessOptions } from "./hosted-probot-webhook-process.js";

export { runHostedPostgresMigrationJob } from "./hosted-postgres-migration-job.js";
export type { RunHostedPostgresMigrationJobOptions } from "./hosted-postgres-migration-job.js";

export { runWithProcessSignals } from "./hosted-process-signals.js";
export type { HostedProcessSignal, ProcessSignalSource, RunWithProcessSignalsOptions } from "./hosted-process-signals.js";

export { runHostedProbotHttpServer } from "./hosted-probot-http-server.js";
export type { RunHostedProbotHttpServerOptions, HostedProbotHttpServerAddress } from "./hosted-probot-http-server.js";

export { runHostedProbotWebhookHttpProcess } from "./hosted-probot-webhook-http-process.js";
export type { RunHostedProbotWebhookHttpProcessOptions } from "./hosted-probot-webhook-http-process.js";

export { runHostedPostgresSandboxWorkerProcess } from "./hosted-postgres-worker-process.js";
export type { RunHostedPostgresSandboxWorkerProcessOptions } from "./hosted-postgres-worker-process.js";

export { runHostedWorkerHealthServer } from "./hosted-worker-health-server.js";
export type { RunHostedWorkerHealthServerOptions, HostedWorkerHealthAddress } from "./hosted-worker-health-server.js";
