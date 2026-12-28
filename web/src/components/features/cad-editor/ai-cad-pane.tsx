import { useEffect, useState } from "react";
import { Button } from "@/components/button/button";
import { compileProgram, reviewProgram, verifyGeometry } from "@/lib/cad/cad-program";
import { projections } from "@/lib/cad/technical";
import { cadPayload, cadPrompt, legacyProposal, canApplyCad } from "@/lib/cad/ai-cad";
import { buildSolid, solidRequest, projectSchema, type History, type Part } from "@/lib/cad/mscad";
import { useChat } from "../chat/use-chat";
import { useChatStore } from "../chat/chat-store";
import { ModelPane } from "../preview/model-pane";
import { previewStoreFor } from "../preview/preview-file-store";
import type { BuiltPart } from "./project-pane";
import styles from "./project-pane.module.css";

export function AiCadPane({path,storeId,history,selected,close,apply,hidden,cached,draft}:{
  draft?:import("../preview/preview-file-store").CadDraft;
  path:string;storeId:string|null;history:History;selected?:Part;close:()=>void;hidden:boolean;
  apply:(doc:History["current"],items:BuiltPart[],focus:string)=>void;
  cached:(key:string)=>BuiltPart['solid']|undefined;
}){
  const {send}=useChat();
  const [request,setRequest]=useState(draft?.request??"");
  const [error,setError]=useState("");
  const [job,setJob]=useState<AbortController>();
  const [preview,setPreview]=useState<{doc:History["current"];items:BuiltPart[];focus:string;summary:string}>();
  const [base]=useState({history,selected});
  const stale=base.history!==history || base.selected!==selected;
  useEffect(()=>()=>job?.abort(),[job]);
  function current(){
    const state=previewStoreFor(storeId).getState();
    return !stale && canApplyCad(base.history,state.files.find(f=>f.path===path)?.project);
  }
  const [initialReview]=useState(()=>()=>propose(undefined,draft));
  useEffect(()=>{
    if(!draft)return;
    const timer=setTimeout(initialReview,0);
    return ()=>clearTimeout(timer);
  },[draft,initialReview]);
  async function propose(parameters?:Record<string,number>,incoming?:typeof draft){
    const controller=new AbortController();
    const {signal}=controller;
    setError("");setJob(controller);
    function check(){
      signal.throwIfAborted();
      if(!current())throw new DOMException("Dự án đã thay đổi.","AbortError");
    }
    async function ask(feedback:string){
      check();
      const chat=useChatStore.getState();
      if(storeId===null || chat.id!==storeId || chat.streaming)throw Error("Mở chat của dự án và đợi lượt hiện tại kết thúc.");
      const token=crypto.randomUUID();
      const prompt=cadPrompt(history.current,selected,request+"\n"+feedback,token);
      if(!(await send(prompt,true))) throw Error("Không gửi được yêu cầu. Kiểm tra mô hình AI.");
      check();
      const state=useChatStore.getState(),answer=state.messages.at(-1);
      if(state.id!==storeId || !answer || answer.role!=="assistant" || answer.error) throw Error("Chưa có phản hồi AI hợp lệ.");
      return cadPayload(answer.content,token);
    }
    async function review(command:unknown){
      check();
      const plan=command && typeof command==="object" && "op" in command && command.op==="program"
        ?compileProgram(history.current,command,x=>projectSchema.parse(x))
        :{...legacyProposal(history.current,selected,command),expected:undefined};
      const doc=projectSchema.parse(plan.doc);
      const items:BuiltPart[]=[];
      const built=new Map<string,BuiltPart["solid"]>();
      for(const part of doc.parts){
        const key=solidRequest(part,doc.sketches,doc.parts);
        const solid=built.get(key)??cached(key)??await buildSolid(part,signal,doc.sketches,doc.parts);
        check();
        built.set(key,solid);
        items.push({part,solid});
      }
      const bounds=projections(items.map(x=>x.solid.packet),null);
      const measured=verifyGeometry(items,bounds,plan.expected);
      return {doc,items,focus:plan.part.id,summary:plan.summary+" · "+measured};
    }
    try{
      const result=incoming?await review(incoming.command):
        parameters?await review({op:"program",parameters}):await reviewProgram(ask,review);
      check();
      setPreview(result);
    }catch(e){
      if(!controller.signal.aborted) setError(e instanceof Error && e.name!=="ZodError"?e.message:"Lệnh AI không hợp lệ. Hãy nêu rõ kích thước.");
    }finally{setJob(undefined);}
  }
  return <section className={styles.pane} aria-label="AI CAD">
    <div className={styles.row}>
      <strong>AI CAD · {selected?.name??"Chi tiết mới"}</strong>
      <Button onClick={close}>Đóng</Button>
    </div>
    {stale?<p role="alert">Dự án đã đổi. Đóng và tạo lại đề xuất.</p>:preview?<>
      <div className={styles.row}>
        <span style={{overflowWrap:"anywhere"}}>Xem trước · {preview.summary}</span>
        <Button onClick={()=>setPreview(undefined)}>Sửa yêu cầu</Button>
        <Button onClick={()=>{
          if(!current()) return setError("Dự án đã thay đổi. Hãy tạo lại đề xuất.");
          apply(preview.doc,preview.items,preview.focus);
        }}>Áp dụng</Button>
      </div>
      <ModelPane path={path} project={preview.items} hidden={hidden}/>
    </>:<div className={styles.ai}>
      <label htmlFor="cad-request">Tạo mô hình hoặc chỉnh sửa dự án</label>
      <textarea id="cad-request" value={request} disabled={!!job} maxLength={2000} rows={4}
        placeholder="Tạo ghế 450 × 480 × 850 mm, mặt ngồi cao 450 mm, tựa lưng 5 nan."
        onChange={e=>setRequest(e.target.value)}/>
      <small>Yêu cầu và cấu trúc dự án sẽ được gửi vào chat hiện tại. Nếu chương trình dựng lỗi, AI có thể nhận thêm một lượt để sửa.</small>
      <Button disabled={!!job || !request.trim()} onClick={()=>propose()}>{job?"Đang tạo đề xuất…":"Gửi AI và xem trước"}</Button>
      {Object.keys(history.current.parameters??{}).length>0&&<form onSubmit={e=>{
        e.preventDefault();
        const entries=Array.from(new FormData(e.currentTarget),([k,v])=>[k,Number(v)]);
        void propose(Object.fromEntries(entries));
      }}>
        <strong>Tham số dự án</strong>
        {Object.entries(history.current.parameters??{}).map(([k,v])=><label key={k} className={styles.row}>
          {k}<input name={k} type="number" required step="any" defaultValue={v} disabled={!!job}/>
        </label>)}
        <button type="submit" disabled={!!job}>Xem trước thay đổi</button>
      </form>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
