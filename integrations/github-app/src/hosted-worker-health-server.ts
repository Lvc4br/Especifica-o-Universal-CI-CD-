import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface HostedWorkerHealthAddress {
  address: string;
  family: string;
  port: number;
}

export interface RunHostedWorkerHealthServerOptions {
  signal: AbortSignal;
  host?: string;
  port?: number;
  healthPath?: string;
  readinessPath?: string;
  /** Maximum time to drain accepted probe connections after shutdown. */
  shutdownTimeoutMs?: number;
  onListening?(address: HostedWorkerHealthAddress): void;
}

/**
 * Minimal HTTP probes for an always-on worker process. The caller must invoke
 * this only after configuration, PostgreSQL connectivity and migration
 * readiness have passed. The promise settles after graceful listener close.
 */
export async function runHostedWorkerHealthServer(
  options: RunHostedWorkerHealthServerOptions
): Promise<HostedWorkerHealthAddress | undefined> {
  if (!options?.signal || typeof options.signal.aborted !== "boolean" ||
      typeof options.signal.addEventListener !== "function") {
    throw new TypeError("a host AbortSignal is required");
  }
  const host = options.host ?? "0.0.0.0";
  const port = options.port ?? 3001;
  const healthPath = options.healthPath ?? "/healthz";
  const readinessPath = options.readinessPath ?? "/readyz";
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 10_000;
  const validPath = (value: string): boolean =>
    typeof value === "string" && value.startsWith("/") &&
    !value.includes("?") && !value.includes("#") && value.length <= 256;
  if (typeof host !== "string" || host.length === 0 ||
      !Number.isInteger(port) || port < 0 || port > 65535 ||
      !Number.isInteger(shutdownTimeoutMs) || shutdownTimeoutMs < 1 || shutdownTimeoutMs > 300_000 ||
      !validPath(healthPath) || !validPath(readinessPath) ||
      healthPath === readinessPath) {
    throw new TypeError("worker health host, port or probe paths are invalid");
  }
  if (options.signal.aborted) return undefined;

  let shuttingDown = false;
  const server: Server = createServer((request, response) => {
    const requestPath = (request.url ?? "/").split("?", 1)[0];
    if (request.method === "GET" && requestPath === healthPath) {
      response.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store"
      });
      response.end(JSON.stringify({ status: "alive" }));
      return;
    }
    if (request.method === "GET" && requestPath === readinessPath) {
      const ready = !shuttingDown;
      response.writeHead(ready ? 200 : 503, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store"
      });
      response.end(JSON.stringify({ status: ready ? "ready" : "shutting_down" }));
      return;
    }
    response.writeHead(shuttingDown ? 503 : 404, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    });
    response.end(JSON.stringify({ status: shuttingDown ? "shutting_down" : "not_found" }));
  });

  return await new Promise<HostedWorkerHealthAddress | undefined>((resolve, reject) => {
    let listening = false;
    let closeStarted = false;
    let address: HostedWorkerHealthAddress | undefined;
    let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
    const clearShutdownTimer = (): void => {
      if (shutdownTimer) clearTimeout(shutdownTimer);
      shutdownTimer = undefined;
    };
    const removeAbort = (): void => options.signal.removeEventListener("abort", onAbort);
    const close = (): void => {
      if (!listening || closeStarted) return;
      closeStarted = true;
      shutdownTimer = setTimeout(() => {
        server.closeAllConnections();
      }, shutdownTimeoutMs);
      shutdownTimer.unref?.();
      server.close(error => {
        clearShutdownTimer();
        removeAbort();
        if (error) reject(error);
        else resolve(address);
      });
    };
    const onAbort = (): void => {
      shuttingDown = true;
      close();
    };
    const onListenError = (error: Error): void => {
      removeAbort();
      reject(error);
    };
    const onRuntimeError = (error: Error): void => {
      if (closeStarted) return;
      closeStarted = true;
      shutdownTimer = setTimeout(() => server.closeAllConnections(), shutdownTimeoutMs);
      shutdownTimer.unref?.();
      removeAbort();
      server.close(() => {
        clearShutdownTimer();
        reject(error);
      });
    };

    options.signal.addEventListener("abort", onAbort, { once: true });
    server.once("error", onListenError);
    server.once("listening", () => {
      listening = true;
      server.removeListener("error", onListenError);
      server.on("error", onRuntimeError);
      const bound = server.address();
      if (!bound || typeof bound === "string") {
        removeAbort();
        server.close();
        reject(new Error("worker health server did not expose a TCP address"));
        return;
      }
      const info = bound as AddressInfo;
      address = { address: info.address, family: info.family, port: info.port };
      try {
        options.onListening?.(address);
      } catch (error) {
        shuttingDown = true;
        close();
        reject(error);
        return;
      }
      if (options.signal.aborted) onAbort();
    });
    try {
      server.listen(port, host);
    } catch (error) {
      removeAbort();
      reject(error);
    }
  });
}
