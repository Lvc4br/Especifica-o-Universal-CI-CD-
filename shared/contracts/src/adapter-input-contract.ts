export interface AdapterInputDeclaration {
  include: string[];
  required?: string[];
  exclude?: string[];
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  fileTypes: "utf8-text";
}

export interface AdapterInputContractIssue {
  code: string;
  path: string;
  message: string;
}

export interface AdapterInputContractValidationResult {
  valid: boolean;
  issues: AdapterInputContractIssue[];
}

const MAX_PATTERNS = 32;
const MAX_EXCLUDES = 64;
const MAX_FILES = 10_000;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

/**
 * Validate the declarative portion of Adapter Catalog 1.1.
 *
 * This deliberately does not expand globs or inspect the filesystem. A valid
 * declaration is not evidence that the selected files are secret-free and
 * must never be treated as an execution grant.
 */
export function validateAdapterInputDeclaration(
  value: unknown
): AdapterInputContractValidationResult {
  const issues: AdapterInputContractIssue[] = [];
  const issue = (code: string, path: string, message: string): void => {
    issues.push({ code, path, message });
  };
  if (!isRecord(value)) {
    return { valid: false, issues: [{
      code: "ADAPTER_INPUTS_OBJECT",
      path: "inputs",
      message: "Adapter inputs must be an object."
    }] };
  }

  const allowed = ["include", "required", "exclude", "maxFiles", "maxFileBytes", "maxTotalBytes", "fileTypes"];
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) issue("ADAPTER_INPUTS_UNKNOWN_FIELD", "inputs." + key, "Unknown adapter input field.");
  }

  const include = validatePatternList(value.include, "inputs.include", MAX_PATTERNS, true, issue);
  const required = validatePatternList(value.required, "inputs.required", MAX_PATTERNS, false, issue);
  validatePatternList(value.exclude, "inputs.exclude", MAX_EXCLUDES, false, issue);

  if (include && required) {
    const included = new Set(include);
    for (const pattern of required) {
      if (!included.has(pattern)) {
        issue("ADAPTER_INPUTS_REQUIRED_NOT_INCLUDED", "inputs.required", "Every required pattern must also appear verbatim in include.");
      }
    }
  }

  boundedInteger(value.maxFiles, 1, MAX_FILES, "maxFiles", issue);
  boundedInteger(value.maxFileBytes, 1, MAX_FILE_BYTES, "maxFileBytes", issue);
  boundedInteger(value.maxTotalBytes, 1, MAX_TOTAL_BYTES, "maxTotalBytes", issue);
  if (value.fileTypes !== "utf8-text") {
    issue("ADAPTER_INPUTS_FILE_TYPES", "inputs.fileTypes", "Only utf8-text inputs are supported by this contract revision.");
  }

  return { valid: issues.length === 0, issues };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  field: string,
  issue: (code: string, path: string, message: string) => void
): void {
  if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) > maximum) {
    issue("ADAPTER_INPUTS_LIMIT", "inputs." + field, field + " must be an integer between " + minimum + " and " + maximum + ".");
  }
}

function validatePatternList(
  value: unknown,
  field: string,
  maximum: number,
  required: boolean,
  issue: (code: string, path: string, message: string) => void
): string[] | undefined {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || value.length < (required ? 1 : 0) || value.length > maximum) {
    issue("ADAPTER_INPUTS_PATTERN_COUNT", field, field + " must contain " +
      (required ? "1" : "0") + " to " + maximum + " patterns.");
    return undefined;
  }
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index++) {
    const pattern = value[index];
    const path = field + "[" + index + "]";
    if (typeof pattern !== "string" || !isSafeGlobPattern(pattern)) {
      issue("ADAPTER_INPUTS_PATTERN_INVALID", path,
        "Pattern must be a normalized relative POSIX glob using only *, ?, and whole-segment ** wildcards.");
      continue;
    }
    if (seen.has(pattern)) issue("ADAPTER_INPUTS_PATTERN_DUPLICATE", path, "Patterns must be unique.");
    seen.add(pattern);
  }
  return value.filter((item): item is string => typeof item === "string");
}

/** A deliberately small, platform-independent glob grammar. */
function isSafeGlobPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 256 || pattern.startsWith("/") ||
      pattern.includes("\\") || /[\u0000-\u001f\u007f]/.test(pattern) ||
      pattern.normalize("NFC") !== pattern) return false;
  const segments = pattern.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === "..")) return false;
  return segments.every(segment => {
    if (segment === "**") return true;
    if (segment.includes("**")) return false;
    return /^[A-Za-z0-9._*?-]+$/.test(segment) && !segment.startsWith(".");
  });
}
