import {
  ExecutionApprovalBroker,
  InMemoryApprovalGrantStore,
  type ApprovalGrantStore
} from "./executionApproval";
import {
  DockerSandboxProvider,
  type DockerSandboxProviderOptions
} from "./dockerSandboxProvider";
import {
  ExecutionCoordinator
} from "./executionCoordinator";
import { WorkflowExecutionOrchestrator } from "./workflowExecutionOrchestrator";
import {
  createVsCodeExecutionApprovalPrompt,
  type ModalApprovalHost
} from "./vscodeExecutionApprovalPrompt";

export interface DockerExecutionServicesOptions extends DockerSandboxProviderOptions {
  modalHost: ModalApprovalHost;
  createGrantId: () => string;
  approvalGrantStore?: ApprovalGrantStore;
  grantTtlMs?: number;
}

/**
 * Compose the one-time VS Code approval broker, Docker sandbox provider and
 * receipt-validating coordinator. Nothing runs until the caller explicitly
 * requests approval and then supplies the resulting grant ID to execute.
 */
export function createDockerExecutionServices(
  options: DockerExecutionServicesOptions
): {
  approvalBroker: ExecutionApprovalBroker;
  provider: DockerSandboxProvider;
  coordinator: ExecutionCoordinator;
  workflowOrchestrator: WorkflowExecutionOrchestrator;
} {
  const prompt = createVsCodeExecutionApprovalPrompt(options.modalHost);
  const approvalBroker = new ExecutionApprovalBroker({
    prompt,
    store: options.approvalGrantStore ?? new InMemoryApprovalGrantStore(),
    now: options.now,
    createGrantId: options.createGrantId,
    grantTtlMs: options.grantTtlMs
  });
  const provider = new DockerSandboxProvider(options);
  const coordinator = new ExecutionCoordinator(approvalBroker, provider);
  const workflowOrchestrator = new WorkflowExecutionOrchestrator(approvalBroker, coordinator);

  return { approvalBroker, provider, coordinator, workflowOrchestrator };
}
