import { createServer, type AddressInfo, type Server } from "node:http";
import {
  createGitHubAppService,
  type GitHubAppService,
  type GitHubAppServiceOptions,
  type GitHubAppServiceHealth
} from "./github-app-service.js";

export type GitHubAppHttpHostState = "created" | "starting" | "listening" | "closing" | "closed" | "failed";

export interface GitHubAppHttpListenOptions {
  port: number;
  /** Bind address must be selected explicitly by the deployment host. */
  host: string;
}

export interface GitHubAppHttpHostHealth {
  state: GitHubAppHttpHostState;
  address?: AddressInfo;
  service: GitHubAppServiceHealth;
}

export interface GitHubAppHttpHost {
  getHealth(): GitHubAppHttpHostHealth;
  listen(options: GitHubAppHttpListenOptions): Promise<AddressInfo>;
  startWorker(): void;
  startReconciliation(): void;
  close(): Promise<void>;
}

/**
 * Explicit Node HTTP host. Construction creates no listening socket.
 * The caller must choose host/port and call listen(); background services
 * remain separately opt-in through startWorker/startReconciliation.
 */
export async function createGitHubAppHttpHost(
  options: GitHubAppServiceOptions
): Promise<GitHubAppHttpHost> {
  const service: GitHubAppService = await createGitHubAppService(options);
  const server: Server = createServer((request, response) => {
    void service.handler(request, response).catch(() => {
      if (!response.headersSent && !response.destroyed) {
        response.statusCode = 500;
        response.setHeader("content-type", "application/json; charset=utf-8");
        response.setHeader("cache-control", "no-store");
        response.end(JSON.stringify({ ok: false, errorCode: "internal_error" }));
      } else if (!response.destroyed) {
        response.destroy();
      }
    });
  });

  let state: GitHubAppHttpHostState = "created";
  let listenPromise: Promise<AddressInfo> | undefined;
  let closePromise: Promise<void> | undefined;

  const getHealth = (): GitHubAppHttpHostHealth => {
    const address = server.address();
    return {
      state,
      ...(address && typeof address !== "string" ? { address } : {}),
      service: service.getHealth()
    };
  };

  return {
    getHealth,
    listen(listenOptions): Promise<AddressInfo> {
      if (state !== "created") return Promise.reject(new Error("HTTP host can only listen once"));
      validateListenOptions(listenOptions);
      // Reserve the transition synchronously so concurrent listen() calls cannot
      // race into server.listen() or shut down a server started by the first call.
      state = "starting";
      listenPromise = (async (): Promise<AddressInfo> => {
        try {
          await new Promise<void>((resolve, reject) => {
            const onError = (error: Error) => {
              server.off("listening", onListening);
              reject(error);
            };
            const onListening = () => {
              server.off("error", onError);
              resolve();
            };
            server.once("error", onError);
            server.once("listening", onListening);
            server.listen(listenOptions.port, listenOptions.host);
          });
          const address = server.address();
          if (!address || typeof address === "string") {
            throw new Error("HTTP server did not return a TCP address");
          }
          // close() may have been requested while the OS was binding the socket.
          if (state === "starting") state = "listening";
          return address;
        } catch (error) {
          if (state !== "closing") {
            state = "failed";
            try {
              await service.shutdown();
            } catch {
              // Preserve the original listen failure.
            }
          }
          throw error;
        }
      })();
      return listenPromise;
    },
    startWorker(): void {
      if (state !== "listening") throw new Error("HTTP host must be listening before worker activation");
      service.startWorker();
    },
    startReconciliation(): void {
      if (state !== "listening") throw new Error("HTTP host must be listening before reconciliation activation");
      service.startReconciliation();
    },
    close(): Promise<void> {
      if (closePromise) return closePromise;
      if (state === "closed") return Promise.resolve();
      state = "closing";
      closePromise = (async () => {
        const errors: unknown[] = [];
        // If close races with listen(), wait for the bind attempt before deciding
        // whether a listening socket must be drained and closed.
        if (listenPromise) {
          try {
            await listenPromise;
          } catch {
            // The listen caller receives the bind error; shutdown continues here.
          }
        }
        if (server.listening) {
          try {
            await new Promise<void>((resolve, reject) => {
              server.close(error => error ? reject(error) : resolve());
            });
          } catch (error) {
            errors.push(error);
          }
        }
        try {
          await service.shutdown();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length) {
          state = "failed";
          throw new AggregateError(errors, "GitHub App HTTP host shutdown failed");
        }
        state = "closed";
      })();
      return closePromise;
    }
  };
}

function validateListenOptions(options: GitHubAppHttpListenOptions): void {
  if (!options || !Number.isSafeInteger(options.port) || options.port < 0 || options.port > 65_535) {
    throw new TypeError("port must be an integer between 0 and 65535");
  }
  if (typeof options.host !== "string" || !options.host.trim() ||
      options.host.trim() !== options.host || /[\r\n\0]/.test(options.host)) {
    throw new TypeError("host must be an explicit valid bind address");
  }
}
