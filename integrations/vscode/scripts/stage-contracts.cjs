#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const extensionRoot = path.resolve(__dirname, "..");
const repositoryRoot = path.resolve(extensionRoot, "..", "..");
const contractRoot = path.join(repositoryRoot, "shared", "contracts");
const contractDist = path.join(contractRoot, "dist");
const contractManifest = path.join(contractRoot, "package.json");
const adapterCatalog = path.join(repositoryRoot, "Schemas", "adapter-catalog.json");
const destination = path.join(extensionRoot, "out", "node_modules", "@universal-cicd", "contracts");

if (!fs.existsSync(path.join(contractDist, "index.js")) || !fs.existsSync(path.join(contractDist, "index.d.ts"))) {
  console.error("Shared contracts are not built. Run the contracts workspace build first.");
  process.exit(2);
}
if (!fs.existsSync(contractManifest)) {
  console.error("Shared contracts package manifest is missing.");
  process.exit(2);
}

fs.mkdirSync(destination, { recursive: true });
fs.cpSync(contractDist, path.join(destination, "dist"), { recursive: true });
fs.copyFileSync(contractManifest, path.join(destination, "package.json"));
if (!fs.existsSync(adapterCatalog)) {
  console.error("Canonical adapter catalog is missing.");
  process.exit(2);
}
fs.copyFileSync(adapterCatalog, path.join(destination, "adapter-catalog.json"));
console.log("Shared contracts and canonical adapter catalog staged into extension output.");
