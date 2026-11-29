const test = require("node:test");
const assert = require("node:assert/strict");
const example = require("../../../Docs/examples/workflow-graph-python.json");
const {
  validateWorkflowGraph,
  generateWorkflowGraphPlan,
  analyzePipelineIntelligence
} = require("../dist/index.js");

test("official Workflow Graph Python example passes validation, planning and DAG analysis end to end", () => {
  const validation = validateWorkflowGraph(example);
  assert.equal(validation.valid, true, JSON.stringify(validation.issues));
  const planned = generateWorkflowGraphPlan(example);
  assert.equal(planned.valid, true);
  assert.equal(planned.plan.executionMode, "plan-only");
  assert.equal(planned.plan.generatedFrom, "Universal Workflow Graph 1");
  assert.equal(planned.plan.jobs.length, 1);
  assert.equal(planned.plan.jobs[0].steps.length, 2);
  assert.deepEqual(planned.plan.jobs[0].steps.map(step => step.executable), ["ruff", "python"]);
  const analysis = analyzePipelineIntelligence(planned.plan);
  assert.equal(analysis.valid, true);
  assert.deepEqual(analysis.analysis.parallelGroups, [["quality"]]);
  assert.equal(analysis.analysis.criticalPathLengthJobs, 1);
  assert.equal(analysis.analysis.mode, "analysis-only");
});
