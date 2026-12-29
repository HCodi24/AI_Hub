import { useEffect, useState } from "react";
import { z, ZodError } from "zod";
import { Button } from "@/components/button/button";
import { Spinner } from "@/components/spinner/spinner";
import { cadTraceFrame, canRepair, MAX_CAD_REPAIRS, reviewPictures, reviewProgram, verifyGeometry, type RepairData } from "@/lib/cad/cad-program";
import { projections } from "@/lib/cad/technical";
import { cadPayload, cadPrompt, cadRepairPrompt, cadReviewFeedback, canApplyCad, optionalCadPayload, drawingPictures } from "@/lib/cad/ai-cad";
import { http } from "@/lib/http";
import { spaceMode } from "@/lib/cad/spacesift";
import type { ChatAttachmentInput } from "@/schema/chat.schema";
import { reviewShot } from "./drawing-thumbnail";
import { LiveBuildToggle, useLiveBuild } from "./live-build";
import { ProjectStream } from "@/lib/cad/geometry-cache";
import { buildProject, projectSchema, type History, type Part, type Solid } from "@/lib/cad/mscad";
import { useChat } from "../chat/use-chat";
import { useChatStore } from "../chat/chat-store";
import { cadAction, compileCad, reserveCadRepair, saveCadTrace } from "../preview/cad-session";
import { previewStoreFor, recordCadTurn, updateCadFile } from "../preview/preview-file-store";
import styles from "./project-pane.module.css";

const stoppedText={
  cancel:"Bạn đã dừng tác vụ.",
  switch:"Đã dừng vì bạn chuyển tab.",
  closed:"Đã dừng vì khung bản vẽ đã đóng.",
  chat:"Đã dừng vì bạn chuyển cuộc trò chuyện.",
  changed:"Đã dừng vì bản vẽ hoặc phiên CAD đã thay đổi."
};

function reason(e:unknown){
  if(e instanceof ZodError)return "Lệnh AI không hợp lệ ở "+(e.issues[0]?.path.join(".")||"dữ liệu gốc")+". Hãy gửi lại yêu cầu.";
  return e instanceof Error?e.message:"Không dựng được bản vẽ.";
}

