import type { Sketch, Stroke } from "./mscad";

export type Point = Stroke["a"];
export type Plane = Sketch["plane"];
type Vec = Plane["origin"];
export const planes: Plane[] = [
  {label:"XY",origin:[0,0,0],normal:[0,0,1]},
  {label:"XZ",origin:[0,0,0],normal:[0,-1,0]},
  {label:"YZ",origin:[0,0,0],normal:[1,0,0]},
];
export function frame({normal:[x,y,z],origin}:Plane) {
  const h = Math.hypot(x,y);
  const u:Vec = h < 1e-8 ? [1,0,0] : [-y/h,x/h,0];
  const v:Vec = [-z*u[1],z*u[0],x*u[1]-y*u[0]];
  return {
    world: ([a,b]:Point):Vec => origin.map((value,i)=>value+a*u[i]+b*v[i]) as Vec,
    local: (p:Vec):Point => [u,v].map(axis=>axis.reduce((s,k,i)=>s+k*(p[i]-origin[i]),0)) as Point,
  };
}
export const distance = (a:Point,b:Point) => Math.hypot(b[0]-a[0],b[1]-a[1]);
const sub = (a:Point,b:Point):Point => [a[0]-b[0],a[1]-b[1]];
const cross = (a:Point,b:Point) => a[0]*b[1]-a[1]*b[0];
const add = (p:Point,d:Point,t:number):Point => [p[0]+d[0]*t,p[1]+d[1]*t];
export function polar(p:Point,r:number,t:number):Point {
  return [p[0]+r*Math.cos(t),p[1]+r*Math.sin(t)];
}
/** One stroke per copy of a `grid` stroke, for drawing it on screen. */
export function instances(s:Stroke):Stroke[] {
  const [columns,rows,u,v]=s.grid??[1,1,0,0];
  return Array.from({length:columns*rows},(_,i)=>{
    const d:Point=[(i%columns)*u,Math.floor(i/columns)*v];
    return {...s,grid:undefined,a:[s.a[0]+d[0],s.a[1]+d[1]],b:[s.b[0]+d[0],s.b[1]+d[1]]};
  });
}
export function pathPoints(s:Stroke):Point[] {
  const {a,b,kind} = s;
  const r = distance(a,b), t = Math.atan2(b[1]-a[1],b[0]-a[0]);
  if (kind==="line") return [a,b];
  if (kind==="bezier" && s.controls) {
    const [c,d]=s.controls;
    // Display samples only. The native kernel receives the original control points.
    return Array.from({length:129},(_,i)=>{
      const t=i/128, u=1-t;
      const at=(k:0|1)=>u**3*a[k]+3*u*u*t*c[k]+3*u*t*t*d[k]+t**3*b[k];
      return [at(0),at(1)] as Point;
    });
  }
  if (kind==="rect") return [a,[b[0],a[1]],b,[a[0],b[1]],a];
  if (kind==="slot") {
    const end = (p:Point,start:number)=>Array.from({length:49},(_,i)=>polar(p,s.width/2,start+i*Math.PI/48));
    const pts = [...end(a,t+Math.PI/2),...end(b,t-Math.PI/2)];
    return [...pts,pts[0]];
  }
  const count = kind==="polygon" ? s.sides : 128;
  const sweep = kind==="arc" ? s.sweep*Math.PI/180 : 2*Math.PI;
  return Array.from({length:count+1},(_,i)=>polar(a,r,t+sweep*i/count));
}
export function anchors(s:Stroke):Point[] {
  const {a,b,kind}=s;
  if(kind==="line" || kind==="slot") return [a,b,[(a[0]+b[0])/2,(a[1]+b[1])/2]];
  if(kind==="arc") return [a,b,pathPoints(s).at(-1)!];
  if(kind==="bezier") return [a,b];
  if(kind==="circle") return [a,b,...[0,1,2,3].map(i=>polar(a,distance(a,b),i*Math.PI/2))];
  return pathPoints(s).slice(0,-1);
}
export function mirror(s:Stroke,axis:0|1):Stroke {
  const flip = (p:Point):Point => axis===0 ? [p[0],-p[1]] : [-p[0],p[1]];
  if(s.controls) return {...s,a:flip(s.a),b:flip(s.b),controls:[flip(s.controls[0]),flip(s.controls[1])]};
  return {...s,a:flip(s.a),b:flip(s.b),sweep:-s.sweep,...(s.grid && {grid:[s.grid[0],s.grid[1],...flip([s.grid[2],s.grid[3]])] as NonNullable<Stroke["grid"]>})};
}
export function offset(s:Stroke,d:number):Stroke | null {
  if(s.kind==="bezier") return null;
  const {a,b,kind}=s, r=distance(a,b);
  if(kind==="line") {
    const n:Point=[(a[1]-b[1])/r,(b[0]-a[0])/r];
    return {...s,a:add(a,n,d),b:add(b,n,d)};
  }
  if(kind==="slot") return s.width+2*d>=0.001 ? {...s,width:s.width+2*d} : null;
  if(kind==="rect") {
    const v=sub(b,a);
    if(v.some(x=>Math.abs(x)+2*d<=0)) return null;
    const n:Point=[Math.sign(v[0]),Math.sign(v[1])];
    return {...s,a:add(a,n,-d),b:add(b,n,d)};
  }
  const dr=kind==="polygon" ? d/Math.cos(Math.PI/s.sides) : d;
  return r+dr>0 ? {...s,b:add(a,sub(b,a),1+dr/r)} : null;
}

// Keep the portions of a straight segment outside the two crossings bracketing the click.
export function trim(line:Stroke,others:Stroke[],click:Point):Stroke[] | null {
  if(line.kind!=="line") return null;
  const a=line.a, v=sub(line.b,a), len=distance(a,line.b);
  const project=(p:Point)=>((p[0]-a[0])*v[0]+(p[1]-a[1])*v[1])/(len*len);
  const cuts:number[]=[];
  for(const s of others) {
    if(s.kind==="circle") {
      const t=project(s.a), h=distance(s.a,add(a,v,t)), r=distance(s.a,s.b);
      if(h<=r) {const k=Math.sqrt(r*r-h*h)/len; cuts.push(t-k,t+k);}
      continue;
    }
    const pts=pathPoints(s);
    for(let i=1;i<pts.length;i++) {
      const w=sub(pts[i],pts[i-1]), delta=sub(pts[i-1],a), det=cross(v,w);
      if(Math.abs(det)<1e-10) continue;
      const u=cross(delta,v)/det;
      if(u>=0 && u<=1) cuts.push(cross(delta,w)/det);
    }
  }
  const hits=cuts.filter(t=>t>1e-8 && t<1-1e-8);
  if(!hits.length) return null;
  const t=project(click), lo=Math.max(0,...hits.filter(x=>x<=t)), hi=Math.min(1,...hits.filter(x=>x>t));
  const out:Stroke[]=[];
  if(lo>0) out.push({...line,b:add(a,v,lo)});
  if(hi<1) out.push({...line,a:add(a,v,hi)});
  return out;
}
