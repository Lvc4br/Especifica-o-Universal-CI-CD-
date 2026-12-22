'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildNotices } = require('./generate-third-party-notices.cjs');

function bom(components = [], productLicense = 'MIT') {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    metadata: {
      component: {
        type: 'application',
        name: 'universal-cicd-vscode',
        version: '0.9.2',
        licenses: productLicense ? [{ license: { id: productLicense } }] : []
      }
    },
    components
  };
}

test('reports declared package license and package identity from VSIX SBOM', () => {
  const report = buildNotices(bom([{
    type: 'library',
    name: 'example-runtime',
    version: '2.1.0',
    purl: 'pkg:npm/example-runtime@2.1.0',
    licenses: [{ license: { id: 'Apache-2.0' } }]
  }]));

  assert.match(report, /universal-cicd-vscode/);
  assert.match(report, /Declared package license: MIT/);
  assert.match(report, /example-runtime/);
  assert.match(report, /Apache-2.0/);
  assert.match(report, /NOT DETERMINED BY THIS INVENTORY/);
});

test('keeps missing license metadata unresolved and does not infer root MIT', () => {
  const report = buildNotices(bom([{
    type: 'library',
    name: '@universal-cicd/contracts',
    version: '0.1.0',
    licenses: [],
    properties: [
      { name: 'universal-cicd:license:status', value: 'UNDECLARED_IN_PACKAGE_METADATA' },
      { name: 'universal-cicd:license:root-evidence', value: 'Root LICENSE is MIT; scope is not confirmed.' }
    ]
  }]));

  assert.match(report, /Declared license metadata: UNDECLARED/);
  assert.match(report, /BLOCKED \/ requires documented license scope/);
  assert.match(report, /Root LICENSE is MIT; scope is not confirmed/);
  assert.doesNotMatch(report, /Declared license metadata: MIT/);
});

test('ignores file hash entries and reports when no package components exist', () => {
  const report = buildNotices(bom([{ type: 'file', name: 'extension/out/index.js', hashes: [] }]));
  assert.match(report, /No non-file package components were recorded/);
  assert.doesNotMatch(report, /extension\/out\/index.js/);
});

test('rejects malformed or non-CycloneDX input', () => {
  assert.throws(() => buildNotices({ components: [] }), /CycloneDX SBOM/);
});
