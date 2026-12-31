import { Dropdown } from "@/components/select/select";
import { Input } from "@/components/input/input";
import { Button } from "@/components/button/button";
import { useState } from "react";
import type { Constraint, Stroke } from "@/lib/cad/mscad";
import { labels, linear, options, type Rule } from "@/lib/cad/constraints";
import { distance } from "@/lib/cad/sketch";
import styles from "./sketch-editor.module.css";

export function ConstraintBar({ strokes, rules, i, j, second, apply }: {
  strokes:Stroke[];rules:Constraint[];i:number;j:number;second:(n:number)=>void;apply:(rules:Constraint[])=>void;
}) {
  const a=strokes[i], b=strokes[j];
  const [end,setEnd]=useState(true);
  const [other,setOther]=useState(false);
  const choices=options(a,b);
  const [choice,choose]=useState<Rule>(choices[0]);
  const kind=choices.includes(choice)?choice:choices[0];
  const pair=kind==="coincident"||kind==="distance";
  const aEnd=pair && linear(a) && end;
  const bEnd=pair && linear(b) && other;
  const r=distance(a.a,a.b);
  const direction=(s:Stroke)=>Math.atan2(s.b[1]-s.a[1],s.b[0]-s.a[0])*180/Math.PI;
  const initial=kind==="angle" ? (b ? direction(b)-direction(a) : direction(a)) :
    kind==="width" ? Math.abs(a.b[0]-a.a[0]) : kind==="height" ? Math.abs(a.b[1]-a.a[1]) :
    kind==="distance" ? distance(aEnd?a.b:a.a,bEnd?b.b:b.a) :
    kind==="diameter" ? r*2 : ["radius","length"].includes(kind) ? r : undefined;
  function add(value?:number) {
    const c:Constraint={kind,i};
    if(b) c.j=j;
    if(pair) {c.end=aEnd;c.other=bEnd;}
    if(kind==="tangent" && linear(b)) {c.i=j;c.j=i;}
    if(kind==="fix") {c.value=a.a[0];c.y=a.a[1];}
    if(value!==undefined) c.value=value;
    apply([...rules,c]);
  }
  const related=rules.filter(c=>c.i===i || c.j===i);
  return <div className={styles.constraints}>
    <form className={styles.bar} onSubmit={e=>{
      e.preventDefault();
      add(initial===undefined?undefined:Number(new FormData(e.currentTarget).get("value")));
    }}>
      <strong>Nét {i+1}</strong>
      <Dropdown value={j} aria-label="Nét thứ hai" onChange={e=>second(+e.target.value)}>
        <option value={-1}>Một nét</option>
        {strokes.map((_,k)=>k!==i && <option key={k} value={k}>+ Nét {k+1}</option>)}
      </Dropdown>
      <Dropdown aria-label="Ràng buộc" value={kind} onChange={e=>choose(e.target.value as Rule)}>
        {choices.map(k=><option key={k} value={k}>{labels[k]}</option>)}
      </Dropdown>
      {pair && ([[i,a,end,setEnd],[j,b,other,setOther]] as const).map(([id,s,last,set])=>linear(s) &&
        <Dropdown key={id} aria-label={"Điểm nét "+(id+1)} value={Number(last)}
          onChange={e=>set(e.target.value==="1")}>
          <option value={0}>Đầu {id+1}</option><option value={1}>Cuối {id+1}</option>
        </Dropdown>)}
      {initial!==undefined && <label>{kind==="angle"?"°":"mm"}<Input type="number" name="value" required step="any"
        min={kind==="angle"?-360:0.0001} max={kind==="angle"?360:1e7}
        key={kind+initial} defaultValue={Number(initial.toFixed(6))}/></label>}
      <Button variant="plain" disabled={rules.length>=64} type="submit">Áp dụng</Button>
      {b && <Button variant="plain" type="button" onClick={()=>second(-1)}>Bỏ nét thứ hai</Button>}
    </form>
    {related.length>0 && <div className={styles.bar}>{related.map(c=>{
      const index=rules.indexOf(c);
      return <span key={index} className={styles.rule}>{labels[c.kind]} {c.i+1}{c.j!==undefined && " ↔ "+(c.j+1)}
        {c.value!==undefined && c.kind!=="fix" && <>
          <Input type="number" step="any" aria-label={"Sửa "+labels[c.kind]} key={c.value} defaultValue={c.value}
            onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur();}}
            onBlur={e=>{
              const value=e.currentTarget.valueAsNumber;
              e.currentTarget.value=String(c.value);
              if(Number.isFinite(value)&&value!==c.value) apply(rules.map(r=>r===c?{...r,value}:r));
            }}/>{c.kind==="angle"?"°":"mm"}</>}
        <Button variant="plain" type="button" aria-label={"Gỡ "+labels[c.kind]} onClick={()=>apply(rules.filter(r=>r!==c))}>×</Button>
      </span>;
    })}</div>}
  </div>;
}
