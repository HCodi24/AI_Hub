import { DialogSurface } from "@/components/surface/surface";
import { Dropdown } from "@/components/select/select";
import { Textarea, Input } from "@/components/input/input";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/button/button";
import { buildWithRepair, partSchema, validEdgeGroups, type Feature, type Part, type Project, type SketchRepair, type Solid } from "@/lib/cad/mscad";
import styles from "./primitive-dialog.module.css";

const names = {
  curvedrod:"Thanh cong", curvedcut:"Khoét theo đường cong", extrude:"Đùn khối", revolve:"Xoay tạo khối", revolvecut:"Khoét tròn xoay", loft:"Nối tiết diện", sweep:"Quét theo đường dẫn",
  cut:"Cắt đùn", fuse:"Cộng khối", common:"Giữ phần giao", fillet:"Bo cạnh", chamfer:"Vát cạnh",
  shell:"Tạo vỏ", pattern:"Nhân bản thẳng", mirror:"Đối xứng", ring:"Xếp theo vòng", symmetry:"Đối xứng giữ gốc",
};
type Op=Feature["kind"];
const starts:Op[]=["extrude","revolve","loft","sweep","curvedrod"];
const modifies:Op[]=["cut","revolvecut","curvedcut","fuse","common","fillet","chamfer","shell","pattern","mirror","ring","symmetry"];
const hints:Record<Op,string>={
  curvedrod:"Nhập 3–16 dòng, mỗi dòng gồm X Y Z và bán kính (mm).",
  curvedcut:"Nhập 3–16 dòng X Y Z và bán kính lỗ (mm). Hai đầu phải vượt ra ngoài thành để lỗ thông.",
  extrude:"Đùn theo pháp tuyến mặt vẽ. Nhập số âm để đảo chiều.",
  cut:"Để cắt vào mặt ngoài, nhập chiều sâu âm. Dao cắt phải chạm vật liệu.",
  fuse:"Thêm phần đùn vào chi tiết đang chọn.",
  common:"Chỉ giữ phần chung giữa chi tiết và phần đùn.",
  revolve:"Trục đi qua gốc tọa độ Sketch. Đặt tiết diện về một phía của trục.",
  revolvecut:"Xoay tiết diện quanh trục qua gốc tọa độ Sketch rồi trừ khỏi khối. Đặt tiết diện về một phía của trục.",
  loft:"Chọn hai tiết diện kín trên hai mặt phẳng khác nhau.",
  sweep:"Đường dẫn phải bắt đầu trên mặt tiết diện và nối liền, không gãy góc.",
  fillet:"Bo tất cả cạnh phù hợp của chi tiết.",
  chamfer:"Vát các cạnh đã chọn.",
  shell:"Bỏ mặt phẳng ngoài cùng theo chiều dương của trục và tạo thành vào trong.",
  pattern:"Số lượng tính cả bản gốc. Các bản sao nằm trong cùng một chi tiết.",
  mirror:"Phản chiếu chi tiết qua mặt phẳng tọa độ đã chọn.",
  ring:"Lặp lại lệnh cắt hoặc ghép ngay phía trước quanh trục qua gốc tọa độ. Số lượng tính cả bản gốc.",
  symmetry:"Giữ chi tiết và ghép thêm bản phản chiếu qua mặt phẳng tọa độ đã chọn.",
};
function defaults(kind:Op) {
  if(kind==="revolve" || kind==="revolvecut") return 360;
  if(kind==="pattern") return 100;
  if(kind==="ring") return 60;
  if(kind==="cut") return -20;
  return ["extrude","common","fuse"].includes(kind)?20:2;
}