export function AiCadPane({path,storeId,history,selected,applied,cache,draft,waitingForEdit,onPreview}:{
  onPreview:(stream:ProjectStream|undefined)=>void;
  waitingForEdit?:boolean;
  draft?:import("../preview/preview-file-store").CadDraft;
  path:string;storeId:string|null;history:History;selected?:Part;
  applied:()=>void;
  cache:{current:Map<string,Solid>};
}){
  const {send,stop}=useChat();
  const [request,setRequest]=useState(draft?.request??"");
  const [error,setError]=useState("");
  const [recoverToken,setRecoverToken]=useState<string>();
  const [job,setJob]=useState<AbortController>();
  const [step,setStep]=useState<number|"look">();
  const live=useLiveBuild();
  const [preview,setPreview]=useState<{stream:ProjectStream;done:number}>();
  const showing=live && job && !job.signal.aborted ? preview?.stream : undefined;
  useEffect(()=>{
    if(!showing)return;
    onPreview(showing);
    return ()=>onPreview(undefined);
  },[showing,onPreview]);
  const [base]=useState({history,selected});
  const file=previewStoreFor(storeId).getState().files.find(f=>f.path===path);
  const source=file?.review?.doc??draft?.base??history.current;
  const stale=base.history!==history || base.selected!==selected;
  useEffect(()=>()=>job?.abort("closed"),[job]);
  const [initialReview]=useState(()=>()=>propose(undefined,
    draft && file?.review && !file.review.incomplete && file.review.token===draft.token
      ? {...draft,restored:file.review} : draft));
  useEffect(()=>{
    if(!draft)return;
    const timer=setTimeout(initialReview,0);
    return ()=>clearTimeout(timer);
  },[draft,initialReview]);
  async function propose(parameters?:Record<string,number>,incoming?:typeof draft){
    const controller=new AbortController();
    let replyToken=incoming?.token??crypto.randomUUID();
    const store=previewStoreFor(storeId);
    let buildMarker:{token:string}|undefined;
    function markBuilding(){
      if(parameters)return;
      buildMarker={token:replyToken};
      store.setState({cadBuild:buildMarker});
    }
    function clearBuilding(){
      if(buildMarker && store.getState().cadBuild===buildMarker)store.setState({cadBuild:undefined});
    }
    const previous=store.getState().turns[replyToken];
    const automatic=!parameters && !incoming?.restored && !incoming?.repaired && !previous?.failed &&
      !previous?.saved && !previous?.looked && previous?.repairAttempts===undefined;
    let sessionFile=file;
    let checkpoint=incoming?.restored;
    let attempts=0;
    let traceWarning="";
    const {signal}=controller;
    setError("");setRecoverToken(undefined);setStep(undefined);setJob(controller);
    function current(){
      const state=store.getState(),live=state.files.find(f=>f.path===path);
      return !stale && state.active===path && live?.sessionRevision===sessionFile?.sessionRevision && live?.cadDraft===draft &&
        canApplyCad(base.history,live?.project) && (!storeId || useChatStore.getState().id===storeId);
    }
    const unsubscribe=store.subscribe(state=>{
      if(state.active!==path)controller.abort(state.files.some(f=>f.path===path)?"switch":"closed");
    });
    function check(){
      if(!current())controller.abort(storeId && useChatStore.getState().id!==storeId?"chat":"changed");
      signal.throwIfAborted();
    }
    // Parameter edits have no chat reply to report on.
    function report(text:string,failed=false,saved=false){
      if(!parameters)recordCadTurn(storeId,replyToken,{path,text:text.slice(0,300),failed,saved,stopped:undefined});
    }
    function chatReady(){
      const chat=useChatStore.getState();
      return storeId!==null && chat.id===storeId && !chat.streaming;
    }
    // With a picture of the build attached the reply may have no command: the drawing is fine as it is.
    async function ask(feedback:string,shot?:ChatAttachmentInput,repair?:RepairData){
      check();
      if(!chatReady())throw Error("Mở chat của dự án và đợi lượt hiện tại kết thúc.");
      setStep(shot?"look":repair?attempts:undefined);
      // A follow-up is judged against the same pictures the drawing was asked from.
      const pictures=feedback?drawingPictures(useChatStore.getState().messages,previewStoreFor(storeId).getState().turns,path):[];
      const attachments=[...pictures,...(shot?[shot]:[])];
      const token=crypto.randomUUID();
      replyToken=token;
      const prompt=repair?cadRepairPrompt(repair,attempts,token):cadPrompt(checkpoint?.doc??source,selected,request+"\n"+feedback,token);
      const mode=spaceMode();
      const space=mode==="off" || (mode==="manual" && incoming?.space!=="manual")?undefined:incoming?.space;
      function cancelRequest(){
        const chat=useChatStore.getState();
        // Chat stop also clears queued messages. Switching tabs only discards the late answer.
        if(signal.reason==="cancel" && chat.id===storeId && chat.streaming && chat.messages.at(-2)?.content===prompt)void stop();
      }
      signal.addEventListener("abort",cancelRequest,{once:true});
      try{
        if(!(await send(prompt,true,attachments,space))) throw Error("Không gửi được yêu cầu. Kiểm tra mô hình AI.");
      }finally{signal.removeEventListener("abort",cancelRequest);}
      check();
      const state=useChatStore.getState(),answer=state.messages.at(-1);
      if(state.id!==storeId || state.error || !answer || answer.role!=="assistant" || answer.error) throw Error("Chưa có phản hồi AI hợp lệ.");
      return shot?optionalCadPayload(answer.content,token):cadPayload(answer.content,token);
    }
    let partial: {doc:History["current"];focus:string;token:string;count:number;solids:Map<string,Solid>}|undefined;
    async function review(command:unknown,allowRepair=false){
      check();
      markBuilding();
      const root=replyToken;
      const program=(command as {op?:unknown}|undefined)?.op==="program";
      if(allowRepair && program)recordCadTurn(storeId,root,{path,repairAttempts:0});
      const plan=incoming?.restored?{doc:incoming.restored.doc,part:{id:incoming.restored.focus},expected:undefined,summary:"Bản chờ trước đó"}:await compileCad(storeId,sessionFile,command,selected?.id);
      async function repair(data:RepairData,attempt:number,error:Error){
        if(!canRepair(command,error) || !chatReady())throw error;
        try{await reserveCadRepair(storeId,file,root,attempt);}
        catch(e){
          // Another tab may already own this turn. Do not stage our copy over it.
          partial=undefined;
          throw e;
        }
        check();
        attempts=attempt;
        recordCadTurn(storeId,root,{path,repairAttempts:attempt});
        report(reason(error)+" Đã nhờ AI sửa lần "+attempt+"/"+MAX_CAD_REPAIRS+".",true);
        clearBuilding();
        const patch=await ask("",undefined,data);
        markBuilding();
        recordCadTurn(storeId,replyToken,{path,repairAttempts:attempt});
        return patch;
      }
      let previous:History["current"]|undefined;
      const {doc,items,repairs,bounds}=await reviewProgram(plan.doc,async candidate=>{
        const input=projectSchema.parse(candidate);
        const stream=new ProjectStream(input.parts.length);
        const result=await buildProject(input,signal,cache.current,!incoming?.restored,item=>{
          if(!current())return;
          stream.append(item);
          setPreview({stream,done:stream.items.length});
        }).finally(()=>stream.finish());
        check();
        const {doc,items,issues}=result;
        cache.current=result.cache;
        if(issues.length && (!partial || items.length>=partial.count)){
          const failed=issues.find(i=>i.status==="failed")??issues[0];
          partial={doc,focus:failed.part.id,token:replyToken,count:items.length,solids:result.cache};
        }
        const packets=items.map(x=>x.solid.packet);
        const bounds=issues.length?undefined:projections(packets,null);
        if(file && allowRepair && !traceWarning && (issues.length || attempts || result.repairs.length)){
          try{
            const frame=cadTraceFrame(result,previous,bounds??(items.length?projections(packets,null):undefined),plan.expected);
            if(!await saveCadTrace(storeId,file,root,attempts,frame))throw Error();
            previous=doc;
          }catch{
            traceWarning=" · Không lưu được chẩn đoán CAD.";
          }
          check();
        }
        return {...result,bounds};
      },allowRepair && program?repair:undefined,check);
      const measured=verifyGeometry(items,bounds!,plan.expected);
      return {doc,items,program,focus:plan.part.id,summary:[plan.summary,measured,...repairs].join(" · ")};
    }
    // Stage each verified version before an optional image pass. Only apply commits to undo history.
    async function stage(built:Awaited<ReturnType<typeof review>>,token:string){
      check();
      partial=undefined;
      const staged=await cadAction(storeId,path,{op:"stage",proposal:{
        token,request,doc:built.doc,focus:built.focus
      }},sessionFile);
      if(!staged?.review || staged.review.token!==token || !sessionFile)throw Error("Dự án đã đổi nên chưa lưu được.");
      checkpoint=staged.review;
      sessionFile={...sessionFile,...staged};
      check();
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
        if(signal.aborted || !current())throw e;
        partial=undefined;
        if(replyToken!==drawn)report("Giữ bản dựng gần nhất, chưa dùng được bản sửa sau khi xem ảnh: "+reason(e),true);
      }
      replyToken=drawn;
    }
    try{
      const command=incoming?incoming.command:parameters?{op:"program",parameters}:await ask("");
      let result=await review(command,automatic);
      check();
      const key=replyToken;
      if(!incoming?.restored)await stage(result,key);
      // Mark the whole review before starting so reopening cannot restart the loop.
      if(automatic && !attempts && result.program && chatReady()){
        recordCadTurn(storeId,key,{path,looked:true});
        result=await reviewPictures(result,async built=>{
          check();
          if(!chatReady())return;
          const correction=await look(built);
          if(correction)await stage(correction,key);
          return correction;
        });
        check();
      }
      // Every chat command is saved once it builds. "Hoàn tác" takes it back.
      const saved=await cadAction(storeId,path,{op:"apply",token:key},sessionFile);
      if(!saved) throw Error("Dự án đã đổi nên chưa lưu được.");
      const miss=/lệch [^·]+/.exec(result.summary)?.[0].trim();
      if(miss)updateCadFile(storeId,path,{miss:{text:miss,history:saved.project}});
      report(result.summary+traceWarning,false,true);
      if(key!==replyToken)recordCadTurn(storeId,key,{path,text:result.summary+traceWarning,failed:false,saved:true,stopped:undefined});
      applied();
    }catch(e){
      const live=store.getState().files.find(f=>f.path===path);
      const recoverable=checkpoint && live?.review?.token===checkpoint.token &&
        live.sessionRevision===sessionFile?.sessionRevision && live.cadDraft===draft;
      if(recoverable)setRecoverToken(checkpoint?.token);
      if(signal.aborted || !current()){
        const stopped:keyof typeof stoppedText=storeId && useChatStore.getState().id!==storeId?"chat":
          signal.reason==="cancel"?"cancel":signal.reason==="switch"?"switch":
          signal.reason==="closed"?"closed":"changed";
        const text=stoppedText[stopped]+(recoverable?" Bản dựng đã được lưu tạm.":"");
        const token=incoming?.token??checkpoint?.token??replyToken;
        if(!parameters && !store.getState().turns[token]?.saved)
          recordCadTurn(storeId,token,{path,text,failed:!recoverable,stopped});
        setError(text);
        return;
      }
      const message=reason(e)+traceWarning;
      if(!checkpoint && partial && current()){
        const {doc,focus,token,count,solids}=partial;
        try {
          const staged=await cadAction(storeId,path,{op:"stage",proposal:{
            token,request,doc,focus,incomplete:true
          }},file);
          if(!staged?.review?.incomplete)throw Error("Không lưu được bản nháp. Kiểm tra phiên bản backend.");
          cache.current=solids;
          report("Bản nháp · Đã dựng "+count+"/"+doc.parts.length+" chi tiết. "+message,true);
          updateCadFile(storeId,path,{cadDraft:undefined});
          applied();
          return;
        }catch(saveError){
          setError(message+" "+reason(saveError));report(message,true);return;
        }
      }
      setError(message);report(message,true);
    }finally{
      unsubscribe();
      clearBuilding();
      setJob(undefined);setPreview(undefined);
    }
  }
  // A chat command is on its way until it saves or fails: no form to fill in meanwhile.
  const busy=waitingForEdit || !!job || (!!draft && !error);
  const recovery=file?.review && !file.review.incomplete && file.review.token===recoverToken?file.review:undefined;
  if(busy)return <div className={styles.editStatus}>
    <Spinner inline />
    <span role="status">{waitingForEdit?"AI đang chỉnh sửa bản vẽ…":step==="look"?"AI đang xem ảnh bản vẽ…":step?"Đang tự sửa bản vẽ lần "+step+"/"+MAX_CAD_REPAIRS+"…":selected?"Đang cập nhật mô hình…":"Đang vẽ…"}
      {showing && <small>Đã dựng {preview?.done}/{showing.total} chi tiết</small>}
    </span>
    {waitingForEdit?<Button size="sm" onClick={()=>void stop()}>Dừng sửa</Button>
      :job && <Button size="sm" onClick={()=>job.abort("cancel")}>Dừng dựng</Button>}
    <LiveBuildToggle/>
  </div>;
  function dismiss(){
    if(draft && file?.cadDraft===draft)updateCadFile(storeId,path,{cadDraft:undefined});
    applied();
  }
  const notice=!!draft && history.current.parts.length>0;
  return <section className={styles.editPanel} aria-label="AI CAD">
    {!notice && <div className={styles.row}>
      <strong>AI CAD · {selected?.name??"Chi tiết mới"}</strong>
      <Button size="sm" onClick={dismiss}>Đóng</Button>
    </div>}
    {stale?<p role="alert">Dự án đã đổi. Tắt tab, mở lại rồi thử lại.</p>:!notice && <div className={styles.ai}>
      <LiveBuildToggle/>
      <label htmlFor="cad-request">Tạo mô hình hoặc chỉnh sửa dự án</label>
      <textarea id="cad-request" value={request} maxLength={2000} rows={4}
        placeholder="Tạo ghế 450 × 480 × 850 mm, mặt ngồi cao 450 mm, tựa lưng 5 nan."
        onChange={e=>setRequest(e.target.value)}/>
      <small>Bản dựng thành công sẽ tự lưu. Khi xác định được bước lỗi, AI có thể sửa tối đa {MAX_CAD_REPAIRS} lần và dừng nếu không tiến triển. Lượt xem ảnh được tính riêng.</small>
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
    {error && !waitingForEdit && <p role="alert">{error}</p>}
    {error && !stale && !busy && recovery && <Button onClick={()=>propose(undefined,{
      request:recovery.request,token:recovery.token,command:null,restored:recovery
    })}>Dùng bản đã dựng</Button>}
    {notice && <Button size="sm" onClick={dismiss}>Đóng</Button>}
  </section>;
}
