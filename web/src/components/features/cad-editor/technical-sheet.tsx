import { Input } from "@/components/input/input";
import {useMemo,useState,type ReactNode} from "react";
import {Check,Maximize2,ZoomIn,ZoomOut} from "lucide-react";
import {useAppearance} from "../preview/cad/model-pane";
import modelStyles from "../preview/cad/model-pane.module.css";
import {Button} from "@/components/button/button";
import {pageFor,type Page} from "@/lib/cad/technical";
import {middle,useDrawing} from "./use-drawing";
import type {Project} from "@/lib/cad/mscad";
import type {BuiltPart} from "./project-pane";
import {downloadFile} from "./assembly-tools";
import {SaveNameButton} from "./save-name-button";
import styles from "./project-pane.module.css";

type Sheet=NonNullable<Project["sheet"]>;

// Rasterize the same sheet at ~305 dpi so Vietnamese glyphs use the local font.
function exportPdf(page:Page,send:(jpeg:Blob)=>void){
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
    send(jpeg??new Blob());
  },"image/jpeg",.98);
}

export function TechnicalSheet({doc,items,save,renderToolbar}:{
  doc:Project;items:BuiltPart[];save:(s:Sheet)=>void;
  renderToolbar:(title:ReactNode,section:ReactNode,output:ReactNode)=>ReactNode;
}){
  const background=useAppearance(state=>state.background);
  const [zoom,setZoom]=useState(100);
  const [draft,set]=useState<Sheet>(()=>{
    if(doc.sheet) return doc.sheet;
    const cut=middle(items);
    return {title:doc.name,author:"",code:"01",cut,dimensions:true};
  });
  const [z,input]=useState(String(draft.cut));
  const result=useDrawing(items,draft.cut);
  const [error,setError]=useState("");
  async function outputFile(name:string,format:"pdf"|"dxf",body:Blob){
    setError("");
    try{
      const response=await fetch("/api/cad/drawing/"+format,{method:"POST",body});
      if(!response.ok)throw Error("Không xuất được "+format.toUpperCase()+" ("+response.status+").");
      downloadFile(name+"."+format,await response.blob(),"application/"+format);
    }catch(e){setError(String(e));}
  }
  const page=useMemo(()=>typeof result==="string"?null:pageFor(result,draft),[result,draft]);
  const title=(["title","author","code"] as const).map((key,i)=>
    <label className={styles.sheetField} key={key}>{["Tên bản vẽ","Người vẽ","Số bản vẽ"][i]}
      <Input maxLength={i===2?40:80} value={draft[key]} onChange={e=>set({...draft,[key]:e.target.value})}/>
    </label>);
  const section=<>
      <label className={styles.sheetField}>Mặt cắt Z (mm) <Input type="number" step="any" value={z} onChange={e=>input(e.target.value)}/></label>
      <Button size="sm" disabled={!z||Math.abs(+z)>1e7} onClick={()=>set({...draft,cut:+z})}>Cắt</Button>
      {typeof result!=="string" && <Button size="sm" onClick={()=>{
        const cut=(result.min[2]+result.max[2])/2;input(String(cut));set({...draft,cut});
      }}>Cắt giữa</Button>}
      <label className={styles.liveToggle}><Input type="checkbox" checked={draft.dimensions} onChange={e=>set({...draft,dimensions:e.target.checked})}/>Kích thước bao</label>
  </>;
  const output=<>
    <Button size="sm" variant="ghost" title="Lưu khung và mặt cắt" aria-label="Lưu khung và mặt cắt" onClick={()=>save(draft)}>
      <Check size={16}/><span>Lưu khung và mặt cắt</span>
    </Button>
    {page && <><SaveNameButton small label="PDF" initial={draft.title} save={name=>exportPdf(page,jpeg=>outputFile(name,"pdf",jpeg))}/>
      <SaveNameButton small label="DXF A4" initial={draft.title} save={name=>outputFile(name,"dxf",new Blob([JSON.stringify(page)],{type:"application/json"}))}/></>}
  </>;
  return <>
    {renderToolbar(title,section,output)}
    {error && <p role="alert">{error}</p>}
    {page?<div className={`${styles.sheet} ${modelStyles.backdrop}`} data-background={background}>
      <div className={styles.paperView}>
      <svg style={{width:`calc(var(--fit-paper) * ${zoom/100})`}} viewBox="0 0 297 210" role="img" aria-label="Bản vẽ kỹ thuật A4">
        <path fill="none" stroke="black" strokeWidth=".22" d={page.lines.map(([a,b,c,d])=>"M"+a+" "+b+"L"+c+" "+d).join("")}/>
        {page.texts.map(([x,y,t],i)=><text key={i} x={x} y={y} textAnchor="middle" fontSize="3.4" fontFamily="Arial" fill="black"
          textLength={t.length*2>(y<185?100:x===85?154:58)?(y<185?100:x===85?154:58):undefined} lengthAdjust="spacingAndGlyphs">{t}</text>)}
      </svg>
      </div>
      <div className={styles.sheetZoom} role="group" aria-label="Thu phóng bản vẽ">
        <Button size="sm" variant="ghost" aria-label="Thu nhỏ" title="Thu nhỏ" disabled={zoom<=50} onClick={()=>setZoom(zoom-25)}><ZoomOut size={16}/></Button>
        <Button size="sm" variant="ghost" aria-label="Vừa khung" title="Vừa khung" onClick={()=>setZoom(100)}><Maximize2 size={14}/>{zoom}%</Button>
        <Button size="sm" variant="ghost" aria-label="Phóng to" title="Phóng to" disabled={zoom>=400} onClick={()=>setZoom(zoom+25)}><ZoomIn size={16}/></Button>
      </div>
    </div>:<p role="alert">{String(result)}</p>}
  </>;
}
