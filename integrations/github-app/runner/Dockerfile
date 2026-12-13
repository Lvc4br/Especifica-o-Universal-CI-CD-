# Build with an immutable official PowerShell image reference:
# -BaseImage mcr.microsoft.com/powershell@sha256:<64-hex-digest>
ARG POWERSHELL_BASE_IMAGE=mcr.microsoft.com/powershell:7.4.6-ubuntu-22.04
FROM ${POWERSHELL_BASE_IMAGE}

ARG POWERSHELL_BASE_IMAGE
LABEL org.opencontainers.image.title="Universal CI/CD isolated runner"
LABEL org.opencontainers.image.description="Fixed capability runner for disposable, network-denied CI/CD sandboxes"

USER root
RUN printf '%s' "${POWERSHELL_BASE_IMAGE}" | grep -Eq '^mcr\.microsoft\.com/powershell@sha256:[a-f0-9]{64}$' \
    && test -x /usr/bin/pwsh \
    && mkdir -p /opt/uci/bin /opt/uci/engine /vercel/sandbox/workspace \
    && chown 10001:10001 /vercel/sandbox /vercel/sandbox/workspace

WORKDIR /opt/uci/engine
COPY cicd.ps1 ./cicd.ps1
COPY Core ./Core
COPY Modules ./Modules
COPY Schemas ./Schemas
COPY integrations/github-app/runner/uci-runner.ps1 /opt/uci/bin/uci-runner

RUN chmod 0555 /opt/uci/bin/uci-runner \
    && chmod -R a-w /opt/uci/engine \
    && test -f /opt/uci/engine/cicd.ps1 \
    && test -f /opt/uci/engine/Modules/Engine/QualityGate.ps1

ENV POWERSHELL_TELEMETRY_OPTOUT=1
ENV DOTNET_CLI_TELEMETRY_OPTOUT=1
USER 10001:10001
WORKDIR /vercel/sandbox/workspace
ENTRYPOINT ["/opt/uci/bin/uci-runner"]
