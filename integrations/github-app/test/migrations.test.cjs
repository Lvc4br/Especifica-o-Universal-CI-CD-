const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("GitHub App SQL migrations have unique, ordered numeric prefixes", () => {
  const directory = path.join(__dirname, "..", "migrations");
  const files = fs.readdirSync(directory).filter(name => name.endsWith(".sql"));
  const entries = files.map(name => {
    const match = /^(\d{3})_[a-z0-9_-]+\.sql$/.exec(name);
    assert.ok(match, \`migration filename must use NNN_name.sql: \${name}\`);
    return { name, version: Number(match[1]) };
  }).sort((a, b) => a.version - b.version);

  const versions = entries.map(entry => entry.version);
  assert.equal(new Set(versions).size, versions.length, "migration version prefixes must be unique");
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b));
});
