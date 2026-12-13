import { createHash } from "node:crypto";
import {
  evaluateQualityGate,
  validateQualityDiagnostic,
  type QualityDiagnostic,
  type QualityGatePolicy
} from "@universal-cicd/contracts";
import { executionPolicyDigest, type ExecutionCapability, type ExecutionGrantClaims } from "./execution-grant.js";
import type { DispatchedWorkerJob } from "./worker-dispatcher.js";
import type { WorkerJobOutcome } from "./worker-service.js";
import type { IsolatedRunnerOutcome } from "./isolated-runner.js";
import type { TrustedQualityGateArtifact } from "./quality-gate-artifact.js";

const MAX_DIAGNOSTICS = 10_000;
const MAX_DIAGNOSTIC_BYTES = 4 * 1024 * 1024;
const MAX_AGGREGATE_OUTPUT_BYTES = 4 * 1024 * 1024;
const CAPABILITIES = new Set<ExecutionCapability>(["lint", "code-analysis", "build", "test", "security"]);

export interface CapabilityJsonEnvelope {
  schemaVersion: "1.0";
  capability: ExecutionCapability;
  exitCode: number;
  diagnostics: unknown[];
}

export interface TrustedQualityGateArtifactBuilderOptions {
  /** Exact policy object signed into the execution grant. */
  executionPolicy: unknown;
  now?: () => number;
}

/**
 * Turns untrusted runner stdout into a host-evaluated Quality Gate artifact.
 * The policy is hashed and compared with the durable signed grant before it is
 * used. Guest output can contribute diagnostics, never the policy or gate flag.
 */
