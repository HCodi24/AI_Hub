import { z } from "zod";
import type { Feature, Project, Part, PartIssue, Sketch } from "../mscad/index.ts";
import { fields, strokeDefaults } from "./strokes.ts";

export const location=z.object({
  partId:z.string().uuid(),step:z.number().int().positive(),code:z.string(),sketchId:z.string().uuid().optional(),
  stroke:z.number().optional(),instance:z.number().optional(),contours:z.array(z.number()).optional(),
  errorMm:z.number().nonnegative().optional(),
}).passthrough();

export function protectedFinish(f:Feature|undefined){
  return (f?.kind==="fillet" || f?.kind==="chamfer") && !!(f.edges || f.vertical || f.optional!==undefined);
}

// Prefer a measured correction to changing a cut reference. Keep all diagnostics
// for the prompt, but select the actionable fit independently of backend order.
export function repairScope(doc:Project,issue:PartIssue,canAdvance=true){
  const assembly=issue.assembly;
  if(!assembly?.fitErrors?.length)return scopeFor(doc,issue,canAdvance);
  const errors=[...assembly.fitErrors].sort((a,b)=>a.index-b.index || a.reason.localeCompare(b.reason));
  let fallback;
  for(const fit of errors){
    try{
      const scope=scopeFor(doc,{...issue,assembly:{...assembly,fit,fitErrors:errors}},canAdvance);
      if("fitRepair" in scope.data && (scope.data.fitRepair.canAdjust || scope.data.fitRepair.advanceLimit))return scope;
      fallback??=scope;
    }catch(e){
      if(e!==issue.error)throw e;
    }
  }
  if(!fallback)throw issue.error;
  return fallback;
}

