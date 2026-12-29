import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { GeometryCache } from "@/lib/cad/geometry-cache";
import { ModelReader } from "@/lib/cad/load-model";
import type { ModelViewer } from "@/lib/cad/model-viewer";
import type { BuiltPart } from "./project-pane";
import { appendPreview } from "./drawing-thumbnail";
import styles from "./project-pane.module.css";

const preference="mscad-live-build";
export const useLiveBuild=create<boolean>(()=>{
  try{return localStorage.getItem(preference)==="1";}catch{return false;}
});

export function LiveBuildToggle(){
  const enabled=useLiveBuild();
  return <label className={styles.liveToggle} title="Hiện từng chi tiết ngay khi AI dựng xong">
    <input type="checkbox" checked={enabled} onChange={event=>{
      const next=event.target.checked;
      useLiveBuild.setState(next);
      try{localStorage.setItem(preference,next?"1":"0");}catch{/* Session only. */}
    }}/>
    Xem từng chi tiết
  </label>;
}

/** One viewer per attempt. Toggling off disposes only this preview, never the CAD job. */
export function LiveBuildPreview({items}:{items:BuiltPart[]}){
  const host=useRef<HTMLDivElement>(null);
  const enqueue=useRef<(batch:BuiltPart[])=>void>(undefined);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    if(failed)return;
    const target=host.current!;
    const controller=new AbortController();
    const {signal}=controller;
    const reader=new ModelReader(),cache=new GeometryCache();
    let viewer:ModelViewer|undefined;
    let count=0,queue=Promise.resolve();
    enqueue.current=batch=>{
      const added=batch.slice(count);
      count=batch.length;
      queue=queue.then(async()=>{
        if(signal.aborted || !added.length)return;
        if(!viewer){
          const {ModelViewer}=await import("@/lib/cad/model-viewer");
          signal.throwIfAborted();
          viewer=new ModelViewer(target);
          viewer.setZUp();
          viewer.setDisplayMode("CAD");
        }
        await appendPreview(viewer,reader,cache,added.map(x=>x.part),added.map(x=>x.solid),signal);
        if(!signal.aborted)target.dataset.ready="true";
      }).catch(()=>{
        if(!signal.aborted){setFailed(true);controller.abort();}
      });
    };
    return ()=>{
      controller.abort();
      reader.dispose();
      target.querySelector("canvas")?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
      viewer?.dispose();
    };
  },[failed]);
  useEffect(()=>enqueue.current?.(items),[items]);
  return failed?<span role="alert" className={styles.liveError}>Không xem trước được. AI vẫn đang dựng.</span>
    :<div ref={host} className={styles.liveView} aria-label="Mô hình 3D đang dựng" role="img"/>;
}
