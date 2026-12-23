'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const generator = path.join(__dirname, 'generate-vsix-sbom.cjs');

function makeVsix(t, { contractsLicense, contractsVersion = '0.1.0', includeRuntime = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'universal-cicd-sbom-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const packageJson = (target, value) => {
    const file = path.join(root, target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
  };

  packageJson('extension/package.json', {
    name: 'universal-cicd-vscode',
    version: '0.9.2',
    license: 'MIT',
    dependencies: { '@universal-cicd/contracts': '0.1.0' }
  });
  const contracts = {
    name: '@universal-cicd/contracts',
    version: contractsVersion
  };
  if (contractsLicense) contracts.license = contractsLicense;
  packageJson('extension/out/node_modules/@universal-cicd/contracts/package.json', contracts);
  if (includeRuntime) {
    const runtime = path.join(root, 'extension/out/extension.js');
    fs.mkdirSync(path.dirname(runtime), { recursive: true });
    fs.writeFileSync(runtime, 'module.exports = true;\n');
  }

  const archive = path.join(root, 'fixture.vsix');
  execFileSync('zip', ['-q', '-r', archive, 'extension'], { cwd: root });
  return { root, archive };
}

function runGenerator(t, fixture) {
  const output = path.join(fixture.root, 'sbom.cdx.json');
  const result = spawnSync(process.execPath, [generator, fixture.archive, output], { encoding: 'utf8' });
  return { ...result, output, bom: fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : null };
}

test('records declared bundled-contract license metadata and exact VSIX file hashes', (t) => {
  const fixture = makeVsix(t, { contractsLicense: 'MIT' });
  const result = runGenerator(t, fixture);

  assert.equal(result.status, 0, result.stderr);
  const contracts = result.bom.components.find((component) => component.name === '@universal-cicd/contracts');
  assert.ok(contracts);
  assert.deepEqual(contracts.licenses, [{ license: { id: 'MIT' } }]);
  assert.deepEqual(contracts.properties, [
    { name: 'universal-cicd:license:status', value: 'DECLARED_IN_PACKAGE_METADATA' }
  ]);

  const runtimeBytes = fs.readFileSync(path.join(fixture.root, 'extension/out/extension.js'));
  const runtimeHash = crypto.createHash('sha256').update(runtimeBytes).digest('hex');
  const runtime = result.bom.components.find((component) => component.name === 'extension/out/extension.js');
  assert.ok(runtime);
  assert.deepEqual(runtime.hashes, [{ alg: 'SHA-256', content: runtimeHash }]);
  assert.equal(result.bom.bomFormat, 'CycloneDX');
  assert.equal(result.bom.specVersion, '1.6');
  assert.ok(result.bom.dependencies.some((dependency) =>
    dependency.ref === 'pkg:generic/universal-cicd-vscode@0.9.2' &&
    dependency.dependsOn.includes('pkg:npm/%40universal-cicd/contracts@0.1.0')
  ));
});

test('does not infer MIT when bundled contracts package metadata has no license', (t) => {
  const fixture = makeVsix(t);
  const result = runGenerator(t, fixture);

  assert.equal(result.status, 0, result.stderr);
  const contracts = result.bom.components.find((component) => component.name === '@universal-cicd/contracts');
  assert.ok(contracts);
  assert.deepEqual(contracts.licenses, []);
  assert.deepEqual(contracts.properties, [
    { name: 'universal-cicd:license:status', value: 'UNDECLARED_IN_PACKAGE_METADATA' },
    {
      name: 'universal-cicd:license:root-evidence',
      value: 'Repository root LICENSE declares MIT; applicability to this bundled component is not independently confirmed.'
    }
  ]);
});

test('fails clearly when required runtime files are missing', (t) => {
  const fixture = makeVsix(t, { includeRuntime: false });
  const result = runGenerator(t, fixture);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /VSIX archive is missing required extension files/);
  assert.equal(result.bom, null);
});

test('fails when the bundled contracts version differs from the extension manifest', (t) => {
  const fixture = makeVsix(t, { contractsVersion: '9.9.9' });
  const result = runGenerator(t, fixture);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Bundled contracts version differs from extension manifest/);
  assert.equal(result.bom, null);
});
