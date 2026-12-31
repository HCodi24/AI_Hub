// Offline comparison for archived mesh fixtures and legacy OCCT test servers only.
import {formatMeasurement} from "../src/lib/cad/cad-program/index.ts";
function outsideTolerance(size,expected){
  return expected?.some((n,i)=>Math.abs(n-size[i])>Math.max(.05,Math.min(2,n*.01)))??false;
}

export function meshVerdict(items,bounds,expected,expectedPart){
  const target=expectedPart?bounds?.perPart?.[items.findIndex(i=>i.part.id===expectedPart)]:bounds;
  return target && outsideTolerance(dimensions(target),expected)?"mismatch":"built";
}

// A positive distance between bounding boxes proves separation. Overlap does not prove contact.
function gapBetween(a,b){
  return Math.hypot(...a.min.map((v,i)=>Math.max(0,v-b.max[i],b.min[i]-a.max[i])));
}
function dimensions(bounds){return bounds.max.map((n,i)=>n-bounds.min[i]);}

export function verifyGeometry(items,bounds,expected,expectedPart){
  const target=expectedPart?bounds.perPart?.[items.findIndex(i=>i.part.id===expectedPart)]:bounds;
  if(!target)throw Error("Thiếu chi tiết cần kiểm tra kích thước.");
  const size=dimensions(target),boxes=bounds.perPart??[];
  const edges=size.flatMap((v,i)=>{
    if(!expected || !outsideTolerance([v],[expected[i]]))return [];
    const side=(k)=>boxes.flatMap((b,j)=>(expectedPart?items[j].part.id===expectedPart:b[k][i]===target[k][i])?[items[j].part.id]:[]);
    return [{axis:"XYZ"[i],min:side("min"),max:side("max")}];
  });
  const details=boxes.flatMap((b,j)=>{
    const id=items[j].part.id;
    const axes=edges.filter(e=>e.min.includes(id)||e.max.includes(id)).map(e=>e.axis);
    const gap=boxes.length>1?Math.min(...boxes.map((c,k)=>j===k?Infinity:gapBetween(b,c))):0;
    return axes.length||gap>.05?[{id,axes,gap}]:[];
  });
  const deviation=Math.max(0,...expected?.map((v,i)=>Math.abs(v-size[i]))??[]);
  return formatMeasurement(items,{size,overall:dimensions(bounds),edges,details,deviation:deviation>.05?deviation:0,status:edges.length?"mismatch":"built"},expected,expectedPart);
}