/** Only the failed operation and its private, unconstrained sketch can be patched. */
function scopeFor(doc:Project,issue:PartIssue,canAdvance:boolean){
  const {error,part}=issue;
  if(issue.assembly){
    const assembly=issue.assembly;
    if(assembly.code==="INVALID_FIT" || assembly.fit){
      const failure=assembly.fit;
      if(!failure || assembly.code==="UNVERIFIED_FIT" ||
         ["SLIDE","HINGE_AXIS","UNMEASURED"].includes(failure.reason) ||
         part.id!==assembly.partId || !doc.parts.includes(part))throw error;
      if(failure.reason==="TRAVEL"){
        const movingSteps=[...new Set(failure.movingSteps??[])].sort((a,b)=>a-b);
        if(assembly.locked!==false || !movingSteps.length || part.profileLocks ||
          doc.bindings?.some(b=>b.id===part.id))throw error;
        const travelSketches:Sketch[]=[];
        const seen=new Set<string>();
        for(const s of movingSteps){
          const feat=part.features?.[s-1];
          if(!feat || !["extrude","fuse","revolve"].includes(feat.kind) || !feat.sketch || feat.second ||
            protectedFinish(feat))throw error;
          const sk=doc.sketches?.find(q=>q.id===feat.sketch);
          if(!sk || sk.constraints?.length || sk.outline?.length || doc.bindings?.some(b=>b.id===sk.id) ||
            doc.parts.some(p=>p.features?.some((f,k)=>(p!==part || !movingSteps.includes(k+1)) &&
              (f.sketch===sk.id || f.second===sk.id)) || p.fits?.some(f=>f.sketch===sk.id)))throw error;
          if(!seen.has(sk.id)){seen.add(sk.id);travelSketches.push(sk);}
        }
        const editableIds=new Set(travelSketches.map(s=>s.id));
        const obstaclePart=doc.parts.find(p=>p.id===failure.obstacle);
        const obstacleSketchIds=new Set<string>();
        if(obstaclePart?.features?.[0]?.sketch)obstacleSketchIds.add(obstaclePart.features[0].sketch);
        for(const f of part.fits??[])if(f.host===obstaclePart?.id && f.sketch)obstacleSketchIds.add(f.sketch);
        const obstacleSketches=doc.sketches?.filter(s=>obstacleSketchIds.has(s.id))
          .map(s=>({id:s.id,name:s.name,plane:s.plane,strokes:s.strokes}))??[];
        const hingeIndices=failure.hingeIndices??[failure.index];
        const hinges=hingeIndices.map(k=>part.fits?.[k]).filter((f):f is NonNullable<typeof f>=>!!f).map(f=>{
          const bore=doc.sketches?.find(s=>s.id===f.sketch);
          return {host:f.host,feature:f.feature,angle:f.angle,clearance:f.clearance,depth:f.depth,
            bore:bore?{id:bore.id,plane:bore.plane,strokes:bore.strokes}:undefined};
        });
        const diagnostic={partId:part.id,code:assembly.code,step:movingSteps[0],instance:failure.index+1};
        const data={diagnostic,part,assembly,travelRepair:{
          movingSteps,
          sketches:travelSketches.map(s=>({id:s.id,name:s.name,plane:s.plane,strokes:s.strokes})),
          hinges,
          obstacle:obstaclePart?{id:obstaclePart.id,name:obstaclePart.name,xyz:obstaclePart.xyz,yaw:obstaclePart.yaw,
            sketches:obstacleSketches}:undefined,
          collision:{angle:failure.angle,volumeMm3:failure.volumeMm3,pointMm:failure.pointMm,
            endpointAngle:part.fits?.[failure.index]?.angle,endpointVolumeMm3:failure.endpointVolumeMm3,
            reverseAngle:failure.reverseAngle,reverseVolumeMm3:failure.reverseVolumeMm3}
        }};
        function apply(input:unknown){
          const patch=z.object({
            op:z.literal("repair"),partId:z.literal(part.id),step:z.literal(diagnostic.step),
            sketches:z.array(z.object({
              id:z.string().uuid(),
              strokes:z.array(fields.transform(strokeDefaults)).min(1).max(1000),
              plane:z.object({origin:z.array(z.number()),normal:z.array(z.number())}).strict().optional()
            }).strict()).min(1).max(travelSketches.length)
          }).strict().safeParse(input);
          if(!patch.success)throw Error("AI sửa ngoài phạm vi cho phép. Đã giữ nguyên bản dựng trước.");
          const edits=new Map<string,typeof patch.data.sketches[number]>();
          for(const edit of patch.data.sketches){
            if(!editableIds.has(edit.id) || edits.has(edit.id))
              throw Error("AI sửa ngoài phạm vi cho phép. Đã giữ nguyên bản dựng trước.");
            edits.set(edit.id,edit);
          }
          const next={...doc,sketches:doc.sketches?.map(s=>{
            const edit=edits.get(s.id);
            return edit?{...s,strokes:edit.strokes,plane:edit.plane?{...s.plane,...edit.plane}:s.plane}:s;
          })};
          if(JSON.stringify(next)===JSON.stringify(doc))throw error;
          return next;
        }
        return {data,apply};
      }
      const fit=part.fits?.[failure.index],host=doc.parts.find(p=>p.id===fit?.host);
      if(!fit?.feature || !host || fit.kind==="contact")throw error;
      const step=fit.feature;
      const diagnostic={partId:part.id,code:assembly.code,step,instance:failure.index+1};
      const boreFit=fit.kind==="hinge" || fit.kind==="through" || fit.kind==="clearance";
      const cuts=host.features?.flatMap((f,i)=>{
        if(f.kind!=="cut" || !f.sketch || (fit.kind==="through" && f.support!=="through") ||
          part.fits?.some((other,k)=>k!==failure.index && other.host===host.id && other.feature===i+1))return [];
        const candidate=doc.sketches?.find(s=>s.id===f.sketch);
        if(boreFit && candidate && !candidate.strokes.some(s=>s.kind==="circle" && !s.construction))return [];
        return [{feature:i+1,sketch:f.sketch}];
      })??[];
      const sketch=doc.sketches?.find(s=>s.id===fit.sketch);
      const stroke=sketch?.strokes[0];
      const editable=failure.reason==="PIN" && sketch && stroke?.kind==="circle" && sketch.strokes.length===1 &&
        !stroke.grid && !stroke.construction && !sketch.constraints?.length && !sketch.outline?.length &&
        !doc.bindings?.some(b=>b.id===sketch.id) && !host.mount?.fixed &&
        !doc.parts.some(p=>p.features?.some((f,k)=>(p!==host || k!==step-1) && (f.sketch===sketch.id || f.second===sketch.id)) ||
          p.fits?.some(other=>other!==fit && other.sketch===sketch.id));
      const wrongCut=failure.reason==="REFERENCE" || failure.reason==="NO_ENTRY" ||
        (failure.reason==="PIN" && (failure.offsetMm??Infinity)>0.05);
      const alternatives=wrongCut?cuts.filter(c=>c.feature!==step || c.sketch!==fit.sketch):[];
      const canAdjust=editable && failure.delta && failure.pinDiameterMm!==undefined &&
        ((failure.offsetMm??0)>0.05 || (failure.clearanceMm??0)<(fit.clearance??0));
      const shortfall=(failure.requiredDepthMm??0)-(failure.engagementMm??0);
      const advanceLimit=canAdvance && fit.kind==="latch" && fit.slideAxis && fit.travel &&
        ["NO_ENTRY","DEPTH"].includes(failure.reason) && assembly.locked===false &&
        !part.mount && !part.profileLocks && !doc.bindings?.some(b=>b.id===part.id) &&
        !doc.parts.some(p=>p.mount?.parent===part.id || p.fits?.some(f=>f.host===part.id))
        ?Math.min(Math.abs(fit.travel),failure.reason==="DEPTH"?Math.max(0,Number(shortfall.toFixed(6))):Infinity):0;
      if(!alternatives.length && !canAdjust && !advanceLimit)throw error;
      const data={diagnostic,part,assembly,fitRepair:{fit,alternatives,canAdjust:!!canAdjust,advanceLimit,
        profiles:doc.sketches?.filter(s=>cuts.some(c=>c.sketch===s.id)).map(s=>({id:s.id,plane:s.plane,strokes:s.strokes}))}};
      function apply(input:unknown){
        const patch=z.object({op:z.literal("repair"),partId:z.literal(part.id),step:z.literal(step),
          fit:z.union([z.object({feature:z.number().int()}).strict(),z.object({alignBore:z.literal(true)}).strict(),
            z.object({advanceMm:z.number().positive().max(advanceLimit)}).strict()])}).strict().parse(input);
        const edit=patch.fit;
        if("advanceMm" in edit){
          if(!fit?.slideAxis || !fit.travel || !advanceLimit)throw error;
          const xyz:Part["xyz"]=[...part.xyz];
          const axis={X:0,Y:1,Z:2}[fit.slideAxis];
          xyz[axis]-=Math.sign(fit.travel)*edit.advanceMm;
          if(Math.abs(xyz[axis])>1e7)throw error;
          return {...doc,parts:doc.parts.map(p=>p===part?{...p,xyz}:p)};
        }
        if("feature" in edit){
          const target=alternatives.find(c=>c.feature===edit.feature);
          if(!target)throw error;
          return {...doc,parts:doc.parts.map(p=>p!==part?p:{...p,fits:p.fits?.map((v,k)=>k===failure!.index?{...v,...target}:v)})};
        }
        if(!canAdjust || !stroke || !failure?.delta || !failure.pinDiameterMm)throw error;
        const a=[stroke.a[0]+failure.delta[0],stroke.a[1]+failure.delta[1]];
        const radius=Math.max(Math.hypot(stroke.b[0]-stroke.a[0],stroke.b[1]-stroke.a[1]),failure.pinDiameterMm/2+(fit?.clearance??0));
        return {...doc,sketches:doc.sketches?.map(s=>s!==sketch?s:{...s,strokes:[{...stroke,a,b:[a[0]+radius,a[1]]}]})};
      }
      return {data,apply};
    }
    if(assembly.code==="UNVERIFIED_FIT" || assembly.locked || !assembly.targets.length || part.id!==assembly.partId || !doc.parts.includes(part))throw error;
    const diagnostic={partId:part.id,code:assembly.code,step:1};
    const data={diagnostic,part,assembly};
    function apply(input:unknown){
      const mm=z.number().min(-1e7).max(1e7),vector=z.tuple([mm,mm,mm]);
      const patch=z.object({op:z.literal("repair"),partId:z.literal(part.id),step:z.literal(1),
        mount:z.object({parent:z.string().uuid(),kind:z.enum(["concentric","distance","plane"]),
          offset:vector,rotation:vector,value:mm,fixed:z.literal(false)}).strict()}).strict().safeParse(input);
      if(!patch.success)throw error;
      const {mount}=patch.data;
      if(!assembly.targets.some(t=>t.id===mount.parent) ||
        (assembly.code==="UNSEATED_FILTER" && mount.kind!=="concentric") ||
        JSON.stringify(part.mount)===JSON.stringify(mount))throw error;
      return {...doc,parts:doc.parts.map(p=>p===part?{...p,mount}:p)};
    }
    return {data,apply};
  }
  const parsed=location.safeParse("diagnostic" in error?error.diagnostic:null);
  if(!parsed.success || parsed.data.partId!==part.id || !doc.parts.includes(part))throw error;
  const diagnostic=parsed.data;
  const {step,sketchId}=diagnostic;
  const feature=part.features?.[step-1];
  if(!feature || (sketchId && sketchId!==feature.sketch && sketchId!==feature.second))throw error;
  const refs=[feature.sketch,feature.second,part.features?.[0].sketch];
  if(diagnostic.code==="CUT_NO_EFFECT") {
    for(const prior of part.features?.slice(0,step-1)??[]){
      if(prior.kind==="cut" || prior.kind==="fuse" || prior.kind==="revolvecut")refs.push(prior.sketch);
    }
  }
  const sketches=doc.sketches?.filter(s=>refs.includes(s.id));
  const sketch=sketches?.find(s=>s.id===sketchId);
  const editable=sketch && !sketch.constraints?.length && !sketch.outline?.length &&
    !doc.bindings?.some(b=>b.id===sketchId) && !doc.parts.some(p=>p.features?.some((f,i)=>
      (p!==part || i!==step-1) && (f.sketch===sketchId || f.second===sketchId)));
  const prefix="features."+(step-1)+".";
  const locked=doc.bindings?.filter(b=>b.id===part.id && b.field.startsWith(prefix))
    .map(b=>b.field.slice(prefix.length).split(".")[0])??[];
  const parent=doc.parts.find(p=>p.id===part.mount?.parent);
  const data={diagnostic,part,sketches,locked,editableSketch:editable?sketchId:null,
    parent:parent && {id:parent.id,xyz:parent.xyz,yaw:parent.yaw,mount:parent.mount}};
  function apply(input:unknown){
    if(protectedFinish(feature))throw error;
    const patch=z.object({
      op:z.literal("repair"),partId:z.literal(part.id),step:z.literal(step),
      feature:z.object({value:z.number(),support:z.enum(["fixed","end","through"]),axis:z.number(),
        points:z.array(z.array(z.number()))}).partial().strict().optional(),
      sketch:z.object({id:z.literal(sketchId??""),strokes:z.array(fields.transform(strokeDefaults)).min(1).max(1000).optional(),
        plane:z.object({origin:z.array(z.number()),normal:z.array(z.number())}).strict().optional()}).strict().optional()
    }).strict().safeParse(input);
    if(!patch.success || (patch.data.sketch && !editable) || locked.some(k=>Object.hasOwn(patch.data.feature??{},k)))
      throw Error("AI sửa ngoài phạm vi cho phép. Đã giữ nguyên bản dựng trước.");
    const {feature:change,sketch:edit}=patch.data;
    // Legacy all-edge finishes allowed only an unbound size adjustment.
    if((feature?.kind==="fillet" || feature?.kind==="chamfer") &&
      (edit || !change || Object.keys(change).length!==1 || change.value===undefined ||
       change.value<0.001 || change.value>1e6))throw error;
    const next={...doc,
      parts:doc.parts.map(p=>p!==part?p:{...p,features:p.features?.map((f,i)=>i===step-1?{...f,...change}:f)}),
      sketches:doc.sketches?.map(s=>s!==sketch || !edit?s:{...s,strokes:edit.strokes??s.strokes,plane:{...s.plane,...edit.plane}})
    };
    if(JSON.stringify(next)===JSON.stringify(doc))throw error;
    return next;
  }
  return {data,apply};
}

export type RepairData=ReturnType<typeof repairScope>["data"];
