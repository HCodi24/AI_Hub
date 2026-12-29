import type {Project} from "./mscad";
type Line=[number,number,number,number];
type Sheet=NonNullable<Project["sheet"]>;
export type Page={lines:Line[];texts:[number,number,string][]};

export type Views={min:number[];max:number[];views:Line[][]};
export function pageFor(data:Views,sheet:Sheet):Page{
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
