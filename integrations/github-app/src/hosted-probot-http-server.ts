import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Probot } from "probot";

export interface RunHostedProbotHttpServerOptions {
  app: Probot;
  signal: AbortSignal;
  host?: string;
  port?: number;
  webhooksPath?: string;
  healthPath?: string;
  readinessPath?: string;
  onListening?(address: HostedProbotHttpServerAddress): void;
}

export interface HostedProbotHttpServerAddress {
  address: string;
  family: string;
  port: number;
}

/**
 * Start Probot's already-registered webhook handlers on a Node HTTP listener.
 * Resolves only after the listener has closed following the supplied signal.
 * The caller owns OS signal translation and database/pool lifecycle.
 */
export async function runHostedProbotHttpServer(
  options: RunHostedProbotHttpServerOptions
): Promise<HostedProbotHttpServerAddress | undefined> {
  if (!options || !options.app || typeof options.app.getNodeMiddleware !== "function" ||
      !options.signal || typeof options.signal.aborted !== "boolean") {
    throw new TypeError("a configured Probot app and AbortSignal are required");
  }
  const host = options.host ?? "0.0.0.0";
  const port = options.port ?? 3000;
  const healthPath = options.healthPath ?? "/healthz";
  const readinessPath = options.readinessPath ?? "/readyz";
  const validPath = (value: string): boolean =>
    value.startsWith("/") && !value.includes("?") && !value.includes("#") &&
    value.length <= 256;
  if (typeof host !== "string" || host.length === 0 ||
      !Number.isInteger(port) || port < 0 || port > 65535 ||
      !validPath(healthPath) || !validPath(readinessPath) ||
      healthPath === readinessPath) {
    throw new TypeError("HTTP host and port are invalid");
  }
  if (options.signal.aborted) return undefined;

  const middleware = await options.app.getNodeMiddleware(
    options.webhooksPath ? { path: options.webhooksPath } : undefined
  );
  if (options.signal.aborted) return undefined;

  let shutdownRequested = false;
  const server: Server = createServer((request, response) => {
    const requestPath = (request.url ?? "/").split("?", 1)[0];
    if (request.method === "GET" && requestPath === healthPath) {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ status: "alive" }));
      return;
    }
    if (request.method === "GET" && requestPath === readinessPath) {
      const ready = !shutdownRequested;
      response.writeHead(ready ? 200 : 503, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store"
      });
      response.end(JSON.stringify({ status: ready ? "ready" : "shutting_down" }));
      return;
    }
    if (shutdownRequested) {
      response.writeHead(503, { "content-type": "application/json; charset=utf-8", "retry-after": "5", "cache-control": "no-store" });
      response.end(JSON.stringify({ status: "shutting_down" }));
      return;
    }
    void Promise.resolve().then(() => middleware(request, response, () => {
      if (!response.headersSent) response.writeHead(404);
      response.end();
    })).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });

  let listening = false;
  let closeStarted = false;
  let address: HostedProbotHttpServerAddress | undefined;

  return await new Promise<HostedProbotHttpServerAddress | undefined>((resolve, reject) => {
    const removeAbortListener = (): void => options.signal.removeEventListener("abort", onAbort);
    const close = (): void => {
      if (!listening || closeStarted) return;
      closeStarted = true;
      server.close(error => {
        removeAbortListener();
        if (error) reject(error);
        else resolve(address);
      });
    };
    const onAbort = (): void => {
      shutdownRequested = true;
      close();
    };
    const onListenError = (error: Error): void => {
      removeAbortListener();
      reject(error);
    };
    const onRuntimeError = (error: Error): void => {
      if (closeStarted) return;
      closeStarted = true;
      removeAbortListener();
      server.close(() => reject(error));
    };

    options.signal.addEventListener("abort", onAbort, { once: true });
    server.once("error", onListenError);
    server.once("listening", () => {
      listening = true;
      server.removeListener("error", onListenError);
      server.on("error", onRuntimeError);
      const bound = server.address();
      if (!bound || typeof bound === "string") {
        removeAbortListener();
        server.close();
        reject(new Error("Probot HTTP server did not expose a TCP address"));
        return;
      }
      const info = bound as AddressInfo;
      address = { address: info.address, family: info.family, port: info.port };
      try {
        options.onListening?.(address);
      } catch (error) {
        shutdownRequested = true;
        close();
        reject(error);
        return;
      }
      if (shutdownRequested || options.signal.aborted) close();
    });

    try {
      server.listen(port, host);
    } catch (error) {
      removeAbortListener();
      reject(error);
    }
  });
}
