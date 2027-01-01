import type { Project, PartIssue } from "../mscad/index.ts";
import { protectedFinish, repairScope, type RepairData } from "./repair.ts";

// Stop on acceptance or a failed correction. Only another built program gets a new picture.
export async function reviewPictures<T extends {program:boolean}>(built:T,look:(current:T,attempt:number)=>Promise<T|undefined>){
  for(let attempt=1;built.program;attempt++){
    const next=await look(built,attempt);
    if(!next)break;
    built=next;
  }
  return built;
}

/** Only errors in the program itself: a dropped connection, a busy service or a cancelled run is not the model's to fix. */
export function canRepair(command:unknown,e:unknown):e is Error{
  return !!command&&typeof command==="object"&&"op" in command&&command.op==="program"
    &&e instanceof Error&&e.name!=="AbortError"&&!(e instanceof TypeError)&&e.cause!=="service";
}

export type Built={doc:Project;issues:PartIssue[]};

type FitMetrics={shortfallMm?:number;missingAreaMm2?:number;volumeMm3?:number};

export function repairProgress(issues:PartIssue[]){
  let failures=0;
  const fitMetrics:FitMetrics={};
  function add(key:keyof FitMetrics,value?:number){
    if(value!==undefined && Number.isFinite(value))
      fitMetrics[key]=(fitMetrics[key]??0)+Math.max(0,value);
  }
  for(const issue of issues){
    if(issue.status!=="failed")continue;
    const a=issue.assembly;
    const errors=a?.fitErrors?.length?a.fitErrors:a?.fit?[a.fit]:[];
    failures+=errors.length;
    if(!errors.length || a?.code==="SOLID_OVERLAP")failures++;
    for(const f of errors){
      if(f.reason==="DEPTH" && f.requiredDepthMm!==undefined && f.engagementMm!==undefined)
        add("shortfallMm",f.requiredDepthMm-f.engagementMm);
      if(f.reason==="CLEARANCE" && f.requiredClearanceMm!==undefined && f.gapMm!==undefined)
        add("shortfallMm",f.requiredClearanceMm-f.gapMm);
      if(f.reason==="CONTACT" || f.reason==="NO_ENTRY")add("shortfallMm",f.gapMm);
      if(f.reason==="PIN"){
        // Measured pin clearance already includes the off-axis displacement.
        add("shortfallMm",Math.max(f.offsetMm??0,(f.requiredClearanceMm??0)-(f.clearanceMm??0),
          (f.requiredDepthMm??0)-(f.engagementMm??0)));
      }
      add("missingAreaMm2",f.missingAreaMm2);
      add("volumeMm3",f.endpointVolumeMm3!==undefined?Math.max(f.volumeMm3??0,f.endpointVolumeMm3):f.volumeMm3);
    }
  }
  // Ignore numerical noise and summation order below the kernel's precision.
  for(const key of Object.keys(fitMetrics) as (keyof FitMetrics)[])
    fitMetrics[key]=Number(fitMetrics[key]!.toFixed(6));
  return {failures,fitMetrics};
}

export function betterDraft(now:ReturnType<typeof repairProgress> & {warnings:number},
  old:ReturnType<typeof repairProgress> & {warnings:number}){
  if(now.failures!==old.failures)return now.failures<old.failures;
  let better=false;
  for(const key of ["shortfallMm","missingAreaMm2","volumeMm3"] as const){
    const a=now.fitMetrics[key],b=old.fitMetrics[key];
    if(a===b)continue;
    if(a===undefined || b===undefined || a>b)return false;
    better=true;
  }
  return better || now.warnings<old.warnings;
}

function nextRepair(doc:Project,failures:PartIssue[],advanced:Set<string>,declined:Set<string>){
  // Traverse mounts and fit hosts before their consumers. Document order breaks
  // ties and the visited set also bounds cyclic or malformed references.
  const parts=new Map(doc.parts.map(p=>[p.id,p]));
  const failed=new Map(failures.map(i=>[i.part.id,i]));
  const seen=new Set<string>();
  const blocked=new Set([...declined].filter(id=>failed.has(id)));
  const ordered:PartIssue[]=[];
  function visit(id:string){
    const part=parts.get(id);
    if(!part || seen.has(id))return;
    seen.add(id);
    if(part.mount?.parent)visit(part.mount.parent);
    for(const fit of part.fits??[])visit(fit.host);
    if((part.mount?.parent && blocked.has(part.mount.parent)) || part.fits?.some(f=>blocked.has(f.host)))
      blocked.add(id);
    const issue=failed.get(id);
    if(issue)ordered.push(issue);
  }
  for(const part of doc.parts)if(failed.get(part.id)?.primary)visit(part.id);
  for(const part of doc.parts)visit(part.id);
  for(const issue of ordered){
    if(blocked.has(issue.part.id))continue;
    if(issue.error.fixedCut || issue.assembly?.code==="UNVERIFIED_FIT")continue;
    try{
      const scope=repairScope(doc,issue,!advanced.has(issue.part.id));
      if(!issue.assembly && protectedFinish(issue.part.features?.[scope.data.diagnostic.step-1]))continue;
      return {issue,scope};
    }catch(e){
      if(e!==issue.error)throw e;
    }
  }
  if(!declined.size)throw (ordered[0]??failures[0]).error;
}

export async function reviewProgram<T extends Built>(doc:Project,build:(candidate:unknown)=>Promise<T>,
  ask:((data:RepairData,attempt:number,error:PartIssue["error"],failures:number)=>Promise<unknown>)|undefined,check:()=>void){
  let candidate:unknown=doc;
  const advanced=new Set<string>();
  const declined=new Set<string>();
  let attempt=0;
  for(;;){
    check();
    const result=await build(candidate);
    check();
    if(!result.issues.length)return result;
    const failures=result.issues.filter(i=>i.status==="failed");
    if(!ask || !failures.length)throw (failures[0]??result.issues[0]).error;
    const progress=repairProgress(failures);
    for(;;){
      const selected=nextRepair(result.doc,failures,advanced,declined);
      if(!selected)throw Error("AI không có phương án sửa phù hợp. "+failures[0].error.message);
      const {issue,scope}=selected;
      if(issue.assembly && Object.keys(progress.fitMetrics).length)
        Object.assign(scope.data.diagnostic,{fitMetrics:progress.fitMetrics});
      if(failures.length>1)Object.assign(scope.data,{otherFailures:failures.filter(f=>f!==issue).map(f=>({
        partId:f.part.id,name:f.part.name,code:f.error.diagnostic?.code??f.assembly?.code,
        step:f.error.diagnostic?.step,stroke:f.error.diagnostic?.stroke,message:f.error.message,assembly:f.assembly
      }))});
      const patch=await ask(scope.data,++attempt,issue.error,progress.failures);
      check();
      if(patch===null){
        declined.add(issue.part.id);
        continue;
      }
      const next=scope.apply(patch);
      if("fitRepair" in scope.data && next.parts.find(p=>p.id===issue.part.id)?.xyz!==issue.part.xyz){
        if(advanced.has(issue.part.id))throw issue.error;
        advanced.add(issue.part.id);
      }
      candidate=next;
      break;
    }
  }
}
