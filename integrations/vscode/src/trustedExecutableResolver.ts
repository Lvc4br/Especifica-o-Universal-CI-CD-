import { access, realpath, stat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

export type TrustedExecutablePathMap = Readonly<Record<string, string>>;

/**
 * Host-owned executable registry. It performs no PATH search and never reads
 * executable paths from a workspace document, pipeline, webview, or webhook.
 */
export class TrustedExecutableResolver {
  private readonly paths: ReadonlyMap<string, string>;

  constructor(mapping: TrustedExecutablePathMap) {
    if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
      throw new TypeError("Trusted executable mapping must be an object.");
    }
    const prototype = Object.getPrototypeOf(mapping);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("Trusted executable mapping must be a plain host-owned object.");
    }
    const entries = Object.entries(mapping);
    if (entries.length > 500) throw new RangeError("Trusted executable mapping is too large.");
    const validated = new Map<string, string>();
    for (const [id, executablePath] of entries) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) {
        throw new TypeError("Trusted executable ID is invalid.");
      }
      if (typeof executablePath !== "string" || !path.isAbsolute(executablePath) ||
          executablePath.length > 4096 || /[\u0000-\u001f\u007f]/.test(executablePath)) {
        throw new TypeError("Executable paths must be absolute, bounded host configuration values.");
      }
      validated.set(id, executablePath);
    }
    this.paths = validated;
  }

  async resolve(executableId: string): Promise<string> {
    if (typeof executableId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(executableId)) {
      throw new TypeError("Executable ID is invalid.");
    }
    const configured = this.paths.get(executableId);
    if (!configured) throw new Error("No trusted absolute path is configured for executable ID: " + executableId);
    const physical = await realpath(configured);
    if (!(await stat(physical)).isFile()) {
      throw new Error("Configured executable path is not a regular file: " + executableId);
    }
    await access(physical, fsConstants.X_OK);
    return physical;
  }
}
