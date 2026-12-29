import {useEffect,useState} from "react";
import type {Views} from "@/lib/cad/technical";
import type {BuiltPart} from "./project-pane";

export function middle(items:BuiltPart[]){
  const boxes=items.map(i=>i.solid.bounds).filter((b):b is number[]=>!!b);
  return boxes.length?(Math.min(...boxes.map(b=>b[2]))+Math.max(...boxes.map(b=>b[5])))/2:0;
}

export function useDrawing(items:BuiltPart[],cut:number){
  const [state,set]=useState<{items:BuiltPart[];cut:number;result:Views|string}>();
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    const body=new Blob(items.flatMap(({solid:{packet}})=>[new Uint32Array([packet.byteLength]),packet]));
    fetch("/api/cad/drawing?cut="+encodeURIComponent(cut),{method:"POST",body,signal})
      .then(res=>{if(!res.ok)throw Error("Không tạo được hình chiếu ("+res.status+").");return res.json();})
      .then(result=>{if(!signal.aborted)set({items,cut,result});})
      .catch(e=>{if(!signal.aborted)set({items,cut,result:String(e)});});
    return ()=>controller.abort();
  },[items,cut]);
  return state?.items===items && state.cut===cut?state.result:"Đang tạo hình chiếu…";
}
