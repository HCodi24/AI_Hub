import { Input } from "@/components/input/input";
import { Button } from "@/components/button/button";
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { remap, solve, type Diagnostics } from "@/lib/cad/constraints";
import { ConstraintBar } from "./sketch-constraints";
import { sketchSchema, type Sketch, type Stroke } from "@/lib/cad/mscad";
import { anchors, distance, mirror, offset, pathPoints, polar, trim, instances, type Point } from "@/lib/cad/sketch";
import styles from "./sketch-editor.module.css";

const tools = {select:"Chọn",line:"Đoạn thẳng",rect:"Chữ nhật",circle:"Tròn",arc:"Cung",polygon:"Đa giác",slot:"Rãnh",trim:"Cắt"};
type Tool=keyof typeof tools;
const round=(v:number)=>Number(v.toFixed(6));
function fit(sketch:Sketch) {
  const points=[...(sketch.outline?.flat() ?? []),...sketch.strokes.flatMap(pathPoints)];
  if (!points.length) return {x:0,y:0,w:400};
  let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity;
  for (const [x,y] of points) {
    left=Math.min(left,x);right=Math.max(right,x);bottom=Math.min(bottom,y);top=Math.max(top,y);
  }
  return {x:(left+right)/2,y:(bottom+top)/2,w:Math.max(1,(right-left)*1.3,(top-bottom)*2)};
}
function Field({label,value,set}: {label:string; value:number; set:(x:number)=>void}) {
  return <label>{label}<Input key={value} type="number" step="any" defaultValue={round(value)}
    onKeyDown={e=>{ if(e.key==="Enter") e.currentTarget.blur(); }}
    onBlur={e=>{
      const n=e.currentTarget.valueAsNumber;
      e.currentTarget.value=String(round(value));
      if(Number.isFinite(n) && n!==round(value)) set(n);
    }}/></label>;
}
export function SketchEditor({sketch,save,exit,actions}: {sketch:Sketch;save:(s:Sketch)=>void;exit:()=>void;actions?:React.ReactNode}) {
  const {strokes}=sketch;
  const pattern=useId();
  const [view,zoom]=useState(()=>fit(sketch));
  const [tool,choose]=useState<Tool>("line");
  const [start,begin]=useState<Point>();
  const [cursor,move]=useState<Point>([0,0]);
  const [selected,pick]=useState(-1);
  const [second,setSecond]=useState(-1);
  const [status,report]=useState<Diagnostics>();
  const [busy,setBusy]=useState(false);
  const pending=useRef<AbortController|null>(null);
  const initial=useRef(sketch);
  const rules=sketch.constraints ?? [];
  const [snap,toggleSnap]=useState(true);
  const [construction,toggleAux]=useState(false);
  const [delta,setDelta]=useState(5);
  const [error,warn]=useState("");
  const pan=useRef<{x:number;y:number;scale:number}|null>(null);
  const unit=view.w/800;
  const grid=10**Math.floor(Math.log10(view.w/15));
  const step=grid*(view.w/grid>80?5:view.w/grid>35?2:1);
  const current=strokes[selected];
  const active=tool==="select" ? current : undefined;
  useEffect(()=>{
    const controller=new AbortController();
    const saved=initial.current;
    solve(saved.strokes,saved.constraints??[],controller.signal).then(result=>{
      if(!controller.signal.aborted && initial.current===saved) report(result);
    }).catch(e=>{if(!controller.signal.aborted && initial.current===saved) warn(e.message);});
    return ()=>{controller.abort();pending.current?.abort();};
  },[]);
  async function update(next:Stroke[],index:number,constraints=remap(strokes,next,rules),pin?:number) {
    if(pending.current) return;
    const parsed=sketchSchema.safeParse({...sketch,strokes:next,constraints});
    if(!parsed.success) {warn("Kiểm tra kích thước và giới hạn 1.000 nét, 64 ràng buộc.");return;}
    const job=new AbortController();
    pending.current=job;
    setBusy(true);
    try {
      const result=await solve(next,constraints,job.signal,pin);
      if(job.signal.aborted) return;
      const solved=sketchSchema.parse({...parsed.data,strokes:result.strokes});
      initial.current=solved;
      report({free:result.free,redundant:result.redundant});
      save(solved);pick(index);begin(undefined);warn("");
      if(index!==selected) setSecond(-1);
    } catch(e) {
      if(!job.signal.aborted) warn(e instanceof Error ? e.message : "Không giải được ràng buộc.");
    } finally {pending.current=null;setBusy(false);}
  }
  function replace(change:Partial<Stroke>) {
    if(current?.controls && change.a && change.b) {
      const dx=change.a[0]-current.a[0], dy=change.a[1]-current.a[1];
      const shift=([x,y]:Point):Point=>[x+dx,y+dy];
      change.controls=[shift(current.controls[0]),shift(current.controls[1])];
    }
    update(strokes.map((s,i)=>i===selected?{...s,...change}:s),selected,rules,selected);
  }
  function duplicate(s:Stroke|null) {
    if(!s) {warn("Khoảng cách quá lớn để thu nhỏ nét.");return;}
    update([...strokes,s],strokes.length);
  }
  function setTool(t:Tool) {choose(t);begin(undefined);warn("");pick(-1);setSecond(-1);}
  function coords(e:MouseEvent<SVGSVGElement>,exact=false):Point {
    const matrix=e.currentTarget.getScreenCTM()!;
    const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
    const raw:Point=[p.x,-p.y];
    if(!snap || e.altKey || exact) return raw;
    let best=9/matrix.a;
    let point:Point=[Math.round(p.x/step)*step,Math.round(-p.y/step)*step];
    for(const candidate of [...strokes.flatMap(anchors),...(sketch.outline?.flat()??[])]) {
      const d=distance(candidate,raw);
      if(d<best){best=d;point=candidate;}
    }
    return point;
  }
  function draft(a:Point,b:Point):Stroke {
    return {kind:tool==="select"||tool==="trim"?"line":tool,a,b,construction,width:10,sweep:90,sides:6};
  }
  function click(e:MouseEvent<SVGSVGElement>) {
    if(e.button!==0) return;
    if(tool==="select" || tool==="trim") {
      const i=Number((e.target as SVGElement).dataset.index ?? -1);
      if(tool==="select" || i<0) {
        if(e.shiftKey && current && i>=0 && i!==selected) setSecond(i===second?-1:i);
        else {pick(i);setSecond(-1);}
        return;
      }
      const pieces=trim(strokes[i],strokes.filter((_,k)=>i!==k),coords(e,true));
      if(!pieces) {warn("Chọn một đoạn thẳng có giao điểm để cắt.");return;}
      update([...strokes.slice(0,i),...pieces,...strokes.slice(i+1)],-1);
      return;
    }
    const point=coords(e);
    move(point);
    if(!start) {begin(point);return;}
    update([...strokes,draft(start,point)],strokes.length);
  }
  const editable=active ?? (tool!=="trim" ? current : undefined);
  const radius=editable ? distance(editable.a,editable.b) : 0;
  const angle=editable ? Math.atan2(editable.b[1]-editable.a[1],editable.b[0]-editable.a[0]):0;
  const radial=editable && ["arc","circle","polygon"].includes(editable.kind);
  const preview=start ? draft(start,cursor) : undefined;
  return <div className={styles.editor} aria-busy={busy} onKeyDown={e=>{
    if(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if(e.key==="Escape") setTool("select");
    if(e.key==="Delete" && current) update(strokes.filter((_,i)=>i!==selected),-1);
  }}>
    <div className={styles.bar}>
      {actions}
      <strong>{sketch.name} · {sketch.plane.label}</strong>
      {(Object.keys(tools) as Tool[]).map(k=><Button variant="plain" key={k} aria-pressed={k===tool} onClick={()=>setTool(k)}>{tools[k]}</Button>)}
      <Button variant="plain" aria-pressed={construction} onClick={()=>toggleAux(!construction)}>Nét phụ</Button>
      <Button variant="plain" aria-pressed={snap} onClick={()=>toggleSnap(!snap)}>Bắt điểm</Button>
      <Button variant="plain" onClick={()=>zoom(fit(sketch))}>Vừa khung</Button>
      <Button variant="plain" className={styles.done} onClick={exit}>Xong</Button>
    </div>
    <svg tabIndex={0} aria-label="Mặt phẳng vẽ" viewBox={[view.x-view.w/2,-view.y-view.w/3,view.w,view.w*2/3].join(" ")}
      onContextMenu={e=>e.preventDefault()}
      onWheel={e=>{
        const [x,y]=coords(e,true), w=Math.min(1e7,Math.max(0.01,view.w*(e.deltaY>0?1.2:1/1.2)));
        zoom({x:x+(view.x-x)*w/view.w,y:y+(view.y-y)*w/view.w,w});
      }}
      onPointerDown={e=>{
        e.currentTarget.focus();
        if(e.button!==0) {
          const scale=e.currentTarget.getScreenCTM()!.a;
          pan.current={x:view.x+e.clientX/scale,y:view.y-e.clientY/scale,scale};
          e.currentTarget.setPointerCapture(e.pointerId);
        } else click(e);
      }}
      onLostPointerCapture={()=>{pan.current=null;}}
      onPointerMove={e=>{
        const p=pan.current;
        if(p) zoom({...view,x:p.x-e.clientX/p.scale,y:p.y+e.clientY/p.scale});
        else move(coords(e));
      }}>
      <defs><pattern id={pattern} width={step} height={step} patternUnits="userSpaceOnUse">
        <path d={`M0 ${step}V0H${step}`} fill="none" stroke="currentColor" strokeOpacity=".18" strokeWidth={unit}/>
      </pattern></defs>
      <g transform="scale(1,-1)">
        <rect x={view.x-5*view.w} y={view.y-5*view.w} width={10*view.w} height={10*view.w} fill={`url(#${pattern})`}/>
        <path d={`M${view.x-5*view.w} 0h${10*view.w}`} stroke="#c36b63" strokeWidth={unit}/>
        <path d={`M0 ${view.y-5*view.w}v${10*view.w}`} stroke="#49946d" strokeWidth={unit}/>
        {sketch.outline?.map(([a,b],i)=><line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="currentColor" opacity=".45" strokeWidth={unit*2}/>)}
        {[...strokes,...(preview?[preview]:[])].map((s,i)=>{
          const points=pathPoints(s).join(" ");
          return <g key={i} fill="none">
            {/* shortcut: grid copies are only shown; snapping and editing use the first one. */}
            {s.grid && <path d={instances(s).slice(1).map(c=>"M"+pathPoints(c).join(" L")).join("")} stroke="#2883e8" vectorEffect="non-scaling-stroke" strokeWidth={1}/>}
            <polyline points={points} stroke={i===selected?"#ed891c":i===second?"#a855f7":s.construction?"#929aa6":status?.free===0?"#16804e":"#2883e8"}
              strokeDasharray={s.construction?"6 4":undefined} vectorEffect="non-scaling-stroke" strokeWidth={i===selected?3:2}/>
            <polyline points={points} data-index={i} stroke="transparent" strokeWidth={13} vectorEffect="non-scaling-stroke"/>
          </g>;
        })}
        <circle cx={cursor[0]} cy={cursor[1]} r={unit*4} fill="#e48218" pointerEvents="none"/>
      </g>
    </svg>
    {active && <ConstraintBar key={selected+":"+second} strokes={strokes} rules={rules}
      i={selected} j={second} second={setSecond} apply={list=>update(strokes,selected,list)} />}
    <div className={styles.bar}>
      {editable && <>
        <Field label="X" value={editable.a[0]} set={x=>replace({a:[x,editable.a[1]],b:[x+editable.b[0]-editable.a[0],editable.b[1]]})}/>
        <Field label="Y" value={editable.a[1]} set={y=>replace({a:[editable.a[0],y],b:[editable.b[0],y+editable.b[1]-editable.a[1]]})}/>
        {editable.kind==="rect" ? <>
          <Field label="ΔX" value={editable.b[0]-editable.a[0]} set={x=>replace({b:[editable.a[0]+x,editable.b[1]]})}/>
          <Field label="ΔY" value={editable.b[1]-editable.a[1]} set={y=>replace({b:[editable.b[0],editable.a[1]+y]})}/>
        </>:<>
          <Field label={radial?"R":"Dài"} value={radius} set={r=>r>0?replace({b:polar(editable.a,r,angle)}):warn("Kích thước phải dương.")}/>
          {editable.kind!=="circle" && <Field label="Góc °" value={angle*180/Math.PI} set={t=>replace({b:polar(editable.a,radius,t*Math.PI/180)})}/>}
        </>}
        {editable.kind==="slot" && <Field label="Rộng" value={editable.width} set={width=>replace({width})}/>}
        {editable.kind==="polygon" && <Field label="Cạnh" value={editable.sides} set={sides=>replace({sides})}/>}
        {editable.kind==="arc" && <Field label="Góc quét °" value={editable.sweep} set={sweep=>replace({sweep})}/>}
        <Button variant="plain" onClick={()=>replace({construction:!editable.construction})}>{editable.construction?"Thành nét chính":"Thành nét phụ"}</Button>
        <Button variant="plain" onClick={()=>duplicate(mirror(editable,0))}>Đối xứng X</Button>
        <Button variant="plain" onClick={()=>duplicate(mirror(editable,1))}>Đối xứng Y</Button>
        <Field label="Cách" value={delta} set={setDelta}/>
        <Button variant="plain" onClick={()=>duplicate(offset(editable,delta))}>Offset</Button>
        <Button variant="plain" onClick={()=>update(strokes.filter((_,i)=>i!==selected),-1)}>Xóa nét</Button>
      </>}
    </div>
    <div className={styles.status}>
      <strong role="status" data-level={error?"error":status?.redundant?"extra":status?.free?"free":"full"}>
        {busy?"Đang tính…":error || (status && strokes.length>0 ? (status.free ? "Còn "+status.free+" bậc tự do" : "Đủ ràng buộc")+(status.redundant?" · Dư "+status.redundant+" điều kiện":"") : "")}
      </strong>
      {tool==="select"?"Chọn nét · Shift + bấm để chọn nét thứ hai":tool==="trim"?"Bấm phần đoạn thẳng cần cắt":start?"Chọn điểm cuối": ["circle","arc","polygon"].includes(tool)?"Chọn tâm rồi chọn bán kính":"Chọn hai điểm"} · Alt bỏ bắt điểm · Kéo chuột phải để dịch
      <span>{cursor.map(v=>v.toFixed(2)).join(", ")} mm · Lưới {round(step)} mm</span>
    </div>
  </div>;
}
