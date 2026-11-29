import { access, realpath, stat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

export interface TrustedExecutableDefinition {
  path: string;
  prefixArgs: readonly string[];
}
export type TrustedExecutableConfiguration =
  | string
  | { path: string; prefixArgs?: readonly string[] };
export type TrustedExecutablePathMap = Readonly<Record<string, TrustedExecutableConfiguration>>;

/**
 * Host-owned executable registry. It performs no PATH search and never reads
 * executable paths or prefix arguments from a workspace document or workflow.
 */
export class TrustedExecutableResolver {
  private readonly definitions: ReadonlyMap<string, TrustedExecutableDefinition>;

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
    const validated = new Map<string, TrustedExecutableDefinition>();
    for (const [id, configured] of entries) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) {
        throw new TypeError("Trusted executable ID is invalid.");
      }
      const definition = typeof configured === "string"
        ? { path: configured, prefixArgs: [] as readonly string[] }
        : parseDefinition(configured);
      if (typeof definition.path !== "string" || !path.isAbsolute(definition.path) ||
          definition.path.length > 4096 || /[\u0000-\u001f\u007f]/.test(definition.path)) {
        throw new TypeError("Executable paths must be absolute, bounded host configuration values.");
      }
      validated.set(id, Object.freeze({
        path: definition.path,
        prefixArgs: Object.freeze([...definition.prefixArgs])
      }));
    }
    this.definitions = validated;
  }

  async resolveDefinition(executableId: string): Promise<TrustedExecutableDefinition> {
    if (typeof executableId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(executableId)) {
      throw new TypeError("Executable ID is invalid.");
    }
    const configured = this.definitions.get(executableId);
    if (!configured) throw new Error("No trusted absolute path is configured for executable ID: " + executableId);
    const physical = await realpath(configured.path);
    if (!(await stat(physical)).isFile()) {
      throw new Error("Configured executable path is not a regular file: " + executableId);
    }
    await access(physical, fsConstants.X_OK);
    return { path: physical, prefixArgs: configured.prefixArgs };
  }

  async resolve(executableId: string): Promise<string> {
    return (await this.resolveDefinition(executableId)).path;
  }
}

function parseDefinition(value: unknown): TrustedExecutableDefinition {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Executable mapping entries must be paths or path/prefixArgs objects.");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("Executable mapping entry must be a plain object.");
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => key !== "path" && key !== "prefixArgs")) {
    throw new TypeError("Executable mapping entry contains unsupported properties.");
  }
  if (typeof record.path !== "string") throw new TypeError("Executable mapping entry requires a path.");
  const prefixArgs = record.prefixArgs ?? [];
  if (!Array.isArray(prefixArgs) || prefixArgs.length > 32 ||
      !prefixArgs.every(argument => typeof argument === "string" &&
        argument.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(argument))) {
    throw new TypeError("Executable prefix arguments must be a bounded string array.");
  }
  return { path: record.path, prefixArgs };
}
