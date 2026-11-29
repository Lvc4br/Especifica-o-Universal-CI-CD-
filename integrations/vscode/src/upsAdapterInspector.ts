import { UPS_ADAPTER_CATALOG } from "@universal-cicd/contracts";
import type { UpsAdapterPipeline } from "@universal-cicd/contracts";

/** Formats a validated adapter pipeline for display. It never resolves or launches tools. */
export function formatUpsAdapterPipelineInspection(pipeline: UpsAdapterPipeline): string {
  const lines = [
    "UPS ADAPTER PIPELINE 1.0 — INSPEÇÃO SOMENTE LEITURA",
    "Projeto: " + pipeline.project.name,
    "Etapas declaradas: " + pipeline.steps.length,
    "Etapas habilitadas: " + pipeline.steps.filter(step => step.enabled !== false).length,
    "",
    "Etapas"
  ];

  for (const step of pipeline.steps) {
    const metadata = UPS_ADAPTER_CATALOG.find(adapter => adapter.id === step.adapter);
    lines.push(
      (step.enabled === false ? "[DESABILITADA] " : "[HABILITADA] ") +
      step.id + " — " + step.name
    );
    lines.push("  Adaptador permitido: " + step.adapter);
    lines.push("  Ferramenta registrada: " + (metadata?.tool ?? "indisponível"));
    lines.push("  Diretório de trabalho: " + (step.workingDirectory ?? "."));
    if (step.dependsOn?.length) lines.push("  Depende de: " + step.dependsOn.join(", "));
    if (step.timeoutSeconds !== undefined) lines.push("  Limite de tempo declarado: " + step.timeoutSeconds + "s");
    if (metadata) lines.push("  Maturidade: " + metadata.validationStatus);
  }

  lines.push("");
  lines.push("Os argumentos são definidos pelo registry local; o documento UPS não fornece comandos arbitrários.");
  lines.push("Nenhum adaptador, ferramenta, script ou processo foi iniciado.");
  lines.push("A inspeção valida estrutura e IDs permitidos; não concede aprovação de execução.");
  return lines.join("\n");
}
