import { useEffect, useState } from "react";
import { z, ZodError } from "zod";
import { Button } from "@/components/button/button";
import { Spinner } from "@/components/spinner/spinner";
import { canRepair, repairProgram, reviewPictures, reviewProgram, verifyGeometry } from "@/lib/cad/cad-program";
import { projections } from "@/lib/cad/technical";
import { cadPayload, cadPrompt, cadReviewFeedback, canApplyCad, optionalCadPayload, drawingPictures } from "@/lib/cad/ai-cad";
import { http } from "@/lib/http";
import { spaceMode } from "@/lib/cad/spacesift";
import type { ChatAttachmentInput } from "@/schema/chat.schema";
import { reviewShot } from "./drawing-thumbnail";
import { buildSolid, solidRequest, projectSchema, type History, type Part } from "@/lib/cad/mscad";
import { useChat } from "../chat/use-chat";
import { useChatStore } from "../chat/chat-store";
import { cadAction, compileCad } from "../preview/cad-session";
import { previewStoreFor, recordCadTurn, updateCadFile } from "../preview/preview-file-store";
import type { BuiltPart } from "./project-pane";
import styles from "./project-pane.module.css";

function reason(e:unknown){
  if(e instanceof ZodError)return "Lệnh AI không hợp lệ ở "+(e.issues[0]?.path.join(".")||"dữ liệu gốc")+". Hãy gửi lại yêu cầu.";
  return e instanceof Error?e.message:"Không dựng được bản vẽ.";
}