export function createTrustedQualityGateArtifactBuilder(
  options: TrustedQualityGateArtifactBuilderOptions
): (input: {
  grant: ExecutionGrantClaims;
  job: DispatchedWorkerJob["job"];
  outcome: WorkerJobOutcome<IsolatedRunnerOutcome>;
}) => Promise<TrustedQualityGateArtifact> {
  if (!options || typeof options !== "object") throw new TypeError("trusted artifact builder options are required");
  const now = options.now ?? Date.now;
  if (typeof now !== "function") throw new TypeError("artifact builder clock must be a function");
  // Snapshot the host-owned policy once so later mutation of caller configuration
  // cannot change the evaluator after its digest has been authorized.
  const policyDigest = executionPolicyDigest(options.executionPolicy);
  const policySnapshot = JSON.parse(JSON.stringify(options.executionPolicy)) as unknown;
  const policy = extractQualityGatePolicy(policySnapshot);
  const initialPolicyCheck = evaluateQualityGate([], policy, "2000-01-01T00:00:00.000Z");
  if (!initialPolicyCheck.validPolicy) {
    throw new TypeError("signed Quality Gate policy is invalid: " +
      initialPolicyCheck.issues.map(issue => issue.code).join(", "));
  }

  return async ({ grant, job, outcome }) => {
    if (!grant || grant.jobId !== job.id || grant.workerId !== job.leaseOwner ||
        grant.leaseGeneration !== job.leaseGeneration ||
        grant.repository.toLowerCase() !== job.repository.toLowerCase() ||
        grant.pullRequestNumber !== job.pullRequestNumber ||
        grant.headSha.toLowerCase() !== job.headSha.toLowerCase() ||
        policyDigest !== grant.policySha256) {
      throw new Error("trusted Quality Gate policy or provenance does not match the signed execution grant");
    }

    const evaluatedMs = now();
    if (!Number.isSafeInteger(evaluatedMs) || evaluatedMs < 0) {
      throw new TypeError("artifact builder clock returned an invalid timestamp");
    }
    const evaluatedAt = new Date(evaluatedMs).toISOString();
    const diagnostics: QualityDiagnostic[] = [];
    const addFailure = (ruleId: string, capability: ExecutionCapability, message: string): void => {
      diagnostics.push({
        schemaVersion: "1.0",
        capability,
        ruleId,
        severity: "error",
        message: message.slice(0, 2000),
        tool: "universal-cicd-worker"
      });
    };

    if (outcome.status === "failure") {
      const errorName = typeof outcome.error?.name === "string" &&
        /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(outcome.error.name)
        ? outcome.error.name : "Error";
      // Provider/HTTP exceptions can contain bearer tokens, signed URLs or
      // response bodies. Publish only a stable class name; keep details in
      // private host logs, never in the GitHub Check Run artifact.
      addFailure("WORKER_EXECUTION_FAILED", grant.allowedCapabilities[0],
        "Trusted worker execution failed (" + errorName + "). Consult protected host logs using the job identifier.");
    } else if (outcome.result.status === "cancelled") {
      addFailure("WORKER_EXECUTION_CANCELLED", grant.allowedCapabilities[0],
        "Execution was cancelled before a complete capability result was produced.");
    } else if (outcome.result.status === "timed-out") {
      addFailure("WORKER_EXECUTION_TIMEOUT", grant.allowedCapabilities[0],
        "Execution exceeded its signed resource timeout.");
    } else {
      const result = outcome.result.result;
      const outputs = result.capabilityOutputs;
      if (!Array.isArray(outputs) || outputs.length === 0) {
        addFailure("CAPABILITY_OUTPUT_MISSING", grant.allowedCapabilities[0],
          "Runner returned no structured capability output.");
      } else {
        if (outputs.length > grant.allowedCapabilities.length) {
          addFailure("CAPABILITY_OUTPUT_UNAUTHORIZED", grant.allowedCapabilities[0],
            "Runner returned more outputs than the signed capability allowlist.");
        }
        const expectedPrefix = grant.allowedCapabilities.slice(0, outputs.length);
        let aggregateOutputBytes = 0;
        for (let index = 0; index < outputs.length; index += 1) {
          const output = outputs[index];
          const expectedCapability = expectedPrefix[index];
          if (!output || output.capability !== expectedCapability ||
              !CAPABILITIES.has(output.capability)) {
            addFailure("CAPABILITY_OUTPUT_ORDER", expectedCapability ?? grant.allowedCapabilities[0],
              "Runner capability outputs do not match the signed allowlist order.");
            continue;
          }
          const outputBytes = Buffer.byteLength(output.stdout, "utf8");
          aggregateOutputBytes += outputBytes;
          if (outputBytes > MAX_DIAGNOSTIC_BYTES ||
              aggregateOutputBytes > MAX_AGGREGATE_OUTPUT_BYTES) {
            addFailure("CAPABILITY_OUTPUT_LIMIT_EXCEEDED", output.capability,
              "Capability JSON output exceeds the 4 MiB aggregate host limit.");
            continue;
          }
          let envelope: unknown;
          try {
            envelope = JSON.parse(output.stdout);
          } catch {
            addFailure("CAPABILITY_OUTPUT_INVALID_JSON", output.capability,
              "Capability output is not a valid JSON envelope.");
            continue;
          }
          if (!isEnvelope(envelope, output.capability, output.exitCode)) {
            addFailure("CAPABILITY_OUTPUT_INVALID_ENVELOPE", output.capability,
              "Capability output envelope has an unsupported schema or mismatched exit code.");
            continue;
          }
          if (diagnostics.length + envelope.diagnostics.length > MAX_DIAGNOSTICS) {
            addFailure("CAPABILITY_DIAGNOSTIC_LIMIT", output.capability,
              "Capability output exceeds the maximum diagnostic count.");
            break;
          }
          for (const candidate of envelope.diagnostics) {
            const validation = validateQualityDiagnostic(candidate);
            if (!validation.valid || !isRecord(candidate) || candidate.capability !== output.capability ||
                candidate.suppression !== undefined) {
              addFailure(candidate && isRecord(candidate) && candidate.suppression !== undefined
                ? "CAPABILITY_DIAGNOSTIC_SUPPRESSION_UNTRUSTED"
                : "CAPABILITY_DIAGNOSTIC_INVALID", output.capability,
              "Runner emitted a malformed diagnostic, an untrusted suppression, or a diagnostic attributed to another capability.");
              continue;
            }
            diagnostics.push(candidate as unknown as QualityDiagnostic);
          }
          if (output.exitCode !== 0 && !envelope.diagnostics.some(item =>
            isRecord(item) && item.severity === "error")) {
            addFailure("CAPABILITY_EXECUTION_FAILED", output.capability,
              "Capability process failed with exit code " + output.exitCode + ".");
          }
        }
        const lastOutput = outputs[outputs.length - 1];
        if (outputs.length < grant.allowedCapabilities.length &&
            result.exitCode === 0) {
          addFailure("CAPABILITY_OUTPUT_INCOMPLETE", lastOutput.capability,
            "Runner omitted one or more signed capabilities without reporting a failure or timeout.");
        }
        if (result.exitCode !== 124 && lastOutput.exitCode !== result.exitCode) {
          addFailure("CAPABILITY_EXIT_CODE_MISMATCH", lastOutput.capability,
            "Aggregate runner exit code does not match the final capability result.");
        }
      }
      if (result.exitCode !== 0 && diagnostics.length === 0) {
        addFailure("CAPABILITY_EXECUTION_FAILED", grant.allowedCapabilities[0],
          "Runner execution failed with exit code " + result.exitCode + ".");
      }
    }

    if (diagnostics.length > MAX_DIAGNOSTICS) {
      diagnostics.splice(MAX_DIAGNOSTICS - 1);
      addFailure("CAPABILITY_DIAGNOSTIC_LIMIT", grant.allowedCapabilities[0],
        "Diagnostic collection was truncated at the host safety limit.");
    }
    const gate = evaluateQualityGate(diagnostics, policy, evaluatedAt);
    if (!gate.validPolicy) {
      throw new TypeError("Quality Gate policy became invalid during evaluation");
    }
    const executionId = outcome.status === "success" &&
      outcome.result.status === "completed" ? outcome.result.result.executionId : grant.grantId;
    const runId = createHash("sha256").update(
      job.id + ":" + job.leaseGeneration + ":" + executionId
    ).digest("hex").slice(0, 32);

    return {
      schemaVersion: "1.0",
      provenance: {
        jobId: job.id,
        repository: job.repository,
        pullRequestNumber: job.pullRequestNumber,
        headSha: job.headSha,
        leaseOwner: job.leaseOwner,
        leaseGeneration: job.leaseGeneration,
        runId,
        producedAt: evaluatedAt
      },
      gate: {
        validPolicy: true,
        passed: gate.passed,
        evaluatedAt: gate.evaluatedAt,
        counts: gate.counts,
        suppressedCount: gate.suppressedCount,
        invalidDiagnosticIndexes: gate.invalidDiagnosticIndexes,
        blockingFindings: gate.blockingFindings,
        issues: gate.issues
      },
      diagnostics
    };
  };
}

function extractQualityGatePolicy(value: unknown): QualityGatePolicy {
  if (!isRecord(value) || !isRecord(value.qualityGate)) {
    throw new TypeError("signed execution policy must contain a qualityGate policy object");
  }
  const policy = value.qualityGate;
  if (Object.keys(policy).some(key => !["schemaVersion", "blockOn", "failOnInvalidDiagnostics"].includes(key))) {
    throw new TypeError("signed Quality Gate policy contains unsupported fields");
  }
  return policy as unknown as QualityGatePolicy;
}

function isEnvelope(value: unknown, capability: ExecutionCapability, exitCode: number): value is CapabilityJsonEnvelope {
  return isRecord(value) &&
    Object.keys(value).length === 4 &&
    Object.keys(value).every(key => ["schemaVersion", "capability", "exitCode", "diagnostics"].includes(key)) &&
    value.schemaVersion === "1.0" &&
    value.capability === capability &&
    value.exitCode === exitCode &&
    Number.isSafeInteger(value.exitCode) &&
    Array.isArray(value.diagnostics) &&
    value.diagnostics.length <= MAX_DIAGNOSTICS;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
