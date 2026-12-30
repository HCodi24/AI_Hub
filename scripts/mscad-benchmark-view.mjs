// Headless four-view sheet for the offline benchmark. Input is OCCT mesh data only.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import sharp from "../web/node_modules/sharp/dist/index.cjs";
import {Vector3} from "../web/node_modules/three/build/three.module.js";
globalThis.self={};
await import("../web/public/native-step.js");

const dir=process.argv[2], read=name=>readFileSync(join(dir,name));
const {parts,min,max}=JSON.parse(read("mesh.json"));
const center=new Vector3().fromArray(min).lerp(new Vector3().fromArray(max),0.5);
const tile=512, width=2*tile, scale=0.92*tile/center.distanceTo(new Vector3().fromArray(max))/2;
const pixels=Buffer.alloc(width*width*3,255);
const depth=new Float64Array(width*width).fill(-Infinity);
const directions=[[1,-1,0.8],[0,-1,0],[1,0,0],[-1,1,0.8]];
for(const [index,color] of parts.entries()){
  const raw=read(index+".mesh");
  const {meshes}=self.decodeNativeStep(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.length));
  const rgb=color.match(/[a-f0-9]{2}/gi).map(s=>parseInt(s,16));
  for(const [view,dir] of directions.entries()){
    const normal=new Vector3(...dir).normalize();
    const right=new Vector3().crossVectors(new Vector3(0,0,1),normal).normalize();
    const up=new Vector3().crossVectors(normal,right);
    for(const mesh of meshes){
      const pts=[],coords=mesh.attributes.position.array,ids=mesh.index.array;
      for(let k=0;k<coords.length;k+=3){
        const v=new Vector3().fromArray(coords,k).sub(center);
        pts.push([tile/2+scale*v.dot(right),tile/2-scale*v.dot(up),scale*v.dot(normal)]);
      }
      for(let k=0;k<ids.length;k+=3){
        const [x,y,z]=pts[ids[k]], [a,b,c]=pts[ids[k+1]], [d,e,f]=pts[ids[k+2]];
        const cross=new Vector3(a-x,b-y,c-z).cross(new Vector3(d-x,e-y,f-z));
        const det=cross.z;
        if(Math.abs(det)<1e-9)continue;
        const shade=0.52+0.48*Math.abs(cross.normalize().dot(new Vector3(-0.36,-0.48,0.8)));
        for(let j=Math.max(0,Math.ceil(Math.min(y,b,e)));j<tile && j<=Math.max(y,b,e);j++){
          for(let i=Math.max(0,Math.ceil(Math.min(x,a,d)));i<tile && i<=Math.max(x,a,d);i++){
            const u=((i-x)*(e-y)-(j-y)*(d-x))/det, v=((a-x)*(j-y)-(b-y)*(i-x))/det;
            if(u<0 || v<0 || u+v>1)continue;
            const p=(j+(view>>1)*tile)*width+i+(view%2)*tile;
            const h=z+u*(c-z)+v*(f-z);
            if(h<=depth[p])continue;
            depth[p]=h;
            for(let t=0;t<3;t++)pixels[p*3+t]=rgb[t]*shade;
          }
        }
      }
    }
  }
}
await sharp(pixels,{raw:{width,height:width,channels:3}}).png().toFile(join(dir,"views.png"));
