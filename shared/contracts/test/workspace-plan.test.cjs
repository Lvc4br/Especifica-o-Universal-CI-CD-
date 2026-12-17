const test = require("node:test");
const assert = require("node:assert/strict");
const { validateWorkspacePlan } = require("../dist/workspace-plan.js");

const validPlan = {
  schemaVersion: 1,
  generatedBy: "universal-cicd-native-planner",
  mode: "declarative-only",
  technologyCount: 1,
  existingCi: ["GitHub Actions"],
  steps: [{
    id: "node-quality-review",
    title: "Review quality scripts",
    category: "quality",
    status: "review-required",
    rationale: "Review the declared scripts before any execution.",
    evidence: ["package.json"],
    requiredTools: ["Node.js"],
    executionEnabled: false,
    approvalRequired: true
  }],
  warnings: ["No scripts or builds were executed."]
};

test("accepts a valid declarative-only workspace plan", () => {
  assert.deepEqual(validateWorkspacePlan(validPlan), { valid: true, issues: [] });
});

test("rejects execution enabled or approval omitted", () => {
  const execution = validateWorkspacePlan({
    ...validPlan,
    steps: [{ ...validPlan.steps[0], executionEnabled: true }]
  });
  assert.ok(execution.issues.some(issue => issue.code === "WORKSPACE_PLAN_EXECUTION"));
  const approval = validateWorkspacePlan({
    ...validPlan,
    steps: [{ ...validPlan.steps[0], approvalRequired: false }]
  });
  assert.ok(approval.issues.some(issue => issue.code === "WORKSPACE_PLAN_APPROVAL"));
});

test("rejects duplicate IDs, unknown fields and unsupported modes", () => {
  const result = validateWorkspacePlan({
    ...validPlan,
    mode: "execute",
    unexpected: true,
    steps: [validPlan.steps[0], validPlan.steps[0]]
  });
  assert.ok(result.issues.some(issue => issue.code === "WORKSPACE_PLAN_MODE"));
  assert.ok(result.issues.some(issue => issue.code === "WORKSPACE_PLAN_UNKNOWN_FIELD"));
  assert.ok(result.issues.some(issue => issue.code === "WORKSPACE_PLAN_DUPLICATE_STEP"));
});

test("rejects malformed categories and oversized collections", () => {
  assert.ok(validateWorkspacePlan({
    ...validPlan,
    steps: [{ ...validPlan.steps[0], category: "deploy" }]
  }).issues.some(issue => issue.code === "WORKSPACE_PLAN_CATEGORY"));
  assert.ok(validateWorkspacePlan({ ...validPlan, steps: Array(501).fill(validPlan.steps[0]) }).issues.some(issue => issue.code === "WORKSPACE_PLAN_STEPS"));
});

test("does not mutate the supplied plan", () => {
  const input = structuredClone(validPlan);
  const before = JSON.stringify(input);
  validateWorkspacePlan(input);
  assert.equal(JSON.stringify(input), before);
});
