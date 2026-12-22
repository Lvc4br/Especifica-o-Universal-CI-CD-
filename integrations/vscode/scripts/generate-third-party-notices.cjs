#!/usr/bin/env node
'use strict';

const fs = require('node:fs');

function licenseLabels(component) {
  return (component.licenses || []).map((entry) => {
    if (entry.license?.id) return entry.license.id;
    if (entry.license?.name) return entry.license.name;
    if (entry.expression) return entry.expression;
    return 'UNRECOGNIZED_LICENSE_ENTRY';
  });
}

function buildNotices(bom) {
  if (!bom || bom.bomFormat !== 'CycloneDX' || !Array.isArray(bom.components) || !bom.metadata?.component) {
    throw new Error('Input must be a CycloneDX SBOM with metadata.component and components[]');
  }

  const product = bom.metadata.component;
  const packages = bom.components
    .filter((component) => component.type !== 'file')
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const lines = [
    '# THIRD-PARTY NOTICES AND DISTRIBUTION LICENSE INVENTORY',
    '',
    '> Generated from the CycloneDX SBOM of the exact VSIX archive. This report is an inventory aid, not legal advice, a provenance determination, or approval for commercial distribution.',
    '',
    '## Product package',
    '',
    '- Name: ' + (product.name || 'NOT RECORDED'),
    '- Version: ' + (product.version || 'NOT RECORDED'),
    '- Declared package license: ' + (licenseLabels(product).join(', ') || 'NOT DECLARED'),
    '- The VSIX must retain its packaged `LICENSE.txt`; this report does not replace that file.',
    '',
    '## Packaged non-file components',
    ''
  ];

  if (packages.length === 0) {
    lines.push('No non-file package components were recorded in the VSIX-derived SBOM.', '');
  }

  for (const component of packages) {
    const labels = licenseLabels(component);
    const properties = new Map((component.properties || []).map((property) => [property.name, property.value]));
    lines.push('### ' + (component.name || 'Unnamed component'));
    lines.push('');
    lines.push('- Version: ' + (component.version || 'NOT RECORDED'));
    lines.push('- Package URL: ' + (component.purl || 'NOT RECORDED'));
    lines.push('- Declared license metadata: ' + (labels.length ? labels.join(', ') : 'UNDECLARED'));
    lines.push('- Third-party/first-party provenance: NOT DETERMINED BY THIS INVENTORY');
    if (!labels.length) {
      lines.push('- License status: BLOCKED / requires documented license scope and rights review.');
    }
    const status = properties.get('universal-cicd:license:status');
    if (status) lines.push('- SBOM license status: ' + status);
    const rootEvidence = properties.get('universal-cicd:license:root-evidence');
    if (rootEvidence) lines.push('- Root license evidence (not an attribution): ' + rootEvidence);
    lines.push('');
  }

  lines.push(
    '## Interpretation and limitations',
    '',
    '- Entries are derived from non-file components in the VSIX-scoped CycloneDX SBOM; files, platform APIs, and tools invoked from the host are not independently classified as third-party packages here.',
    '- An absent license field is not proof that a component is unlicensed. It is an unresolved metadata/rights question and must not be filled by inference.',
    '- This inventory does not verify source origin, authorship, contributor assignments, full license texts, NOTICE obligations, patent terms, trademarks, copyleft obligations, or compatibility with a sales model.',
    '- Before distribution, reconcile the exact VSIX contents with source manifests and complete license texts, then obtain and record human review of rights and applicable notices.',
    ''
  );
  return lines.join('\n');
}

if (require.main === module) {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) {
    console.error('Usage: node generate-third-party-notices.cjs <vsix-sbom.cdx.json> <THIRD_PARTY_NOTICES.md>');
    process.exit(2);
  }
  const bom = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  fs.writeFileSync(outputPath, buildNotices(bom), 'utf8');
  console.log('Generated distribution license inventory from VSIX SBOM.');
}

module.exports = { buildNotices };
