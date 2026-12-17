import type { PipelineJob } from "./orchestration.js";
import { isCurrentHead } from "./orchestration.js";

export type CheckRunStatus = "queued" | "in_progress" | "completed";
export type CheckRunConclusion =
  | "success"
  | "failure"
  | "cancelled"
  | "neutral"
  | "skipped"
  | "stale"
  | "timed_out"
  | "action_required";

export interface CheckRunAnnotation {
  path: string;
  start_line: number;
  end_line: number;
  start_column?: number;
  end_column?: number;
  annotation_level: "notice" | "warning" | "failure";
  title: string;
  message: string;
}

export interface CheckRunLifecyclePayload {
  status: CheckRunStatus;
  conclusion?: CheckRunConclusion;
  completed_at?: string;
  output: {
    title: string;
    summary: string;
    annotations?: CheckRunAnnotation[];
  };
}

export interface CheckRunLifecycleInput {
  job: PipelineJob;
  currentHeadSha: string;
  now: string;
}

/**
 * Projects durable orchestration state into a GitHub Check Run update.
 * This is deliberately a pure function: it never calls GitHub and never
 * grants execution authority. The caller must verify ownership/lease before
 * publishing a running or terminal state.
 */
export function buildCheckRunLifecyclePayload(
  input: CheckRunLifecycleInput
): CheckRunLifecyclePayload {
  const { job, currentHeadSha, now } = input;
  if (!job || typeof job !== "object") throw new TypeError("job is required");
  if (!/^[a-f0-9]{40}$/i.test(job.headSha)) {
    throw new TypeError("job.headSha must be a full commit SHA");
  }
  if (!/^[a-f0-9]{40}$/i.test(currentHeadSha)) {
    throw new TypeError("currentHeadSha must be a full commit SHA");
  }
  if (!Number.isFinite(Date.parse(now))) throw new TypeError("now must be a valid timestamp");

  if (!isCurrentHead(job, currentHeadSha)) {
    return {
      status: "completed",
      conclusion: "cancelled",
      completed_at: new Date(now).toISOString(),
      output: {
        title: "Superseded commit",
        summary: "This check belongs to an older pull request head and will not publish a result for the current revision."
      }
    };
  }

  switch (job.state) {
    case "queued":
      return {
        status: "queued",
        output: {
          title: "Waiting for a worker",
          summary: "The job is durably queued. No repository code has been executed."
        }
      };
    case "running":
      return {
        status: "in_progress",
        output: {
          title: "Processing",
          summary: "A worker currently holds the job lease. This status does not imply that untrusted pull request code is being executed."
        }
      };
    case "success":
      return {
        status: "completed",
        conclusion: "success",
        completed_at: new Date(now).toISOString(),
        output: {
          title: "Completed successfully",
          summary: "The orchestration job completed successfully."
        }
      };
    case "failure":
      return {
        status: "completed",
        conclusion: "failure",
        completed_at: new Date(now).toISOString(),
        output: {
          title: "Job failed",
          summary: "The orchestration job ended in failure. Consult trusted operational logs for details."
        }
      };
    case "cancelled":
      return {
        status: "completed",
        conclusion: "cancelled",
        completed_at: new Date(now).toISOString(),
        output: {
          title: "Job cancelled",
          summary: "The orchestration job was cancelled."
        }
      };
    default: {
      const exhaustive: never = job.state;
      throw new TypeError(`Unsupported job state: ${String(exhaustive)}`);
    }
  }
}

/** Prevent an older publisher from regressing an already completed check. */
export function isCheckRunTerminal(status: CheckRunStatus): boolean {
  return status === "completed";
}
