import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import type {Part,Sketch} from "../src/lib/cad/mscad/index.ts";
export function assemblyTransform(part:Part,parts:Part[],sketches:Sketch[]=[]){
  const seen=new Set<string>();
  function frame(p:Part){
    const origin=p.shape?p.xyz:sketches.find(s=>s.id===p.features?.[0]?.sketch)?.plane.origin??[0,0,0];
    return new Matrix4().makeRotationZ(p.shape?p.yaw:0).setPosition(...origin);
  }
  function world(p:Part):Matrix4{
    if(seen.has(p.id)) throw Error("Liên kết lắp ráp tạo vòng lặp.");
    seen.add(p.id);
    const m=p.mount;
    if(!m) return frame(p);
    let [x,y,z]=m.offset;
    let [rx,ry,rz]=m.rotation;
    let ref=new Matrix4();
    if(m.kind!=="free"){
      const parent=parts.find(item=>item.id===m.parent);
      if(!parent || m.fixed) throw Error("Kiểm tra chi tiết chuẩn và trạng thái cố định.");
      ref=world(parent);
      rx=ry=0;
      if(m.kind==="concentric") x=y=0;
      if(m.kind==="plane") z=0;
      if(m.kind==="distance") z=m.value;
      if(m.kind==="angle"){rx=m.value;rz=0;}
    }
    const rad=Math.PI/180;
    return ref.multiply(new Matrix4().makeRotationFromEuler(new Euler(rx*rad,ry*rad,rz*rad,"ZYX")).setPosition(x,y,z));
  }
  const mat=world(part).multiply(frame(part).invert());
  return [...new Vector3().setFromMatrixPosition(mat).toArray(),...new Quaternion().setFromRotationMatrix(mat).normalize().toArray()];
}
