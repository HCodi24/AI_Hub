import type { Constraint, Stroke } from "./mscad";

export const labels = {
  width:"Rộng X", height:"Cao Y",
  horizontal:"Ngang", vertical:"Đứng", fix:"Khóa điểm đầu / tâm",
  length:"Chiều dài", radius:"Bán kính", diameter:"Đường kính", angle:"Góc",
  parallel:"Song song", perpendicular:"Vuông góc", equal:"Bằng nhau", coincident:"Trùng điểm",
  concentric:"Đồng tâm", tangent:"Tiếp tuyến", distance:"Khoảng cách",
};
export type Rule = Constraint["kind"];
export const linear = (s:Stroke) => s.kind==="line" || s.kind==="slot";
const radial = (s:Stroke) => s.kind==="circle" || s.kind==="arc";
export function options(a:Stroke,b?:Stroke): Rule[] {
  if (!b) {
    if (a.kind==="rect") return ["width","height","fix"];
    if (linear(a)) return ["horizontal","vertical","length","angle","fix"];
    if (radial(a)) return ["radius","diameter","fix"];
    return ["fix"];
  }
  const out:Rule[]=["coincident","distance"];
  if(linear(a)&&linear(b)) out.push("parallel","perpendicular","equal","angle");
  if(radial(a)&&radial(b)) out.push("concentric","equal");
  if((a.kind==="circle" && (linear(b)||b.kind==="circle")) || (linear(a)&&b.kind==="circle")) out.push("tangent");
  return out;
}
export function remap(before:Stroke[],after:Stroke[],rules:Constraint[]):Constraint[] {
  const map=new Map(after.map((s,i)=>[s,i]));
  return rules.flatMap(c=>{
    const i=map.get(before[c.i]), j=c.j===undefined ? undefined : map.get(before[c.j]);
    return i===undefined || (c.j!==undefined && j===undefined) ? [] : [{...c,i,j}];
  });
}
export interface Diagnostics { free:number; redundant:number }
export async function solve(strokes:Stroke[], constraints:Constraint[], signal:AbortSignal, pin?:number) {
  if (!constraints.length) return {strokes, free:strokes.reduce((n,s)=>n+(s.kind==="circle"?3:s.kind==="slot"||s.kind==="arc"?5:4),0), redundant:0};
  const response=await fetch("/api/cad/sketch/solve",{
    method:"POST",headers:{"Content-Type":"application/json"},signal,
    body:JSON.stringify({strokes,constraints,pin}),
  });
  if([404,405].includes(response.status)) throw Error("Cần khởi động lại backend MutiS để dùng ràng buộc.");
  if(response.status===503) throw Error("Bộ giải đang bận. Hãy thử lại.");
  if(!response.ok) throw Error("Ràng buộc xung đột hoặc không hội tụ. Đã giữ hình cũ.");
  const result:Diagnostics & {points:[Stroke["a"],Stroke["b"]][]}=await response.json();
  return {free:result.free,redundant:result.redundant,
    strokes:strokes.map((s,i)=>({...s,a:result.points[i][0],b:result.points[i][1]}))};
}
