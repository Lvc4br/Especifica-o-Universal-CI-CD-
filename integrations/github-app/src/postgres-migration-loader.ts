import { readdir, readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { PostgresMigration } from "./postgres-store.js";

const DEFAULT_MIGRATIONS_DIRECTORY = fileURLToPath(new URL("../migrations/", import.meta.url));
const MAX_MIGRATION_BYTES = 5 * 1024 * 1024;

/**
 * Load the complete reviewed SQL migration set shipped beside the compiled
 * package. Reject malformed names, gaps, symlinks, oversized files and empty
 * SQL before a database connection is opened.
 */
export async function loadPostgresMigrations(
  directory = DEFAULT_MIGRATIONS_DIRECTORY
): Promise<PostgresMigration[]> {
  if (typeof directory !== "string" || directory.length === 0) {
    throw new TypeError("A migration directory is required");
  }

  const entries = await readdir(directory, { withFileTypes: true });
  const sqlEntries = entries.filter(entry => entry.name.endsWith(".sql"));
  if (sqlEntries.length === 0) {
    throw new Error("No PostgreSQL SQL migrations were found");
  }

  const named = sqlEntries.map(entry => {
    const match = /^(\\d{3})_([a-z0-9_-]+)\\.sql$/.exec(entry.name);
    if (!match || !entry.isFile()) {
      throw new Error("Invalid PostgreSQL migration file: " + entry.name);
    }
    return { entry, version: Number(match[1]), name: match[2] ?? "" };
  }).sort((a, b) => a.version - b.version);

  for (let index = 0; index < named.length; index += 1) {
    if (named[index]?.version !== index + 1) {
      throw new Error("PostgreSQL migration files must be contiguous and start at 001");
    }
  }

  const migrations: PostgresMigration[] = [];
  for (const item of named) {
    const filePath = join(directory, item.entry.name);
    const fileStat = await stat(filePath);
    if (!fileStat.isFile() || fileStat.size <= 0 || fileStat.size > MAX_MIGRATION_BYTES) {
      throw new Error("PostgreSQL migration file has an invalid size or type: " + item.entry.name);
    }
    const bytes = await readFile(filePath);
    let sql: string;
    try {
      sql = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("PostgreSQL migration is not valid UTF-8: " + item.entry.name);
    }
    if (sql.trim().length === 0) {
      throw new Error("PostgreSQL migration is empty: " + item.entry.name);
    }
    migrations.push({ version: item.version, name: item.name, sql });
  }

  return migrations;
}
