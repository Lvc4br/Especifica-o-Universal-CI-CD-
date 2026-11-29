const test=require("node:test");const assert=require("node:assert/strict");const {validateWorkflowGraph}=require("../dist/workflow-graph-validator.js");
const good={version:"1",name:"demo",jobs:{a:{steps:[{id:"run",run:{executable:"node",args:["--version"]}}]},b:{needs:["a"],steps:[{id:"test",run:{executable:"npm",args:["test"]}}]}}};
test("accepts valid pipeline",()=>assert.equal(validateWorkflowGraph(good).valid,true));
test("rejects unsupported version",()=>assert.ok(validateWorkflowGraph({...good,version:"2"}).issues.some(x=>x.code==="WORKFLOW_GRAPH_VERSION")));
test("rejects unknown fields",()=>assert.ok(validateWorkflowGraph({...good,foo:true}).issues.some(x=>x.code==="WORKFLOW_GRAPH_UNKNOWN_FIELD")));
test("rejects unknown dependency",()=>assert.ok(validateWorkflowGraph({...good,jobs:{a:{needs:["missing"],steps:good.jobs.a.steps}}}).issues.some(x=>x.code==="WORKFLOW_GRAPH_UNKNOWN_DEPENDENCY")));
test("detects dependency cycle",()=>assert.ok(validateWorkflowGraph({...good,jobs:{a:{needs:["b"],steps:good.jobs.a.steps},b:{needs:["a"],steps:good.jobs.b.steps}}}).issues.some(x=>x.code==="WORKFLOW_GRAPH_CYCLE")));
test("rejects unsafe malformed args",()=>assert.ok(validateWorkflowGraph({...good,jobs:{a:{steps:[{id:"x",run:{executable:"node",args:"--version"}}]}}}).issues.some(x=>x.code==="WORKFLOW_GRAPH_ARGS")));
test("rejects duplicate step IDs",()=>assert.ok(validateWorkflowGraph({...good,jobs:{a:{steps:[{id:"x",run:{executable:"node",args:[]}},{id:"x",run:{executable:"node",args:[]}}]}}}).issues.some(x=>x.code==="WORKFLOW_GRAPH_DUPLICATE_STEP")));
test("rejects empty jobs",()=>assert.equal(validateWorkflowGraph({version:"1",name:"empty",jobs:{}}).valid,false));

test("rejects duplicate dependency IDs to match the Workflow Graph schema",()=>{
 const value={version:"1",name:"duplicates",jobs:{a:{steps:[{id:"s",run:{executable:"node",args:[]}}]},b:{needs:["a","a"],steps:[{id:"t",run:{executable:"node",args:[]}}]}}};
 assert.ok(validateWorkflowGraph(value).issues.some(x=>x.code==="WORKFLOW_GRAPH_DUPLICATE_DEPENDENCY"));
});
test("rejects duplicate required capabilities to match the Workflow Graph schema",()=>{
 const value={version:"1",name:"duplicates",jobs:{a:{runsOn:["linux","linux"],steps:[{id:"s",run:{executable:"node",args:[]}}]}}};
 assert.ok(validateWorkflowGraph(value).issues.some(x=>x.code==="WORKFLOW_GRAPH_DUPLICATE_CAPABILITY"));
});
test("rejects invalid job identifiers and more than 500 jobs",()=>{
 const invalidId={version:"1",name:"invalid",jobs:{"bad.id":{steps:[{id:"s",run:{executable:"node",args:[]}}]}}};
 assert.ok(validateWorkflowGraph(invalidId).issues.some(x=>x.code==="WORKFLOW_GRAPH_JOB_ID"));
 const jobs={};for(let i=0;i<501;i++)jobs["job_"+i]={steps:[{id:"s",run:{executable:"node",args:[]}}]};
 assert.ok(validateWorkflowGraph({version:"1",name:"large",jobs}).issues.some(x=>x.code==="WORKFLOW_GRAPH_JOB_LIMIT"));
});

test("rejects whitespace-only pipeline names and executables",()=>{
 assert.ok(validateWorkflowGraph({...good,name:"   "}).issues.some(x=>x.code==="WORKFLOW_GRAPH_NAME"));
 const value={version:"1",name:"demo",jobs:{a:{steps:[{id:"s",run:{executable:"   ",args:[]}}]}}};
 assert.ok(validateWorkflowGraph(value).issues.some(x=>x.code==="WORKFLOW_GRAPH_EXECUTABLE"));
});

test("rejects more than 100 steps in one job",()=>{
 const steps=Array.from({length:101},(_,i)=>({id:"step_"+i,run:{executable:"node",args:[]}}));
 const value={version:"1",name:"too-many-steps",jobs:{a:{steps}}};
 assert.ok(validateWorkflowGraph(value).issues.some(x=>x.code==="WORKFLOW_GRAPH_STEP_LIMIT"));
});

test("rejects UPS Adapter Pipeline 1.0 documents instead of misidentifying them as Workflow Graph", () => {
 const adapterPipeline = {
  schemaVersion: "1.0",
  kind: "universal-pipeline",
  project: { name: "python-quality" },
  steps: [{ id: "python-tests", name: "Python tests", adapter: "python-tests" }]
 };
 const result = validateWorkflowGraph(adapterPipeline);
 assert.equal(result.valid, false);
 assert.ok(result.issues.some(issue => issue.code === "WORKFLOW_GRAPH_VERSION"));
 assert.ok(result.issues.some(issue => issue.code === "WORKFLOW_GRAPH_JOBS"));
});

const fs = require("node:fs");
const path = require("node:path");

test("keeps the two public pipeline fixtures and schemas explicitly separate", () => {
 const graphFixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../Docs/examples/workflow-graph-python.json"), "utf8"));
 const adapterFixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../Docs/examples/ups-python.json"), "utf8"));
 const graphSchema = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../workflow-graph.schema.json"), "utf8"));
 const adapterSchema = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../Schemas/ups.schema.json"), "utf8"));

 assert.equal(validateWorkflowGraph(graphFixture).valid, true);
 assert.equal(validateWorkflowGraph(adapterFixture).valid, false);
 assert.deepEqual(graphSchema.required, ["version", "name", "jobs"]);
 assert.equal(graphSchema.properties.version.const, "1");
 assert.deepEqual(adapterSchema.required, ["schemaVersion", "kind", "project", "steps"]);
 assert.equal(adapterSchema.properties.schemaVersion.const, "1.0");
});
