import { Input } from "@/components/input/input";
import { useEffect, useState } from "react";
import { z, ZodError } from "zod";
import { Button } from "@/components/button/button";
import { Spinner } from "@/components/spinner/spinner";
import { betterDraft, cadTraceFrame, canRepair, repairProgress, reviewPictures, reviewProgram, measureGeometry, formatMeasurement, type RepairData } from "@/lib/cad/cad-program";
import { cadPayload, cadPrompt, cadRepairPrompt, cadReviewFeedback, canApplyCad, drawingTurns, optionalCadPayload, repairPayload } from "@/lib/cad/ai-cad";
import { compareViews, overlaySheet, referenceViews, scores, type ViewReport } from "./view-comparison";
import { http } from "@/lib/http";
import type { ChatAttachmentInput } from "@/schema/chat.schema";
import { reviewShot } from "./drawing-thumbnail";
import { useLiveBuild } from "./live-build";
import { ProjectStream } from "@/lib/cad/geometry-cache";
import { buildProject, projectSchema, type History, type Part, type Solid } from "@/lib/cad/mscad";
import { useChat } from "../chat/use-chat";
import { useChatStore } from "../chat/chat-store";
import { cadAction, compileCad, coordinateCad, saveCadTrace, type OutlineRepair } from "../preview/cad/cad-session";
import { previewStoreFor, recordCadTurn, updateCadFile } from "../preview/preview-file-store";
import styles from "./project-pane.module.css";

const stoppedText={
  cancel:"Bạn đã dừng tác vụ.",
  switch:"Đã dừng vì bạn chuyển tab.",
  closed:"Đã dừng vì khung bản vẽ đã đóng.",
  chat:"Đã dừng vì bạn chuyển cuộc trò chuyện.",
  changed:"Đã dừng vì bản vẽ hoặc phiên CAD đã thay đổi."
};