export function AiCadPane({path,storeId,history,selected,applied,cached,draft}:{
  draft?:import("../preview/preview-file-store").CadDraft;
  path:string;storeId:string|null;history:History;selected?:Part;
  applied:()=>void;
  cached:(key:string)=>BuiltPart['solid']|undefined;
}){
  const {send}=useChat();
  const [request,setRequest]=useState(draft?.request??"");
  const [error,setError]=useState("");
  const [job,setJob]=useState<AbortController>();
  const [step,setStep]=useState<"repair"|"look">();
  const [base]=useState({history,selected});
  const source=draft?.base??history.current;
  const file=previewStoreFor(storeId).getState().files.find(f=>f.path===path);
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
    let replyToken=incoming?.token??crypto.randomUUID();
    const {signal}=controller;
    setError("");setJob(controller);
    function check(){
      signal.throwIfAborted();
      if(!current())throw new DOMException("Dự án đã thay đổi.","AbortError");
    }
    // Parameter edits have no chat reply to report on.
    function report(text:string,failed=false,saved=false){
      if(!parameters)recordCadTurn(storeId,replyToken,{path,text:text.slice(0,300),failed,saved});
    }
    function chatReady(){
      const chat=useChatStore.getState();
      return storeId!==null && chat.id===storeId && !chat.streaming;
    }
    // With a picture of the build attached the reply may have no command: the drawing is fine as it is.
    async function ask(feedback:string,shot?:ChatAttachmentInput){
      check();
      if(!chatReady())throw Error("Mở chat của dự án và đợi lượt hiện tại kết thúc.");
      setStep(shot?"look":feedback?"repair":undefined);
      // A follow-up is judged against the same pictures the drawing was asked from.
      const pictures=feedback?drawingPictures(useChatStore.getState().messages,previewStoreFor(storeId).getState().turns,path):[];
      const attachments=[...pictures,...(shot?[shot]:[])];
      const token=crypto.randomUUID();
      replyToken=token;
      const prompt=cadPrompt(source,selected,request+"\n"+feedback,token);
      const mode=spaceMode();
      const space=mode==="off" || (mode==="manual" && incoming?.space!=="manual")?undefined:incoming?.space;
      if(!(await send(prompt,true,attachments,space))) throw Error("Không gửi được yêu cầu. Kiểm tra mô hình AI.");
      check();
      const state=useChatStore.getState(),answer=state.messages.at(-1);
      if(state.id!==storeId || !answer || answer.role!=="assistant" || answer.error) throw Error("Chưa có phản hồi AI hợp lệ.");
      return shot?optionalCadPayload(answer.content,token):cadPayload(answer.content,token);
    }
    async function review(command:unknown){
      check();
      const plan=incoming?.restored?{doc:incoming.restored.doc,part:{id:incoming.restored.focus},expected:undefined,summary:"Bản chờ trước đó"}:await compileCad(storeId,file,command,selected?.id);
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
      const program=(command as {op?:unknown}|undefined)?.op==="program";
      return {doc,items,program,focus:plan.part.id,summary:plan.summary+" · "+measured};
    }
    // Retain the last successful build and its reply token if a correction fails.
    async function look(built:Awaited<ReturnType<typeof review>>){
      const drawn=replyToken;
      try{
        const data=await reviewShot(built.doc,built.items.map(x=>x.solid),signal);
        const upload=await http.request("/attachments",{method:"POST",body:JSON.stringify({chat_id:storeId,data}),signal});
        const {id,mime}=z.object({id:z.string(),mime:z.string()}).parse(await upload.json());
        const command=await ask(cadReviewFeedback(built.summary),{id,mime,name:"ban-ve.webp"});
        if(command)return await review(command);
      }catch(e){
        if(signal.aborted)throw e;
        if(replyToken!==drawn)report("Giữ bản dựng gần nhất, chưa dùng được bản sửa sau khi xem ảnh: "+reason(e),true);
      }
      replyToken=drawn;
    }
    // One automatic repair per chat command. A reopened tab sees the recorded failure and does not ask again.
    const repairable=!!incoming?.token && !incoming.restored && !incoming.repaired
      && !previewStoreFor(storeId).getState().turns[incoming.token]?.failed;
    async function reviewChat(draft:NonNullable<typeof incoming>){
      try{return await review(draft.command);}
      catch(e){
        if(signal.aborted || !repairable || !canRepair(draft.command,e) || !chatReady())throw e;
        report(reason(e)+" Đã nhờ AI sửa một lần.",true);
        const command=await repairProgram(ask,draft.command,e);
        check();
        // The corrected command becomes this tab's draft: the pane remounts on its token and builds it.
        recordCadTurn(storeId,replyToken,{path});
        updateCadFile(storeId,path,{cadDraft:{...draft,command,token:replyToken,repaired:true}});
      }
    }
    try{
      let result=incoming?await reviewChat(incoming):
        parameters?await review({op:"program",parameters}):await reviewProgram(ask,async command=>{
          // Report each attempt under its own reply: a repair starts a new one.
          try{return await review(command);}catch(e){if(!signal.aborted)report(reason(e),true);throw e;}
        });
      if(!result)return;
      check();
      const key=incoming?.token??replyToken;
      // Mark the whole review before starting so reopening cannot restart the loop.
      if(!parameters && !incoming?.restored && result.program && chatReady() && !previewStoreFor(storeId).getState().turns[key]?.looked){
        recordCadTurn(storeId,key,{path,looked:true});
        result=await reviewPictures(result,async built=>{
          check();
          if(chatReady())return look(built);
        });
        check();
      }
      if(!incoming?.restored){
        await cadAction(storeId,path,{op:"stage",proposal:{
          token:replyToken,request,doc:result.doc,focus:result.focus
        }},file);
        check();
      }
      // Every chat command is saved once it builds. "Hoàn tác" takes it back.
      const token=incoming?.restored?.token??replyToken;
      const saved=await cadAction(storeId,path,{op:"apply",token});
      if(!saved) throw Error("Dự án đã đổi nên chưa lưu được.");
      const miss=/lệch [^·]+/.exec(result.summary)?.[0].trim();
      if(miss)updateCadFile(storeId,path,{miss:{text:miss,history:saved.project}});
      report(result.summary,false,true);
      applied();
    }catch(e){
      if(!controller.signal.aborted){setError(reason(e));report(reason(e),true);}
    }finally{setJob(undefined);}
  }
  // A chat command is on its way until it saves or fails: no form to fill in meanwhile.
  const busy=!!job || (!!draft && !error);
  return <section className={styles.pane} aria-label="AI CAD">
    <div className={styles.row}>
      <strong>AI CAD · {selected?.name??"Chi tiết mới"}</strong>
    </div>
    {stale?<p role="alert">Dự án đã đổi. Tắt tab, mở lại rồi thử lại.</p>:busy?<div className={styles.empty} role="status">
      <Spinner />{step==="look"?"AI đang xem ảnh bản vẽ…":step==="repair"?"Đang tự sửa bản vẽ…":draft?.repaired?"Đang dựng bản đã sửa…":"Đang vẽ…"}
    </div>:<div className={styles.ai}>
      <label htmlFor="cad-request">Tạo mô hình hoặc chỉnh sửa dự án</label>
      <textarea id="cad-request" value={request} maxLength={2000} rows={4}
        placeholder="Tạo ghế 450 × 480 × 850 mm, mặt ngồi cao 450 mm, tựa lưng 5 nan."
        onChange={e=>setRequest(e.target.value)}/>
      <small>Yêu cầu và cấu trúc dự án sẽ được gửi vào chat hiện tại. Bản dựng được sẽ tự lưu; AI nhận thêm một lượt để xem ảnh bản vẽ và tự sửa, và một lượt nữa nếu chương trình dựng lỗi.</small>
      <Button disabled={!request.trim()} onClick={()=>propose()}>Gửi AI và vẽ</Button>
      {Object.keys(history.current.parameters??{}).length>0&&<form onSubmit={e=>{
        e.preventDefault();
        const entries=Array.from(new FormData(e.currentTarget),([k,v])=>[k,Number(v)]);
        void propose(Object.fromEntries(entries));
      }}>
        <strong>Tham số dự án</strong>
        {Object.entries(history.current.parameters??{}).map(([k,v])=><label key={k} className={styles.row}>
          {k}<input name={k} type="number" required step="any" defaultValue={v}/>
        </label>)}
        <button type="submit">Đổi tham số</button>
      </form>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
