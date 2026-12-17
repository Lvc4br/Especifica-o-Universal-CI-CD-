# Pipeline Format Conversion — v1

Status: **Implemented as an in-memory contract utility and exposed through a VS Code command; not wired into the executor.**

## Formats

- **UPS Adapter Pipeline 1.0**: adapter-ID document validated and inspected by the PowerShell engine in read-only mode.
- **Universal Workflow Graph 1**: dependency DAG with executable/argument metadata, used for analysis and planning.

They remain distinct formats. The converter is an explicit bridge, not a shared execution format.

## API

The shared package exports:
- `convertWorkflowGraphToUps(value, catalog, projectFilePaths?)`
- `convertUpsToWorkflowGraph(value, catalog, projectFilePaths?)`

Both return a structured result with `success`, source/target format names, an optional converted document and structured warnings/errors. The VS Code command `Universal CI/CD: Converter formato de pipeline (sem execução)` reads a JSON file, loads the bundled catalog, displays the conversion report and asks before saving a new copy. Existing files are not overwritten. The pure functions themselves do not write files, invoke tools, approve actions or execute anything.

## Mapping rules

### Workflow Graph → UPS

- Every step command must exactly match one unique adapter's tool and argument vector in `Schemas/adapter-catalog.json`.
- Ordered steps within a job become sequential UPS steps.
- The first step of a job depends on the final step of each dependency job.
- Step working directory and timeout are mapped when representable.
- Graph triggers, runner requirements, job-level timeout, continue-on-error, non-empty environment maps, unsupported commands, ambiguous matches, unsafe paths, oversized IDs and limits are rejected.
- Descriptive fields without a UPS equivalent are returned as warnings.

### UPS → Workflow Graph

- Each UPS step becomes one Workflow Graph job.
- Adapter IDs resolve to tool/argument metadata through the canonical catalog.
- Explicit `dependsOn` edges are preserved.
- Working directory and per-step timeout are mapped when present.
- Disabled steps are rejected because Workflow Graph 1 has no equivalent disabled state.
- Independent UPS steps remain independent graph jobs; the converter does not invent dependency edges from array order.

## Safety boundary

- A successful conversion is not execution approval.
- `run.executable` is never passed to a process runner by the converter.
- UPS 1.0 is currently inspected read-only by `inspect-ups`; PowerShell `run` executes a separately generated engine plan.
- Lexical relative-path validation is not physical path validation. The PowerShell inspector must re-check directory existence and physical containment.
- Catalog resolution is not sandboxing or proof that project code is safe.
- Unsupported semantics must fail conversion rather than be silently dropped.

## Validation

Tests cover exact catalog matching, dependency mapping, arbitrary command rejection, unsupported runner/environment semantics, disabled steps, Java Maven/Gradle selection, unsafe paths and invalid catalogs. CI status is recorded in the associated pull request after workflows complete.
