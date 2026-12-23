#!/usr/bin/env node
'use strict';

// Creates a CycloneDX inventory from the exact VSIX archive.
// CI runs on Ubuntu and provides the system unzip utility.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const [vsixPath, outputPath] = process.argv.slice(2);
if (!vsixPath || !outputPath) {
  console.error('Usage: node generate-vsix-sbom.cjs <extension.vsix> <output.cdx.json>');
  process.exit(2);
}
if (!fs.existsSync(vsixPath)) throw new Error('VSIX not found: ' + vsixPath);
const entries = new Set(execFileSync('unzip', ['-Z1', vsixPath], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean));
function readEntry(entry) {
  if (!entries.has(entry)) throw new Error('Required VSIX entry missing: ' + entry);
  return execFileSync('unzip', ['-p', vsixPath, entry], { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 });
}
function readJson(entry) { return JSON.parse(readEntry(entry).toString('utf8')); }
function digest(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function fileComponent(entry) {
  const hash = digest(readEntry(entry));
  return { type: 'file', name: entry, 'bom-ref': 'urn:sha256:' + hash, hashes: [{ alg: 'SHA-256', content: hash }] };
}

const ext = readJson('extension/package.json');
const contracts = readJson('extension/out/node_modules/@universal-cicd/contracts/package.json');
if (contracts.name !== '@universal-cicd/contracts') throw new Error('Unexpected bundled package identity');
if (contracts.version !== ext.dependencies?.['@universal-cicd/contracts']) throw new Error('Bundled contracts version differs from extension manifest');

const extRef = 'pkg:generic/universal-cicd-vscode@' + ext.version;
const contractsRef = 'pkg:npm/%40universal-cicd/contracts@' + contracts.version;
// Hash every file actually shipped under extension/, not only the known runtime entrypoints.
const files = [...entries]
  .filter(entry => entry.startsWith('extension/') && !entry.endsWith('/'))
  .sort();
if (!files.includes('extension/package.json') || !files.includes('extension/out/extension.js')) {
  throw new Error('VSIX archive is missing required extension files');
}
const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.6',
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    tools: [{ vendor: 'Universal CI/CD', name: 'generate-vsix-sbom.cjs', version: '1.0.1' }],
    component: {
      type: 'application', name: ext.name, version: ext.version,
      'bom-ref': extRef, purl: extRef, scope: 'required',
      licenses: ext.license ? [{ license: { id: ext.license } }] : []
    },
    properties: [
      { name: 'universal-cicd:sbom:source', value: path.basename(vsixPath) },
      { name: 'universal-cicd:sbom:scope', value: 'Exact VSIX archive; all extension/ file entries SHA-256 hashed; runtime dependency graph includes bundled contracts' }
    ]
  },
  components: [
    {
      type: 'library', name: contracts.name, version: contracts.version,
      'bom-ref': contractsRef, purl: contractsRef, scope: 'required',
      licenses: contracts.license ? [{ license: { id: contracts.license } }] : [],
      // Do not infer a license from the repository root. Preserve the metadata gap
      // explicitly in the SBOM until scope and contributor rights are confirmed.
      properties: contracts.license
        ? [{ name: 'universal-cicd:license:status', value: 'DECLARED_IN_PACKAGE_METADATA' }]
        : [
            { name: 'universal-cicd:license:status', value: 'UNDECLARED_IN_PACKAGE_METADATA' },
            { name: 'universal-cicd:license:root-evidence', value: 'Repository root LICENSE declares MIT; applicability to this bundled component is not independently confirmed.' }
          ]
    },
    ...files.map(fileComponent)
  ],
  dependencies: [
    { ref: extRef, dependsOn: [contractsRef] },
    { ref: contractsRef, dependsOn: [] }
  ]
};
fs.writeFileSync(outputPath, JSON.stringify(bom, null, 2) + '\n');
console.log('Generated VSIX-scoped CycloneDX SBOM with ' + bom.components.length + ' components.');
