/**
 * Generates a Vercel deployment workflow for an existing project directory.
 * Credentials are referenced only through GitHub Actions secrets.
 */
import { normalizeStaticSiteDirectory } from "./staticSiteWorkflow";

export function createVercelStaticWorkflow(branchName = "main", projectDirectory = "."): string {
  const safeBranch = /^[A-Za-z0-9._/-]{1,100}$/.test(branchName) && !branchName.includes("..")
    ? branchName
    : "main";
  const safeDirectory = normalizeStaticSiteDirectory(projectDirectory) ?? ".";

  return `name: Universal CI/CD — Vercel

on:
  pull_request:
    branches: [${safeBranch}]
  push:
    branches: [${safeBranch}]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: vercel-${"${{ github.ref }}"}
  cancel-in-progress: true

jobs:
  validate:
    name: Validate project configuration
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Verify project directory
        run: test -d '${safeDirectory}'

  deploy:
    name: Deploy production to Vercel
    if: github.event_name != 'pull_request' && github.ref == 'refs/heads/${safeBranch}'
    needs: validate
    runs-on: ubuntu-latest
    environment:
      name: production
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Deploy with Vercel
        uses: amondnet/vercel-action@v25
        with:
          vercel-token: ${"${{ secrets.VERCEL_TOKEN }}"}
          vercel-org-id: ${"${{ secrets.VERCEL_ORG_ID }}"}
          vercel-project-id: ${"${{ secrets.VERCEL_PROJECT_ID }}"}
          vercel-args: '--prod --yes'
          working-directory: '${safeDirectory}'
`;
}
