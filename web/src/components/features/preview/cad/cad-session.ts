import {historySchema,projectSchema,type Project} from "@/lib/cad/mscad";
import {blankCadHistory,forgetCadDrawing,previewStoreFor,updateCadFile,type PreviewFile,type CadReview} from "../preview-file-store";

type Action =
  | {op:"compile";command:unknown;outlinePatches?:unknown[];token?:string;selected?:string}
  | {op:"splitjoint";picks:{part:string;point:number[]}[]}
  | {op:"open"}
  | {op:"select";selected?:string;face?:string}
  | {op:"stage";proposal:CadReview;run?:string}
  | {op:"apply";token:string;run?:string;finish?:boolean}
  | {op:"cancel"|"redo"|"splitcolors"}
  | {op:"undo";chatUndo?:boolean}
  | {op:"change";doc:Project;selected?:string};

type ReviewEvent = {kind:"stop"} | {kind:"picture";attempt:number} |
  {kind:"repair";attempt:number;failures:number;diagnostic:unknown;fixedCut:boolean;singlePass:true};

async function request(id:string|null,file:Pick<PreviewFile,"path"|"sessionRevision"|"project">,action:Action|{op:"intent";text:string;face:boolean}|{op:"delete"}|{op:"coordinate";token:string;event:ReviewEvent}|{op:"trace";token:string;attempt:number;frame:unknown}){
  const response=await fetch("/api/cad/session",{
    signal:action.op==="trace" || action.op==="coordinate"?AbortSignal.timeout(3000):undefined,
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({chat:id||null,project:file.path.split(":").at(-1),revision:file.sessionRevision,
      ...action,...(action.op==="open"?{history:file.project}:{})})
  });
  if(response.status===409)throw Error("Phiên CAD đã thay đổi. Đóng và mở lại bản vẽ để đồng bộ.",{cause:"service"});
  if(response.status===410){
    forgetCadDrawing(file.path);
    throw Error("Bản vẽ này đã bị xóa.",{cause:"service"});
  }
  if(!response.ok)throw Error("Không cập nhật được phiên CAD ("+response.status+"). Kiểm tra phiên bản backend MutiS.",{cause:"service"});
  return response.json();
}

export async function saveCadTrace(id:string|null,file:PreviewFile,token:string,attempt:number,frame:unknown){
  const data=await request(id,file,{op:"trace",token,attempt,frame});
  return data.recorded===attempt;
}

export async function coordinateCad(id:string|null,file:PreviewFile|undefined,token:string,event:ReviewEvent){
  if(!id || !file?.sessionRevision)throw Error("Phiên CAD chưa sẵn sàng.");
  const data=await request(id,file,{op:"coordinate",token,event});
  if(data.revision!==file.sessionRevision || data.token!==token ||
    (data.action!=="stop" && (event.kind==="stop" || data.action!==event.kind ||
      data.attempt!==event.attempt || !Number.isInteger(data.limit) || data.limit<data.attempt)))
    throw Error("Máy chủ chưa xác nhận lượt AI CAD.",{cause:"service"});
  return data as {action:"stop"|"repair"|"picture";attempt:number;limit:number;reason?:string};
}

export async function deleteCadDrawing(path:string){
  if(!path.startsWith("mscad:v1:"))throw Error("Đường dẫn bản vẽ không hợp lệ.");
  const result=await request(null,{path},{op:"delete"});
  if(result?.deleted!==true)throw Error("Máy chủ chưa xác nhận xóa bản vẽ.");
  forgetCadDrawing(path);
}

export async function cadIntent(id:string,file:PreviewFile,text:string,face:boolean):Promise<{action:"chat"|"new"|"confirm"|"undo"|"redo"|"cancel"|"edit"|"context";context?:{pending:boolean;lastRequest?:string;selected?:string;face?:string}}>{
  return request(id,file,{op:"intent",text,face});
}

export type OutlineRepair={feedback:string;diagnostic:unknown};
export async function compileCad(id:string|null,file:PreviewFile|undefined,command:unknown,selected?:string,token?:string,
  repair?:(issue:OutlineRepair,error:Error)=>Promise<unknown>){
  if(!file?.sessionRevision)throw Error("Phiên CAD chưa sẵn sàng.",{cause:"service"});
  const outlinePatches:unknown[]=[];
  let data=await request(id,file,{op:"compile",command,selected,token});
  if(data.error && data.outlineRepair && repair){
    outlinePatches.push(await repair(data.outlineRepair,Error(data.error)));
    data=await request(id,file,{op:"compile",command,selected,token,outlinePatches});
  }
  if(data.error)throw Error(data.error);
  return {doc:projectSchema.parse(data.doc),part:{id:String(data.focus)},expected:data.expected??undefined,expectedPart:data.expectedPart??undefined,
    summary:data.changed+" chi tiết thay đổi"};
}

export async function cadAction(id:string|null,path:string,action:Exclude<Action,{op:"compile"}>,expected?:PreviewFile){
  const current=()=>previewStoreFor(id).getState().files.find(f=>f.path===path);
  const file=current();
  if(!file?.project || (expected && expected.sessionRevision!==file.sessionRevision) ||
      (action.op!=="open" && !file.sessionRevision))throw Error("Phiên CAD chưa sẵn sàng hoặc đã đổi.");
  const unchanged=()=>current()?.project===file.project && current()?.sessionRevision===file.sessionRevision;
  let data=await request(id,file,action);
  if(!unchanged())return;
  // Reading the thumbnail can create an empty session. An open alone never replaces it.
  if(action.op==="open" && file.galleryRestore && !data.pending && blankCadHistory(historySchema.parse(data.history))){
    const {doc,partial}=file.galleryRestore;
    const focus=doc.parts[0].id;
    if(!data.revision)throw Error("Không xác định được phiên CAD để khôi phục.");
    data=await request(id,{path,sessionRevision:data.revision},partial
      ? {op:"stage",proposal:{doc,focus,incomplete:true,token:crypto.randomUUID(),request:"Khôi phục bản nháp từ thư viện"}}
      : {op:"change",doc,selected:focus});
    if(!unchanged())return;
    const restored=partial?data.pending?.incomplete && data.pending.doc:data.history?.current;
    if(!data.revision || restored?.parts?.[0]?.id!==focus)
      throw Error("Máy chủ chưa xác nhận khôi phục bản vẽ.");
  }
  const review:CadReview|undefined=action.op==="select"?file.review:
    data.pending?{...data.pending,doc:projectSchema.parse(data.pending.doc)}:undefined;
  const patch:Partial<PreviewFile>={sessionRevision:data.revision,selectedId:data.selected??undefined,
    faceNote:data.face??undefined,review};
  if(action.op==="open")patch.galleryRestore=undefined;
  if(action.op!=="select" && action.op!=="stage" && action.op!=="cancel"){
    patch.project=historySchema.parse(data.history);
    patch.cadDraft=action.op==="open" ? (review?.incomplete?undefined:review
      ? {request:review.request,token:review.token,command:null,restored:review}
      : data.history.current.parts.length || data.history.past.length || data.history.future.length ? undefined : file.cadDraft)
      : undefined;
  }
  const split: {count:number;skipped:string[]} | undefined = (action.op==="splitcolors" || action.op==="splitjoint") ? data.split : undefined;
  if(split?.count!==0) updateCadFile(id,path,patch);
  return {...patch,split};
}
