/**
 * Generates a Netlify production deployment workflow.
 * The extension only writes the workflow; credentials stay in GitHub Actions Secrets.
 */
import { normalizeStaticSiteDirectory } from "./staticSiteWorkflow";

export function createNetlifyWorkflow(branchName = "main", publishDirectory = "dist"): string {
  const safeBranch = /^[A-Za-z0-9._/-]{1,100}$/.test(branchName) && !branchName.includes("..")
    ? branchName
    : "main";
  const safeDirectory = normalizeStaticSiteDirectory(publishDirectory) ?? "dist";

  return `name: Universal CI/CD — Netlify

on:
  pull_request:
    branches: [${safeBranch}]
  push:
    branches: [${safeBranch}]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: netlify-${"${{ github.ref }}"}
  cancel-in-progress: true

jobs:
  validate:
    name: Validate Netlify publish directory
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Verify publish directory
        run: test -d '${safeDirectory}'

  deploy:
    name: Deploy production to Netlify
    if: github.event_name != 'pull_request' && github.ref == 'refs/heads/${safeBranch}'
    needs: validate
    runs-on: ubuntu-latest
    environment:
      name: production
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Deploy to Netlify
        uses: nwtgck/actions-netlify@v3.0
        with:
          publish-dir: '${safeDirectory}'
          production-deploy: true
          github-token: ${"${{ secrets.GITHUB_TOKEN }}"}
          deploy-message: "Production deploy from GitHub Actions"
        env:
          NETLIFY_AUTH_TOKEN: ${"${{ secrets.NETLIFY_AUTH_TOKEN }}"}
          NETLIFY_SITE_ID: ${"${{ secrets.NETLIFY_SITE_ID }}"}
`;
}
