import { useEffect, useState } from "react";
import { Button } from "@/components/button/button";
import { cadPrompt, cadProposal, canApplyCad } from "@/lib/cad/ai-cad";
import { buildSolid, projectSchema, type History, type Part } from "@/lib/cad/mscad";
import { useChat } from "../chat/use-chat";
import { useChatStore } from "../chat/chat-store";
import { ModelPane } from "../preview/model-pane";
import { previewStoreFor } from "../preview/preview-file-store";
import type { BuiltPart } from "./project-pane";
import styles from "./project-pane.module.css";

export function AiCadPane({path,storeId,history,selected,close,apply,hidden}:{
  path:string;storeId:string|null;history:History;selected?:Part;close:()=>void;hidden:boolean;
  apply:(doc:History["current"],item:BuiltPart)=>void;
}){
  const {send}=useChat();
  const [request,setRequest]=useState("");
  const [error,setError]=useState("");
  const [job,setJob]=useState<AbortController>();
  const [preview,setPreview]=useState<{doc:History["current"];items:BuiltPart[];summary:string}>();
  const [base]=useState({history,selected});
  const stale=base.history!==history || base.selected!==selected;
  useEffect(()=>()=>job?.abort(),[job]);
  function current(){
    const state=previewStoreFor(storeId).getState();
    return !stale && canApplyCad(base.history,state.files.find(f=>f.path===path)?.project);
  }
  async function propose(){
    const chat=useChatStore.getState();
    if(storeId===null || chat.id!==storeId) return setError("Mở dự án trong cuộc trò chuyện đang hoạt động.");
    if(chat.streaming) return setError("Hãy đợi lượt chat hiện tại kết thúc.");
    const controller=new AbortController();
    setError("");setJob(controller);
    try{
      const token=crypto.randomUUID();
      const prompt=cadPrompt(history.current,selected,request,token);
      if(prompt.length>48000) throw Error("Cấu trúc dự án vượt giới hạn gửi AI.");
      if(!(await send(prompt,true))) throw Error("Không gửi được yêu cầu. Kiểm tra mô hình AI.");
      controller.signal.throwIfAborted();
      const answer=useChatStore.getState().messages.at(-1);
      if(!answer || answer.role!=="assistant" || answer.error) throw Error("Chưa có phản hồi AI hợp lệ.");
      const plan=cadProposal(history.current,selected,answer.content.replaceAll("\r",""),token);
      const doc=projectSchema.parse(plan.doc);
      const part=doc.parts.find(p=>p.id===plan.part.id)!;
      const solid=await buildSolid(part,controller.signal,doc.sketches,doc.parts);
      controller.signal.throwIfAborted();
      setPreview({doc,items:[{part,solid}],summary:plan.summary});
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
          apply(preview.doc,preview.items[0]);
        }}>Áp dụng</Button>
      </div>
      <ModelPane path={path} project={preview.items} hidden={hidden}/>
    </>:<div className={styles.ai}>
      <label htmlFor="cad-request">Tạo tấm hoặc sửa thông số chi tiết đang chọn</label>
      <textarea id="cad-request" value={request} disabled={!!job} maxLength={2000} rows={4}
        placeholder="Tạo tấm inox 500 × 300 mm, dày 5 mm, 4 lỗ Ø10 cách mép 20 mm, bo góc R15."
        onChange={e=>setRequest(e.target.value)}/>
      <small>Yêu cầu và cấu trúc dự án sẽ được gửi vào chat hiện tại. Bạn có thể xem trước chi tiết trước khi áp dụng.</small>
      <Button disabled={!!job || !request.trim()} onClick={propose}>{job?"Đang tạo đề xuất…":"Gửi AI và xem trước"}</Button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
