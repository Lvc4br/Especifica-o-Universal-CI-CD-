import { validateWorkflowGraph, type WorkflowGraphValidationIssue } from "./workflow-graph-validator";
export interface WorkflowGraphPlannedStep { id:string; name?:string; executable:string; args:string[]; cwd?:string; env?:Record<string,string>; timeoutSeconds?:number; continueOnError?:boolean; }
export interface WorkflowGraphPlannedJob { id:string; name?:string; dependencies:string[]; requiredCapabilities:string[]; timeoutSeconds?:number; continueOnError?:boolean; steps:WorkflowGraphPlannedStep[]; order:number; rationale:string; }
export interface WorkflowGraphPlan { schemaVersion:"1"; pipelineName:string; generatedFrom:"Universal Workflow Graph 1"; valid:true; executionMode:"plan-only"; jobs:WorkflowGraphPlannedJob[]; parallelGroups:string[][]; summary:{jobCount:number;stepCount:number;requiredCapabilities:string[]}; }
export interface WorkflowGraphPlanResult { valid:boolean; plan?:WorkflowGraphPlan; issues:WorkflowGraphValidationIssue[]; }
/** Deterministic, reviewable plan generator. Does not launch processes. */
export function generateWorkflowGraphPlan(value:unknown):WorkflowGraphPlanResult {
 const validation=validateWorkflowGraph(value); if(!validation.valid)return {valid:false,issues:validation.issues};
 const p=value as {name:string;jobs:Record<string,any>}, ids=Object.keys(p.jobs), deps:Record<string,string[]>={};
 for(const id of ids)deps[id]=[...(p.jobs[id].needs??[])];
 const remaining=new Set(ids),ordered:string[]=[];
 while(remaining.size){const ready=[...remaining].filter(id=>deps[id].every(d=>ordered.includes(d))).sort();if(!ready.length)return {valid:false,issues:[{code:"WORKFLOW_GRAPH_PLAN_CYCLE",path:"jobs",message:"Dependency cycle detected."}]};for(const id of ready){ordered.push(id);remaining.delete(id);}}
 const jobs=ordered.map((id,order)=>{const j=p.jobs[id];const steps=j.steps.map((s:any)=>({id:s.id,...(s.name!==undefined?{name:s.name}:{}),executable:s.run.executable,args:[...s.run.args],...(s.run.cwd!==undefined?{cwd:s.run.cwd}:{}),...(s.run.env!==undefined?{env:{...s.run.env}}:{}),...(s.timeoutSeconds!==undefined?{timeoutSeconds:s.timeoutSeconds}:{}),...(s.continueOnError!==undefined?{continueOnError:s.continueOnError}:{})}));
 return {id,...(j.name!==undefined?{name:j.name}:{}),dependencies:[...(j.needs??[])].sort(),requiredCapabilities:[...(j.runsOn??[])].sort(),...(j.timeoutSeconds!==undefined?{timeoutSeconds:j.timeoutSeconds}:{}),...(j.continueOnError!==undefined?{continueOnError:j.continueOnError}:{}),steps,order,rationale:j.needs?.length? "Scheduled after dependencies: "+[...j.needs].sort().join(", ")+".":"No dependencies; eligible at plan start. Stable lexical ordering resolves ties."};});
 const groups:string[][]=[],waveByJob:Record<string,number>={};for(const id of ordered){const ds=deps[id];const wave=ds.length?Math.max(...ds.map(d=>waveByJob[d]+1)):0;waveByJob[id]=wave;if(!groups[wave])groups[wave]=[];groups[wave].push(id);}
 const caps=[...new Set(jobs.flatMap(j=>j.requiredCapabilities))].sort();
 return {valid:true,issues:[],plan:{schemaVersion:"1",pipelineName:p.name,generatedFrom:"Universal Workflow Graph 1",valid:true,executionMode:"plan-only",jobs,parallelGroups:groups,summary:{jobCount:jobs.length,stepCount:jobs.reduce((n,j)=>n+j.steps.length,0),requiredCapabilities:caps}}};
}