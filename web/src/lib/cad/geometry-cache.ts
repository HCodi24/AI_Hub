import type { Part, Solid } from "./mscad";
import type { LoadedModel } from "./load-model";

// Reloading the viewport can replay the same solids without restarting the CAD build.
export class ProjectStream {
  missingRegions:import("./mscad").MissingRegion[]=[];
  fallback?:{part:Part;solid:Solid;step?:number;sketch?:import("./mscad").Sketch};
  readonly items:{part:Part;solid:Solid}[]=[];
  readonly total:number;
  private finished=false;
  private changes=new EventTarget();
  constructor(total:number){this.total=total;}
  append(item:{part:Part;solid:Solid}){
    this.items.push(item);
    this.changes.dispatchEvent(new Event("change"));
  }
  finish(){
    this.finished=true;
    this.changes.dispatchEvent(new Event("change"));
  }
  async *batches(signal:AbortSignal){
    let offset=0;
    for(;;){
      signal.throwIfAborted();
      if(offset<this.items.length){
        const batch=this.items.slice(offset);
        offset+=batch.length;
        yield batch;
      }else if(this.finished)return;
      else await new Promise<void>(resolve=>{
        const wake=()=>{
          this.changes.removeEventListener("change",wake);
          signal.removeEventListener("abort",wake);
          resolve();
        };
        this.changes.addEventListener("change",wake);
        signal.addEventListener("abort",wake);
      });
    }
  }
}

// Only decoded buffers are retained here. Never retain a project or a second STEP copy.
export class GeometryCache {
  private entries=new Map<ArrayBuffer,{model:LoadedModel;size:number}>();
  private used=0;
  private readonly limit:number;
  constructor(limit=64*1024*1024){this.limit=limit;}
  get(packet:ArrayBuffer){
    const hit=this.entries.get(packet);
    if(!hit)return;
    this.entries.delete(packet);
    this.entries.set(packet,hit);
    return hit.model;
  }
  put(packet:ArrayBuffer,model:LoadedModel){
    const size=model.meshes.reduce((n,m)=>n+m.positions.byteLength+(m.normals?.byteLength??0)
      +(m.indices?.byteLength??0)+256*m.faces.length,packet.byteLength);
    if(size>this.limit || this.entries.has(packet))return;
    for(const [key,old] of this.entries){
      if(this.used+size<=this.limit)break;
      this.entries.delete(key);
      this.used-=old.size;
    }
    this.entries.set(packet,{model:{meshes:model.meshes,brep:model.brep,unit:model.unit},size});
    this.used+=size;
  }
}

// Bound both the number of active decoders and the queue of ready meshes.
// Occurrences keep separate names/materials and share immutable buffers.
export async function* decodeParts(solids:Solid[],width:number,cache:GeometryCache,
  read:(solid:Solid,lane:number)=>Promise<LoadedModel>,signal:AbortSignal){
  if(!Number.isInteger(width)||width<1)throw Error("Invalid worker count");
  const pending=new Map<ArrayBuffer,Promise<LoadedModel>>();
  for(let i=0;i<solids.length;i+=width){
    signal.throwIfAborted();
    const batch=solids.slice(i,i+width).map((solid,lane)=>{
      const key=solid.packet;
      let result=pending.get(key);
      if(!result){
        const hit=cache.get(key);
        result=hit?Promise.resolve(hit):read(solid,lane).then(model=>{
          signal.throwIfAborted();
          const geometry={meshes:model.meshes,brep:model.brep,unit:model.unit};
          cache.put(key,geometry);
          return geometry;
        });
        pending.set(key,result);
      }
      return result;
    });
    const models=await Promise.all(batch);
    for(const model of models){signal.throwIfAborted();yield model;}
  }
}