// Off by default: the extra pass cost about half of a drawing's tokens without changing the result.
function photoReview(){
  try{return localStorage.getItem("mscad-photo-review")==="on";}
  catch{return false;} // Storage may be disabled.
}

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
  const request=draft?.request??"";
  const [error,setError]=useState("");
  const [recoverToken,setRecoverToken]=useState<string>();
  const [job,setJob]=useState<AbortController>();
  const [step,setStep]=useState<string>();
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
    if(!incoming && !parameters)return;
    const controller=new AbortController();
    let replyToken=incoming?.token??crypto.randomUUID();
    const store=previewStoreFor(storeId);
    let buildMarker:{token:string;progress?:string}|undefined;
    function markBuilding(token=replyToken,progress?:string){
      if(parameters)return;
      buildMarker={token,progress};
      store.setState({cadBuild:buildMarker});
    }
    function clearBuilding(){
      if(buildMarker && store.getState().cadBuild===buildMarker)store.setState({cadBuild:undefined});
    }
    const previous=store.getState().turns[replyToken];
    const automatic=!parameters && !incoming?.restored && !incoming?.repaired && !previous?.failed &&
      !previous?.saved && !previous?.looked && previous?.repairAttempts===undefined;
    let sessionFile=file;
    let reviewToken:string|undefined;
    let checkpoint=incoming?.restored;
    let attempts=0;
    let traceWarning="";
    const {signal}=controller;
    function stopReview(){
      if(reviewToken)void coordinateCad(storeId,sessionFile,reviewToken,{kind:"stop"}).catch(()=>{});
    }
    signal.addEventListener("abort",stopReview,{once:true});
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
    async function ask(feedback:string,shot?:ChatAttachmentInput,repair?:RepairData|OutlineRepair){
      check();
      if(!chatReady())throw Error("Mở chat của dự án và đợi lượt hiện tại kết thúc.");
      const attachments=shot?[shot]:[];
      const token=crypto.randomUUID();
      replyToken=token;
      const prompt=repair?cadRepairPrompt(repair,attempts,token,incoming?.command):cadPrompt(checkpoint?.doc??source,selected,request+"\n"+feedback,token);
      function cancelRequest(){
        const chat=useChatStore.getState();
        // Chat stop also clears queued messages. Switching tabs only discards the late answer.
        if(signal.reason==="cancel" && chat.id===storeId && chat.streaming && chat.messages.at(-2)?.content===prompt)void stop();
      }
      signal.addEventListener("abort",cancelRequest,{once:true});
      try{
        if(!(await send(prompt,true,attachments,path))) throw Error("Không gửi được yêu cầu. Kiểm tra mô hình AI.");
      }finally{signal.removeEventListener("abort",cancelRequest);}
      check();
      const state=useChatStore.getState(),answer=state.messages.at(-1);
      if(state.id!==storeId)throw Error("Phiên chat đã thay đổi.");
      const failure=state.error || answer?.error;
      if(failure){
        if(/failed to fetch|networkerror|network request failed|load failed|offline/i.test(failure))
          throw Error("Mất kết nối khi gửi yêu cầu CAD.");
        throw Error("Không nhận được phản hồi AI. "+failure);
      }
      if(!answer || answer.role!=="assistant")throw Error("Phản hồi CAD trống.");
      return shot?optionalCadPayload(answer.content,token):repair?repairPayload(answer.content,token):cadPayload(answer.content,token);
    }
    let partial: (ReturnType<typeof repairProgress> & {doc:History["current"];focus:string;token:string;count:number;warnings:number;remaining:string[];solids:Map<string,Solid>;expected?:number[];expectedPart?:string})|undefined;
    let target=file?.review?.expected?{size:file.review.expected,part:file.review.expectedPart}:undefined;
    async function review(command:unknown,allowRepair=false){
      check();
      markBuilding();
      const root=replyToken;
      const program=(command as {op?:unknown}|undefined)?.op==="program";
      if(allowRepair && program)recordCadTurn(storeId,root,{path,repairAttempts:0});
      const plan=incoming?.restored?{doc:incoming.restored.doc,part:{id:incoming.restored.focus},expected:undefined,expectedPart:undefined,summary:"Bản chờ trước đó"}:await compileCad(storeId,sessionFile,command,selected?.id,root,
        allowRepair && program ? (issue,error)=>repair(issue,error,1) : undefined);
      // A photo correction cannot silently discard or replace the original measurement target.
      if(plan.expected && (!checkpoint || !target))target={size:plan.expected,part:plan.expectedPart};
      const expected=target?.size,expectedPart=target?.part;
      async function repair(data:RepairData|OutlineRepair,error:Error & {fixedCut?:boolean},failures:number){
        check();
        const attempt=attempts+1;
        if(attempts || !canRepair(command,error) || !chatReady())throw error;
        let decision;
        try{
          decision=await coordinateCad(storeId,sessionFile,root,{kind:"repair",attempt,failures,singlePass:true,
            diagnostic:data.diagnostic,fixedCut:!!error.fixedCut});
        }
        catch(e){
          // Another tab may already own this turn. Do not stage our copy over it.
          partial=undefined;
          throw e;
        }
        if(decision.action==="stop"){
          if(decision.reason==="cancelled")controller.abort("cancel");
          if(decision.reason==="unchanged")traceWarning+=" · Dừng vì lỗi không giảm.";
          if(decision.reason==="limit")traceWarning+=" · Đã hết lượt sửa tự động.";
          throw error;
        }
        reviewToken=root;
        if(signal.aborted)stopReview();
        check();
        attempts=decision.attempt;
        const progress="Đang tự sửa bản vẽ lần "+attempts+"/"+decision.limit+"…";
        recordCadTurn(storeId,root,{path,repairAttempts:attempts});
        setStep(progress);
        markBuilding(root,progress);
        const patch=await ask("",undefined,data);
        setStep(undefined);
        markBuilding();
        recordCadTurn(storeId,replyToken,{path,repairAttempts:attempt});
        if(patch===null)throw Error("AI không có phương án sửa phù hợp. "+error.message);
        return patch;
      }
      let previous:History["current"]|undefined;
      const {doc,items,repairs,measured,warnings}=await reviewProgram(plan.doc,async candidate=>{
        const input=projectSchema.parse(candidate);
        const stream=new ProjectStream(input.parts.length);
        let nextProgress=0;
        const result=await buildProject(input,signal,cache.current,!incoming?.restored,item=>{
          check();
          stream.append(item);
          const now=performance.now();
          if(now>=nextProgress || stream.items.length===stream.total){
            setPreview({stream,done:stream.items.length});
            nextProgress=now+16;
          }
        },undefined,incoming?.restored?"check":"align").then(result=>{
          if(live && result.preview){
            check();
            stream.fallback=result.preview;
            stream.append(result.preview);
            setPreview({stream,done:result.items.length});
          }
          return result;
        }).finally(()=>stream.finish());
        check();
        const {doc,items,issues}=result;
        cache.current=result.cache;
        // Keep one complete attempt together, including a later build that fails measurement.
        const failed=issues.find(i=>i.status==="failed")??issues[0];
        const progress={...repairProgress(issues),warnings:result.warnings.length};
        if(!partial || items.length>partial.count || (items.length===partial.count && betterDraft(progress,partial)))
          partial={doc,focus:failed?.part.id??expectedPart??plan.part.id,token:replyToken,count:items.length,
            remaining:issues.map(i=>i.part.name+" ("+(i.status==="waiting"?"chờ lắp":i.error.diagnostic?.code??i.assembly?.code??"lỗi dựng")+")"),
            ...progress,solids:result.cache,expected,expectedPart};
        const measurement=issues.length?undefined:await measureGeometry(items,signal,expected,expectedPart);
        check();
        let measured="",measurementError:unknown;
        if(measurement){
          try{measured=formatMeasurement(items,measurement,expected,expectedPart);}
          catch(e){measurementError=e;}
        }
        if(file && allowRepair && !traceWarning && (issues.length || attempts || result.repairs.length || measurementError)){
          try{
            const overall=measurement?.overall??(items.length?await measureGeometry(items,signal).then(m=>m.overall).catch(()=>undefined):undefined);
            check();
            const bounds=overall?{min:[0,0,0],max:overall}:undefined;
            const frame=cadTraceFrame(result,previous,bounds,expected,expectedPart,measurement?.status);
            if(!await saveCadTrace(storeId,file,root,attempts,frame))throw Error();
            previous=doc;
          }catch{
            traceWarning=" · Không lưu được chẩn đoán CAD.";
          }
          check();
        }
        if(measurementError)throw measurementError;
        return {...result,measured};
      },allowRepair && program?(data,_attempt,error,failures)=>repair(data,error,failures):undefined,check);
      partial=undefined;
      return {doc,items,program,focus:plan.part.id,summary:[plan.summary,measured,...repairs,...warnings.map(w=>"Cảnh báo tham chiếu · "+w)].join(" · ")};
    }
    // Stage each verified version before an optional image pass. Only apply commits to undo history.
    async function stage(built:Awaited<ReturnType<typeof review>>,token:string){
      check();
      partial=undefined;
      const staged=await cadAction(storeId,path,{op:"stage",run:reviewToken,proposal:{
        token,request,doc:built.doc,focus:built.focus,expected:target?.size,expectedPart:target?.part
      }},sessionFile);
      if(!staged?.review || staged.review.token!==token || !sessionFile)throw Error("Dự án đã đổi nên chưa lưu được.");
      checkpoint=staged.review;
      sessionFile={...sessionFile,...staged};
      check();
    }
    // Retain the last successful build and its reply token if a correction fails.
    let photos:Awaited<ReturnType<typeof referenceViews>>, best:ViewReport|undefined;
    const scoreLog:string[]=[];
    async function look(built:Awaited<ReturnType<typeof review>>,key:string){
      const drawn=replyToken;
      const previousTarget=target;
      try{
        const data=best?overlaySheet(best):await reviewShot(built.doc,built.items.map(x=>x.solid),signal);
        const upload=await http.request("/attachments",{method:"POST",body:JSON.stringify({chat_id:storeId,data}),signal});
        const {id,mime}=z.object({id:z.string(),mime:z.string()}).parse(await upload.json());
        const feedback=best?"\nMSCAD silhouette overlay. Photo order 1-4, row major. Orange = missing, blue = excess, dark = shared. Estimated azimuth/elevation and IoU: "+JSON.stringify(best.views)+". Verify against originals before correcting. Preserve measured dimensions.":"";
        const command=await ask(cadReviewFeedback(built.summary)+feedback,{id,mime,name:"ban-ve.webp"});
        if(command){
          const correction=await review(command);
          const candidate=photos && best?await compareViews(correction.doc,photos,signal,best):undefined;
          check();
          if(candidate)scoreLog.push(scores(candidate));
          if(!candidate || candidate.improved){
            await stage(correction,key);
            best=candidate;
            return correction;
          }
          traceWarning+=" · Giữ bản cũ vì IoU trung bình không tăng.";
        }
      }catch(e){
        if(signal.aborted || !current())throw e;
        partial=undefined;
        if(replyToken!==drawn)report("Giữ bản dựng gần nhất, chưa dùng được bản sửa sau khi xem ảnh: "+reason(e),true);
      }
      target=previousTarget;
      replyToken=drawn;
    }
    try{
      const command=incoming?incoming.command:{op:"program",parameters};
      const key=replyToken;
      let result=await review(command,automatic);
      check();
      if(!incoming?.restored)await stage(result,key);
      // Mark the whole review before starting so reopening cannot restart the loop.
      if(automatic && result.program && chatReady() && photoReview()){
        if(storeId){
          try{
            photos=await referenceViews(storeId,useChatStore.getState().messages,[key,...drawingTurns(store.getState().turns,path)],signal);
            if(photos){
              best=await compareViews(result.doc,photos,signal);
              scoreLog.push(scores(best));
            }
          }catch{
            check();
            traceWarning+=" · Không chấm được đường bao, dùng ảnh kết xuất thông thường.";
          }
          check();
        }
        recordCadTurn(storeId,key,{path,looked:true});
        result=await reviewPictures(result,async (built,attempt)=>{
          check();
          if(!chatReady())return;
          const decision=await coordinateCad(storeId,sessionFile,key,{kind:"picture",attempt});
          if(decision.action==="stop"){
            if(decision.reason==="cancelled")controller.abort("cancel");
            return;
          }
          reviewToken=key;
          if(signal.aborted)stopReview();
          check();
          const progress="AI đang xem ảnh bản vẽ "+decision.attempt+"/"+decision.limit+"…";
          setStep(progress);
          markBuilding(key,progress);
          const correction=await look(built,key);
          setStep(undefined);
          return correction;
        });
        check();
      }
      // Every chat command is saved once it builds. "Hoàn tác" takes it back.
      const saved=await cadAction(storeId,path,{op:"apply",token:key,run:reviewToken},sessionFile);
      if(!saved) throw Error("Dự án đã đổi nên chưa lưu được.");
      const miss=/lệch [^·]+/.exec(result.summary)?.[0].trim();
      if(miss)updateCadFile(storeId,path,{miss:{text:miss,history:saved.project}});
      const comparison=best?"IoU 4 góc: "+scoreLog.join(" → ")+" · Giữ "+(100*best.mean).toFixed(1)+"% trung bình. ":"";
      const summary=comparison+result.summary+traceWarning;
      report(summary,false,true);
      if(key!==replyToken)recordCadTurn(storeId,key,{path,text:summary,failed:false,saved:true,stopped:undefined});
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
        const {doc,focus,token,count,remaining,solids,expected,expectedPart}=partial;
        try {
          const staged=await cadAction(storeId,path,{op:"stage",run:reviewToken,proposal:{
            token,request,doc,focus,incomplete:true,expected,expectedPart
          }},file);
          if(!staged?.review?.incomplete || staged.review.token!==token)throw Error("Không lưu được bản nháp. Kiểm tra phiên bản backend.");
          cache.current=solids;
          const text="Bản nháp · Đã dựng "+count+"/"+doc.parts.length+" chi tiết. "+
            (remaining.length?"Còn lỗi hoặc đang chờ: "+remaining.join(", ")+". ":"");
          report((token===replyToken?"":"Giữ bản nháp trước đó. ")+text+message,true);
          updateCadFile(storeId,path,{cadDraft:undefined});
          applied();
          return;
        }catch(saveError){
          setError(message+" "+reason(saveError));report(message,true);return;
        }
      }
      setError(message);report(message,true);
    }finally{
      signal.removeEventListener("abort",stopReview);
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
    <span role="status">{waitingForEdit?"AI đang chỉnh sửa bản vẽ…":step??(selected?"Đang cập nhật mô hình…":"Đang vẽ…")}
      {showing && <small>Đã dựng {preview?.done}/{showing.total} chi tiết</small>}
    </span>
    {waitingForEdit?<Button size="sm" onClick={()=>void stop()}>Dừng sửa</Button>
      :job && <Button size="sm" onClick={()=>job.abort("cancel")}>Dừng dựng</Button>}
  </div>;
  function dismiss(){
    if(draft && file?.cadDraft===draft)updateCadFile(storeId,path,{cadDraft:undefined});
    applied();
  }
  const notice=!!draft;
  return <section className={styles.editPanel} aria-label={notice?"Kết quả dựng hình":"Tham số dự án"}>
    {!notice && <div className={styles.row}>
      <strong>Tham số dự án</strong>
      <Button size="sm" onClick={dismiss}>Đóng</Button>
    </div>}
    {stale?<p role="alert">Dự án đã đổi. Tắt tab, mở lại rồi thử lại.</p>:!notice &&
      <form className={styles.parameters} onSubmit={e=>{
        e.preventDefault();
        const entries=Array.from(new FormData(e.currentTarget),([k,v])=>[k,Number(v)]);
        void propose(Object.fromEntries(entries));
      }}>
        {Object.entries(history.current.parameters??{}).map(([k,v])=><label key={k} className={styles.row}>
          {k}<Input name={k} type="number" required step="any" defaultValue={v}/>
        </label>)}
        <Button variant="plain" type="submit">Đổi tham số</Button>
      </form>}
    {error && !waitingForEdit && <p role="alert">{error}</p>}
    {error && !stale && !busy && recovery && <Button onClick={()=>propose(undefined,{
      request:recovery.request,token:recovery.token,command:null,restored:recovery
    })}>Dùng bản đã dựng</Button>}
    {notice && <Button size="sm" onClick={dismiss}>Đóng</Button>}
  </section>;
}
