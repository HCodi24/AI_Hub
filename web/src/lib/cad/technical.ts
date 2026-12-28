import type {Project} from "./mscad";
type P=[number,number,number];
type Line=[number,number,number,number];
type Sheet=NonNullable<Project["sheet"]>;
export type Page={lines:Line[];texts:[number,number,string][]};

// Single-solid packet produced by mutis_primitive. Ignore triangle diagonals within a face.
export function projections(packets:ArrayBuffer[],cut:number|null){
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  const views:Line[][]=[[],[],[],[]];
  const axes=[[0,2],[0,1],[1,2]];
  let count=0;
  for(const buffer of packets){
    const words=new Uint32Array(buffer),floats=new Float32Array(buffer);
    let i=0;
    const word=()=>words[i++];
    function text(){const len=word(); i+=Math.ceil(len/4);}
    function color(){if(word()) i+=6;}
    if(word()!==1) throw Error("Phiên bản hình học chưa hỗ trợ.");
    text();word();text();color();
    while(word()){
      color();
      const size=word()/4,normals=word()/4,indices=word()/4;
      if((count+=indices/3)>1000000 || i+size+normals+indices>words.length) throw Error("Bản vẽ vượt giới hạn một triệu tam giác hoặc dữ liệu lỗi.");
      const pos=i;
      i+=size+normals;
      const end=i+indices;
      if(cut===null){
        for(let j=0;j<size;j++){
          const d=j%3,v=floats[pos+j];
          min[d]=Math.min(min[d],v);
          max[d]=Math.max(max[d],v);
        }
        i=end;
        continue;
      }
      const vertex=(id:number):P=>{
        const start=pos+id*3;
        return [floats[start],floats[start+1],floats[start+2]];
      };
      const edges=new Map<number,{a:P;b:P;sign:number[]}>();
      function line(a:P,b:P,v:number){
        const [x,y]=axes[v];
        if(a[x]!==b[x]||a[y]!==b[y]) views[v].push([a[x],a[y],b[x],b[y]]);
      }
      while(i<end){
        const ids=[word(),word(),word()];
        const pts=ids.map(vertex);
        const signs=axes.map(([x,y])=>Math.sign((pts[1][x]-pts[0][x])*(pts[2][y]-pts[0][y])-(pts[1][y]-pts[0][y])*(pts[2][x]-pts[0][x])));
        const cross:P[]=[];
        for(let j=0;j<3;j++){
          const k=(j+1)%3,a=pts[j],b=pts[k];
          for(let d=0;d<3;d++){min[d]=Math.min(min[d],a[d]);max[d]=Math.max(max[d],a[d]);}
          const key=Math.min(ids[j],ids[k])*size+Math.max(ids[j],ids[k]);
          const prev=edges.get(key);
          if(prev){
            edges.delete(key);
            signs.forEach((s,v)=>{if(s!==prev.sign[v])line(a,b,v);});
          }else edges.set(key,{a,b,sign:signs});
          if((a[2]<cut)!==(b[2]<cut)){
            const t=(cut-a[2])/(b[2]-a[2]);
            cross.push([a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1]),cut]);
          }
        }
        if(cross.length===2) views[3].push([cross[0][0],cross[0][1],cross[1][0],cross[1][1]]);
      }
      for(const {a,b} of edges.values()) for(let v=0;v<3;v++) line(a,b,v);
    }
  }
  if(!min.every(Number.isFinite)) throw Error("Không có hình học.");
  return {min,max,views};
}