export function FeatureDialog({selected,preferred,full,close,save,initial,doc}:{
  doc:Project;
  initial?:number;
  selected?:Part; preferred?:string; full:boolean; close:()=>void;
  save:(part:Part,solid:Solid,repair?:SketchRepair)=>void;
}) {
  const sketches=doc.sketches??[];
  const dialog=useRef<HTMLDialogElement>(null);
  const job=useRef<AbortController|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [mode,setMode]=useState(initial!==undefined?String(initial):!selected || (preferred && !full) ? "new":"append");
  const [op,setOp]=useState<Op>(selected?.features?.[Number(mode)]?.kind??(mode==="new"?"extrude":sketches.length?"cut":"fillet"));
  const [support,setSupport]=useState<NonNullable<Feature["support"]>>(selected?.features?.[Number(mode)]?.support??"fixed");
  const list=selected?.features ?? [];
  const linked=list[0]?.kind==="extrude" && ["cut","common","fuse"].includes(op);
  const through=linked && support==="through";
  const index=Number(mode);
  const old=list[index];
  const newPart=mode==="new";
  const first=newPart || (index===0 && !selected?.shape);
  const curved=op==="curvedrod"||op==="curvedcut";
  const profile=(op!=="curvedrod" && starts.includes(op))||["fuse","common","cut","revolvecut"].includes(op);
  const pair=op==="loft"||op==="sweep";
  const turned=op==="revolve"||op==="revolvecut";
  const mirrored=op==="mirror"||op==="symmetry";
  const degrees=turned||op==="ring";
  const showAxis=mirrored||["pattern","shell","revolve","revolvecut","ring"].includes(op);
  const axisNames=mirrored?["YZ","XZ","XY"]:turned?["X","Y"]:["X","Y","Z"];
  const signed=["extrude","cut","common","fuse","pattern","revolve","revolvecut","ring"].includes(op);
  const valueLabel=degrees?"Góc":op==="pattern"?"Bước":op==="fillet"?"Bán kính":op==="chamfer"?"Khoảng vát":op==="shell"?"Độ dày":"Chiều sâu";
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>{job.current?.abort();el.close();};
  },[]);
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(job.current) return;
    const fields=new FormData(e.currentTarget);
    const remove=(e.nativeEvent as SubmitEvent).submitter?.getAttribute("value")==="remove";
    const feature:Feature={kind:op,value:Number(fields.get("value")??0),axis:Number(fields.get("axis")??0),
      count:Number(fields.get("count")??2),sketch:profile?String(fields.get("sketch")):undefined,
      second:pair?String(fields.get("second")):undefined,support:linked?support:undefined};
    if(op==="cut" && list[index]?.grow!==undefined)feature.grow=list[index].grow;
    if((op==="curvedrod"||op==="curvedcut") && !remove){
      const points=String(fields.get("points")).trim().split(/\r?\n/).map(row=>row.trim().split(/\s+/).map(Number));
      if(points.some(p=>p.length!==4))return setError(hints[op]);
      feature.points=points as Feature["points"];
    }
    if(through) feature.value=-list[0].value;
    if(op==="fillet" || op==="chamfer"){
      const groups=String(fields.get("groups")??"").trim().toLowerCase();
      const edges=fields.getAll("edges").map(String);
      if(!remove && groups && edges.length)return setError("Chọn mặt bằng ô đánh dấu hoặc nhập nhóm cạnh.");
      if(groups || edges.length)feature.edges=groups?[groups]:edges;
      if(!remove && feature.edges && (fields.has("vertical") || !validEdgeGroups(feature.edges)))
        return setError("Mỗi nhóm cần một hoặc hai mặt khác trục. Bỏ chọn chế độ cạnh đứng.");
    }
    if(op==="fillet" && fields.has("vertical")) feature.vertical=true;
    if(!remove && pair && feature.sketch===feature.second) return setError("Chọn hai Sketch khác nhau.");
    if(!remove && signed && !feature.value) return setError("Giá trị phải khác 0.");
    const features=newPart ? [] : [...list];
    if(remove) features.splice(index,1);
    else if(old) features[index]=feature;
    else features.push(feature);
    const result=partSchema.safeParse({
      ...(newPart?{id:crypto.randomUUID(),shape:null,xyz:[0,0,0],yaw:0}:selected),
      name:fields.get("name"),color:fields.get("color"),folder:fields.get("folder"),features,
    });
    if(!result.success) return setError("Kiểm tra tên và thông số. Giới hạn 32 lệnh mỗi chi tiết.");
    const controller=new AbortController();
    job.current=controller; setBusy(true); setError("");
    try {
      const {solid,repair}=await buildWithRepair(result.data,controller.signal,doc);
      if(!controller.signal.aborted){save(result.data,solid,repair);close();}
    } catch(err) {
      if(!controller.signal.aborted) setError(err instanceof Error?err.message:"Không dựng được chi tiết.");
    } finally {job.current=null;setBusy(false);}
  }
  const sketchId=old?.sketch??preferred??sketches[0]?.id;
  return <DialogSurface className={styles.dialog} ref={dialog} aria-label="Dựng hình 3D" onCancel={close}>
    <form onSubmit={submit}>
      <h2>Dựng hình 3D</h2>
      <fieldset disabled={busy}>
        <label>Thao tác<Dropdown value={mode} onChange={e=>{
          const next=e.target.value;
          setMode(next);setError("");
          setSupport(list[Number(next)]?.support??"fixed");
          setOp(list[Number(next)]?.kind??(next==="new"?"extrude":sketches.length?"cut":"fillet"));
        }}>
          {!full && <option value="new">Tạo chi tiết mới</option>}
          {selected && <option value="append">Thêm lệnh · {selected.name}</option>}
          {list.map((f,i)=><option key={i} value={i}>Sửa {i+1} · {names[f.kind]}</option>)}
        </Dropdown></label>
        <label>Lệnh<Dropdown value={op} onChange={e=>{setOp(e.target.value as Op);setSupport("fixed");setError("");}}>
          {(first?starts:modifies).map(k=><option key={k} value={k}>{names[k]}</option>)}
        </Dropdown></label>
        <section key={mode+op}>
          {profile && <label>Tiết diện<Dropdown name="sketch" required defaultValue={sketchId}>
            {sketches.map(s=><option key={s.id} value={s.id}>{s.name} · {s.plane.label}</option>)}
          </Dropdown></label>}
          {pair && <label>{op==="loft"?"Tiết diện 2":"Đường dẫn"}<Dropdown name="second" required defaultValue={old?.second??sketches.find(s=>s.id!==sketchId)?.id}>
            {sketches.map(s=><option key={s.id} value={s.id}>{s.name} · {s.plane.label}</option>)}
          </Dropdown></label>}
          {showAxis && <label>{mirrored?"Mặt phẳng":"Trục"}<Dropdown name="axis" defaultValue={old?.axis??(op==="shell"?2:0)}>
            {axisNames.map((n,i)=><option key={n} value={i}>{n}</option>)}
          </Dropdown></label>}
          {linked && <label>Liên kết<Dropdown value={support} onChange={e=>setSupport(e.target.value as typeof support)}>
            <option value="fixed">Mặt phẳng Sketch cố định</option>
            <option value="end">Bám mặt cuối Extrude001</option>
            {op==="cut" && <option value="through">Cắt xuyên chiều đùn Extrude001</option>}
          </Dropdown></label>}
          {curved && <label>X Y Z R<Textarea name="points" required rows={5} maxLength={2048}
            defaultValue={old?.points?.map(p=>p.join(" ")).join("\n")}/></label>}
          {!through && !curved && !pair && !mirrored && <label>{valueLabel}<Input name="value" type="number" step="any" required min={degrees?-360:signed?-1e6:0.001}
            max={degrees?360:1e6} defaultValue={old?.kind===op?old.value:defaults(op)}/>{degrees?"°":"mm"}</label>}
          {(op==="pattern" || op==="ring") && <label>Số lượng<Input type="number" name="count" required min={2} max={64} defaultValue={old?.count??3}/></label>}
          {(op==="fillet" || op==="chamfer") && <>
            <p>Chọn một mặt biên hoặc hai mặt giao nhau. Để trống để chọn tất cả cạnh.</p>
            {(["xmin","xmax","ymin","ymax","zmin","zmax","joint"] as const).map(edge=>
              <label key={edge}><Input type="checkbox" name="edges" value={edge} defaultChecked={old?.edges?.includes(edge)}/>{edge==="joint"?"chỗ giao":edge}</label>)}
            <label>Nhóm cạnh<Input name="groups" placeholder="xmin+ymax|xmax+ymax" maxLength={179}
              defaultValue={old?.edges?.[0] && old.edges[0].length>4 && old.edges[0]!=="joint"?old.edges[0]:""}/></label>
            <p>Dùng + để chọn giao hai mặt và | để tách các nhóm. Bỏ chọn các ô mặt khi nhập nhóm.</p>
          </>}
          {op==="fillet" && <label><Input type="checkbox" name="vertical" defaultChecked={old?.vertical}/>Chỉ bo cạnh đứng song song Z</label>}
          <p>{through?"Chiều sâu tự cập nhật theo khối đùn gốc.":op==="fillet"?"Không kết hợp cạnh đứng với mặt biên.":hints[op]} {linked && support!=="fixed" && "Sketch phải song song với mặt đùn. Liên kết chỉ áp dụng cho lệnh này."} {profile && "Mỗi tiết diện dùng một biên kín. Nét phụ được bỏ qua."}</p>
        </section>
        <section key={String(newPart)}>
          <label>Tên<Input name="name" required maxLength={80} defaultValue={newPart?"Khối mới":selected?.name}/></label>
          <label>Thư mục<Input name="folder" maxLength={80} defaultValue={newPart?"":selected?.folder}/></label>
          <label>Màu<Input name="color" type="color" defaultValue={newPart?"#6591c4":selected?.color}/></label>
        </section>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer>
        {old && !first && <Button variant="plain" type="submit" value="remove" formNoValidate disabled={busy}>Gỡ lệnh</Button>}
        <Button type="button" onClick={()=>{job.current?.abort();close();}}>Hủy</Button>
        <Button type="submit" disabled={busy || (profile&&!sketches.length)}>{busy?"Đang dựng…":"Áp dụng"}</Button>
      </footer>
    </form>
  </DialogSurface>;
}
