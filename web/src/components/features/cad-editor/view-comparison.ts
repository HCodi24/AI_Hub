import { z } from "zod";
import { cadToken } from "@/lib/cad/ai-cad";
import type { Project } from "@/lib/cad/mscad";
import type { ChatMessage } from "@/schema/chat.schema";

const side=128;
const view=z.object({azimuth:z.number(),elevation:z.number(),iou:z.number().min(0).max(1)});
const report=z.object({views:z.array(view).length(4),mean:z.number(),improved:z.boolean(),overlays:z.array(z.string()).length(4)});
export type ViewReport=z.infer<typeof report>;

export async function referenceViews(chat:string,messages:ChatMessage[],tokens:string[],signal:AbortSignal){
  // Only use photos from the drawing's own request, never a generated review sheet.
  for(let i=messages.length-1;i>0;i--){
    const reply=messages[i];
    if(reply.role!=="assistant" || !tokens.includes(cadToken(reply.content)??""))continue;
    const request=messages[i-1];
    if(request.role!=="user" || request.content.includes("Review the built drawing"))continue;
    const images=request.attachments.filter(a=>a.mime.startsWith("image/") && a.name!=="ban-ve.webp");
    if(!images.length)continue;
    if(images.length!==4)return;
    const photos=[];
    for(const file of images){
      const ext=file.mime==="image/jpeg"?"jpg":file.mime.split("/")[1];
      const res=await fetch("/api/attachments/"+encodeURIComponent(chat)+"/"+encodeURIComponent(file.id+"."+ext),{signal});
      if(!res.ok)return;
      const image=await createImageBitmap(await res.blob());
      try{
        const canvas=document.createElement("canvas");
        canvas.width=canvas.height=side;
        const ctx=canvas.getContext("2d")!;
        const scale=side/Math.max(image.width,image.height);
        const w=Math.round(image.width*scale),h=Math.round(image.height*scale);
        ctx.fillStyle="white";
        ctx.fillRect(0,0,side,side);
        ctx.drawImage(image,0,0,1,1,0,0,side,side);
        ctx.drawImage(image,Math.floor((side-w)/2),Math.floor((side-h)/2),w,h);
        const pixels=ctx.getImageData(0,0,side,side).data;
        let bytes="";
        for(let j=0;j<pixels.length;j+=4)bytes+=String.fromCharCode(pixels[j],pixels[j+1],pixels[j+2]);
        const angle=/(?:goc|góc|azimuth)[_ -]?(-?\d{1,3})\b/i.exec(file.name);
        photos.push({rgb:btoa(bytes),azimuth:angle?Number(angle[1]):undefined});
      }finally{image.close();}
    }
    return photos;
  }
}

export async function compareViews(doc:Project,photos:NonNullable<Awaited<ReturnType<typeof referenceViews>>>,signal:AbortSignal,previous?:ViewReport){
  const res=await fetch("/api/cad/compare-views",{method:"POST",headers:{"Content-Type":"application/json"},signal,
    body:JSON.stringify({doc,photos,previous:previous?.views})});
  if(!res.ok)throw Error("Không đối chiếu được bốn đường bao.");
  return report.parse(await res.json());
}

export function overlaySheet(result:ViewReport){
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=side*2;
  const ctx=canvas.getContext("2d")!;
  const palette=[[255,255,255],[230,80,32],[30,116,214],[52,57,67]];
  result.overlays.forEach((value,i)=>{
    const data=atob(value),tile=ctx.createImageData(side,side);
    if(data.length!==side*side)throw Error("Sai kích thước ảnh đối chiếu.");
    for(let j=0;j<data.length;j++){
      tile.data.set(palette[data.charCodeAt(j)],4*j);
      tile.data[4*j+3]=255;
    }
    ctx.putImageData(tile,(i%2)*side,Math.floor(i/2)*side);
  });
  return canvas.toDataURL("image/webp",0.98).split(",")[1];
}
export const scores=(result:ViewReport)=>result.views.map(v=>(100*v.iou).toFixed(1)).join("/")+"%";