export function pageFor(data:ReturnType<typeof projections>,sheet:Sheet):Page{
  const {min,max,views}=data;
  const size=max.map((v,i)=>v-min[i]);
  const scale=Math.min(112/Math.max(size[0],size[1]),59/Math.max(size[1],size[2]));
  const lines:Line[]=[[5,5,292,5],[292,5,292,205],[292,205,5,205],[5,205,5,5],[5,185,292,185],[165,185,165,205],[230,185,230,205]];
  const texts:Page["texts"]=[];
  const fmt=(n:number)=>Number(n.toFixed(3)).toString();
  const labels=["ĐỨNG · XZ","BẰNG · XY","CẠNH · YZ","MẶT CẮT · Z = "+fmt(sheet.cut)+" mm"];
  views.forEach((segments,i)=>{
    const x=i===2?1:0,y=i%2?1:2;
    const cx=i<2?76:219, cy=i%2?134:44;
    const w=size[x]*scale,h=size[y]*scale;
    const l=cx-w/2,t=cy-h/2;
    texts.push([cx,cy-34,labels[i]]);
    if(!segments.length){texts.push([cx,cy,"Không giao mô hình"]);return;}
    for(const [a,b,c,d] of segments)lines.push([l+(a-min[x])*scale,t+(max[y]-b)*scale,l+(c-min[x])*scale,t+(max[y]-d)*scale]);
    if(sheet.dimensions && i!==3){
      const r=l+w,b=t+h;
      lines.push([l,b+5,r,b+5],[l,b+1,l,b+7],[r,b+1,r,b+7],[r+5,t,r+5,b],[r+1,t,r+7,t],[r+1,b,r+7,b]);
      texts.push([cx,b+10,fmt(size[x])],[r+10,cy,fmt(size[y])]);
    }
  });
  texts.push([85,193,sheet.title],[85,201,"Người vẽ · "+sheet.author],[197,193,"Số bản vẽ"],[197,201,sheet.code],
    [261,193,"A4 · mm · 1/1"],[261,201,"Tỉ lệ "+Number(scale.toPrecision(5))+" : 1"]);
  return {lines,texts};
}

export function pdfFromJpeg(jpeg:Blob){
    const draw="q 841.89 0 0 595.28 0 0 cm /Picture Do Q\n";
    const chunks:BlobPart[]=["%PDF-1.4\n"];
    let length=9;
    const offsets=[0];
    function object(body:string,image?:Blob){
      offsets.push(length);
      const start=offsets.length-1+" 0 obj\n"+body;
      const end=(image?"\nendstream":"")+"\nendobj\n";
      chunks.push(start,image??"",end);
      length+=start.length+(image?.size??0)+end.length;
    }
    object("<< /Type /Catalog /Pages 2 0 R >>");
    object("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    object("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 841.89 595.28] /Resources << /XObject << /Picture 5 0 R >> >> /Contents 4 0 R >>");
    object("<< /Length "+draw.length+" >>\nstream\n"+draw+"endstream");
    object("<< /Type /XObject /Subtype /Image /Width 3564 /Height 2520 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+jpeg.size+" >>\nstream\n",jpeg);
    chunks.push("xref\n0 6\n0000000000 65535 f \n"+offsets.slice(1).map(v=>String(v).padStart(10,"0")+" 00000 n \n").join("")+
      "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+length+"\n%%EOF\n");
    return new Blob(chunks,{type:"application/pdf"});
}

export function dxf(page:Page){
  const out=["0","SECTION","2","HEADER","9","$ACADVER","1","AC1009","9","$INSUNITS","70","4","0","ENDSEC","0","SECTION","2","ENTITIES"];
  for(const [x,y,u,v] of page.lines)out.push("0","LINE","8","0","10",String(x),"20",String(210-y),"11",String(u),"21",String(210-v));
  for(const [x,y,s] of page.texts){
    const value=s.replace(/[\r\n]/g," ").replace(/[^\x20-\x7e]/g,c=>"\\U+"+c.charCodeAt(0).toString(16).toUpperCase().padStart(4,"0"));
    if(value)out.push("0","TEXT","8","0","10",String(x),"20",String(210-y),"40","3","1",value,"72","1","11",String(x),"21",String(210-y));
  }
  return out.join("\r\n")+"\r\n0\r\nENDSEC\r\n0\r\nEOF\r\n";
}
