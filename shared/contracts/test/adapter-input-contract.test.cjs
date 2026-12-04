const test = require("node:test");
const assert = require("node:assert/strict");
const { validateAdapterInputDeclaration } = require("../dist/adapter-input-contract.js");

const valid = {
  include: ["package.json", "src/**/*.ts"],
  required: ["package.json"],
  exclude: ["**/.env", "**/node_modules/**"],
  maxFiles: 1000,
  maxFileBytes: 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  fileTypes: "utf8-text"
};

test("accepts a bounded explicit adapter input declaration", () => {
  assert.deepEqual(validateAdapterInputDeclaration(valid), { valid: true, issues: [] });
});

test("rejects unsafe and unsupported glob syntax", () => {
  for (const pattern of ["/etc/passwd", "../.env", "src/../../secret", "src\\file.ts", "src/**foo/*.ts", "src/{a,b}.ts", "src/[ab].ts", "src//file.ts"]) {
    const result = validateAdapterInputDeclaration({ ...valid, include: [pattern] });
    assert.equal(result.valid, false, pattern);
    assert.ok(result.issues.some(issue => issue.code === "ADAPTER_INPUTS_PATTERN_INVALID"));
  }
});

test("required patterns must be declared in include and patterns must be unique", () => {
  assert.ok(validateAdapterInputDeclaration({ ...valid, required: ["missing.txt"] }).issues
    .some(issue => issue.code === "ADAPTER_INPUTS_REQUIRED_NOT_INCLUDED"));
  assert.ok(validateAdapterInputDeclaration({ ...valid, include: ["a.ts", "a.ts"] }).issues
    .some(issue => issue.code === "ADAPTER_INPUTS_PATTERN_DUPLICATE"));
});

test("rejects unbounded limits, unknown fields, and unsupported file types", () => {
  const result = validateAdapterInputDeclaration({
    ...valid, maxFiles: 10001, maxFileBytes: 0, maxTotalBytes: Number.MAX_SAFE_INTEGER,
    fileTypes: "binary", allowAll: true
  });
  const codes = result.issues.map(issue => issue.code);
  assert.ok(codes.includes("ADAPTER_INPUTS_LIMIT"));
  assert.ok(codes.includes("ADAPTER_INPUTS_FILE_TYPES"));
  assert.ok(codes.includes("ADAPTER_INPUTS_UNKNOWN_FIELD"));
});

test("rejects missing include declarations and non-object values", () => {
  assert.equal(validateAdapterInputDeclaration(null).valid, false);
  assert.ok(validateAdapterInputDeclaration({ ...valid, include: [] }).issues
    .some(issue => issue.code === "ADAPTER_INPUTS_PATTERN_COUNT"));
});
