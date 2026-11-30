import type {
  ExecutionApprovalPrompt,
  ExecutionApprovalSummary
} from "./executionApproval";

export interface ModalApprovalHost {
  showWarningMessage(
    message: string,
    options: { modal: true; detail: string },
    ...items: string[]
  ): PromiseLike<string | undefined>;
}

const APPROVE_ONCE = "Aprovar uma vez";
const MAX_DETAIL_LENGTH = 4_000;

/** Adapt the approval broker to a VS Code modal warning prompt. */
export function createVsCodeExecutionApprovalPrompt(
  host: ModalApprovalHost
): ExecutionApprovalPrompt {
  return async (summary: ExecutionApprovalSummary): Promise<boolean> => {
    const detail = buildApprovalDetail(summary);
    const choice = await host.showWarningMessage(
      "O Universal CI/CD solicita autorização para executar uma etapa. A execução ainda não começou.",
      { modal: true, detail },
      APPROVE_ONCE
    );
    return choice === APPROVE_ONCE;
  };
}

export function buildApprovalDetail(summary: ExecutionApprovalSummary): string {
  const args = summary.args.map((argument, index) =>
    `  ${index + 1}. ${truncate(argument, 400)}`
  ).join("\n") || "  (nenhum argumento)";
  const detail = [
    `Workspace: ${truncate(summary.workspaceUri, 500)}`,
    `Adapter confiável: ${summary.adapterId}@${summary.adapterVersion}`,
    `Identidade executável: ${summary.executableId}`,
    "Argumentos:",
    args,
    `Diretório de trabalho: ${truncate(summary.workingDirectory, 500)}`,
    `Ações solicitadas: ${summary.actions.join(", ")}`,
    `Tempo limite: ${summary.timeoutMs} ms`,
    `Política: ${summary.policyRevision}`,
    `Imagem runtime: ${truncate(summary.runtimeImage ?? "não informada", 300)}`,
    `Isolamento: ${summary.isolation ?? "não informado"}`,
    `Workspace: ${summary.workspaceAccess ?? "não informado"}`,
    `Rede: ${summary.networkAccess ?? "não informado"}`,
    `Secrets: ${summary.secretAccess ?? "não informado"}`,
    `Limites: memória=${summary.memoryLimitBytes ?? "n/a"} B, CPU=${summary.cpuLimit ?? "n/a"}, processos=${summary.processLimit ?? "n/a"}, tmpfs=${summary.tmpfsLimitBytes ?? "n/a"} B`,
    "",
    "Esta aprovação é única, vinculada a esta solicitação e expira automaticamente. Não concede autorização permanente."
  ].join("\n");
  return detail.length <= MAX_DETAIL_LENGTH
    ? detail
    : detail.slice(0, MAX_DETAIL_LENGTH - 32) + "\n… detalhes truncados";
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength - 1) + "…";
}
