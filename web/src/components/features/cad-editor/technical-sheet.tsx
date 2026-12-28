import {useMemo,useState} from "react";
import {Button} from "@/components/button/button";
import {projections,dxf,pageFor,pdfFromJpeg,type Page} from "@/lib/cad/technical";
import type {Project} from "@/lib/cad/mscad";
import type {BuiltPart} from "./project-pane";
import {downloadFile} from "./assembly-tools";
import {SaveNameButton} from "./save-name-button";
import styles from "./project-pane.module.css";

type Sheet=NonNullable<Project["sheet"]>;

// Rasterize the same sheet at ~305 dpi so Vietnamese glyphs use the local font.
function exportPdf(page:Page,name:string){
  const canvas=document.createElement("canvas");
  canvas.width=3564;canvas.height=2520;
  const ctx=canvas.getContext("2d")!;
  ctx.scale(12,12);ctx.fillStyle="white";ctx.fillRect(0,0,297,210);
  ctx.lineWidth=.22;ctx.beginPath();
  for(const [x,y,u,v] of page.lines){ctx.moveTo(x,y);ctx.lineTo(u,v);}
  ctx.stroke();
  ctx.fillStyle="black";ctx.font="3.4px Arial";ctx.textAlign="center";
  page.texts.forEach(([x,y,t])=>ctx.fillText(t,x,y,y<185?100:x===85?154:58));
  canvas.toBlob(jpeg=>{
    if(!jpeg) return;
    downloadFile(name+".pdf",pdfFromJpeg(jpeg),"application/pdf");
  },"image/jpeg",.98);
}

export function TechnicalSheet({doc,items,save,close}:{doc:Project;items:BuiltPart[];save:(s:Sheet)=>void;close:()=>void}){
  const [draft,set]=useState<Sheet>(()=>{
    if(doc.sheet) return doc.sheet;
    let cut=0;
    try{
      const {min,max}=projections(items.map(i=>i.solid.packet),0);
      cut=(min[2]+max[2])/2;
    }catch{/* The preview below reports the geometry error. */}
    return {title:doc.name,author:"",code:"01",cut,dimensions:true};
  });
  const [z,input]=useState(String(draft.cut));
  const result=useMemo(()=>{
    try{return projections(items.map(i=>i.solid.packet),draft.cut);}
    catch(e){return String(e);}
  },[items,draft.cut]);
  const page=useMemo(()=>typeof result==="string"?null:pageFor(result,draft),[result,draft]);
  return <>
    <div className={styles.tools}><div className={styles.row}>
      <Button onClick={close}>Về 3D</Button>
      {(["title","author","code"] as const).map((key,i)=><label key={key}>{["Tên","Người vẽ","Số"][i]} <input maxLength={i===2?40:80}
        value={draft[key]} onChange={e=>set({...draft,[key]:e.target.value})}/></label>)}
      <label>Mặt cắt Z (mm) <input type="number" step="any" value={z} onChange={e=>input(e.target.value)}/></label>
      <Button disabled={!z||Math.abs(+z)>1e7} onClick={()=>set({...draft,cut:+z})}>Cắt</Button>
      {typeof result!=="string" && <Button onClick={()=>{
        const cut=(result.min[2]+result.max[2])/2;input(String(cut));set({...draft,cut});
      }}>Cắt giữa</Button>}
      <label><input type="checkbox" checked={draft.dimensions} onChange={e=>set({...draft,dimensions:e.target.checked})}/>Kích thước bao</label>
      <Button onClick={()=>save(draft)}>Lưu khung và mặt cắt</Button>
      {page && <><SaveNameButton label="PDF" initial={draft.title} save={name=>exportPdf(page,name)}/>
        <SaveNameButton label="DXF A4" initial={draft.title} save={name=>downloadFile(name+".dxf",dxf(page),"application/dxf")}/></>}
    </div></div>
    {page?<div className={styles.sheet}>
      <svg viewBox="0 0 297 210" role="img" aria-label="Bản vẽ kỹ thuật A4">
        <path fill="none" stroke="black" strokeWidth=".22" d={page.lines.map(([a,b,c,d])=>"M"+a+" "+b+"L"+c+" "+d).join("")}/>
        {page.texts.map(([x,y,t],i)=><text key={i} x={x} y={y} textAnchor="middle" fontSize="3.4" fontFamily="Arial" fill="black"
          textLength={t.length*2>(y<185?100:x===85?154:58)?(y<185?100:x===85?154:58):undefined} lengthAdjust="spacingAndGlyphs">{t}</text>)}
      </svg></div>:<p role="alert">{String(result)}</p>}
  </>;
}
