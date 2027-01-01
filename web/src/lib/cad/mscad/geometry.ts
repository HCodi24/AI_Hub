import { z } from "zod";
import { vector, stroke, type Part, type Sketch } from "./schema.ts";

export type Solid = { step: ArrayBuffer; packet: ArrayBuffer; volume?:number; bounds?:number[] };
export type BuiltItem = { part: Part; solid: Solid; treePath?: string[] };
export const failureReasons = {
  PROFILE_MISMATCH: "Hình chiếu không khớp đường bao ảnh gốc.",
  INVALID_PLANE: "Kiểm tra gốc mặt phẳng và vectơ pháp tuyến đơn vị của Sketch.",
  INVALID_SKETCH: "Sketch phải có từ 1 đến 1.000 nét dựng sau khi nhân bản.",
  INVALID_STROKE: "Thông số nét vẽ không hợp lệ.",
  INVALID_CONSTRAINTS: "Sketch chưa thỏa mãn các ràng buộc.",
  INVALID_OPERATION: "Kiểm tra loại và thứ tự thao tác dựng hình.",
  DISCONNECTED_ROD: "Sau khi ghép thanh cong vẫn còn nhiều khối. Kiểm tra vị trí và bán kính tại chỗ nối với thân.",
  INVALID_VALUE: "Thông số dựng hình nằm ngoài phạm vi cho phép.",
  INVALID_RADIUS: "Kích thước bo hoặc vát phải từ 0,001 đến 1.000.000 mm.",
  INVALID_EDGE_SELECTION: "Tổ hợp mặt chọn cạnh bo hoặc vát không hợp lệ.",
  NO_MATCHING_EDGE: "Không tìm thấy cạnh phù hợp để bo hoặc vát.",
  FILLET_FAILED: "Không bo được cạnh đã chọn. Kiểm tra bán kính và vùng lân cận.",
  CHAMFER_FAILED: "Không vát được cạnh đã chọn. Kiểm tra kích thước vát.",
  ZERO_LENGTH: "Biên dạng có cạnh dài bằng 0 hoặc quá ngắn để dựng.",
  DUPLICATE_EDGE: "Nét vẽ trùng với một cạnh đã có.",
  SELF_INTERSECTION: "Đường biên tự cắt.",
  INVALID_SUPPORT: "Mất liên kết mặt cuối. Chọn Sketch song song với mặt đùn hoặc chuyển về mặt phẳng cố định.",
  MISSING_SKETCH: "Thiếu Sketch tham chiếu.",
  DISCONNECTED_STROKE: "Nét vẽ không nối với đường biên đang dựng.",
  OPEN_PROFILE: "Đường biên chưa khép kín.",
  CONTOURS_TOUCH: "Các đường biên chạm hoặc cắt nhau.",
  INVALID_FACE: "Không tạo được mặt hợp lệ từ đường biên.",
  INVALID_HOLES: "Mặt có lỗ không hợp lệ.",
  EXTRUDE_FAILED: "Không đùn được biên dạng. Chưa xác định được nguyên nhân cụ thể.",
  CUT_NO_EFFECT: "Có vùng cắt không loại bỏ vật liệu. Kiểm tra vị trí và hướng cắt.",
  INVALID_SOLID: "Kết quả không tạo thành khối đặc hợp lệ.",
  STEP_EXPORT_FAILED: "Không ghi được dữ liệu STEP.",
  MESH_FAILED: "Không chia lưới được khối.",
  UNKNOWN: "Chưa xác định được nguyên nhân.",
};
export const locationIndex=z.number().int().min(0).max(1000).default(0);
export const nativeFailure=z.object({
  testedSizeMm:z.number().positive().optional(),
  partialPositions:z.array(z.object({id:z.string(),bounds:z.array(z.number()).length(6),overlaps:z.array(z.string())})).optional(),
  source:z.enum(["validation","native"]).default("native"),
  code:z.string(), step:locationIndex, sketch:z.number().int().min(0).max(2).default(0),
  stroke:locationIndex, contour:locationIndex, other:locationIndex, errorMm:z.number().nonnegative().optional(),
  nearest:z.object({material:vector,cutter:vector,delta:vector}).optional(),
  stockAlongNormalMm:z.tuple([z.number(),z.number()]).optional(),
  repair:z.object({
    strokes:z.array(stroke).min(3).max(1000),removed:locationIndex,joined:locationIndex,
    maxShiftMm:z.number().min(0).max(1e-6),
  }).optional().catch(undefined),
});

export function geometryError(part:Part, sketches:Sketch[], step:number, code:keyof typeof failureReasons,
  source:"reference"|"native"|"validation", location?:Partial<z.infer<typeof nativeFailure>> & {
    profileError?:string; profileLock?:NonNullable<Part["profileLocks"]>[number]; bounds?:number[];
  }, detail=failureReasons[code]) {
  const feature=part.features?.[step-1];
  const sketchId=location?.sketch===2?feature?.second:feature?.sketch;
  const sketch=sketches.find(s=>s.id===sketchId);
  // The kernel skips construction strokes and expands grids in row-major order.
  let stroke, instance;
  let index=location?.stroke??0;
  if(source==="validation" && index)stroke=index;
  else if(sketch && index) {
    for(const [i,s] of sketch.strokes.entries()) {
      if(s.construction)continue;
      const count=s.grid?s.grid[0]*s.grid[1]:1;
      if(index<=count){stroke=i+1;instance=s.grid?index:undefined;break;}
      index-=count;
    }
  }
  const contours=location?.contour?[location.contour,...(location.other?[location.other]:[])]:undefined;
  const diagnostic={code,source,partId:part.id,part:part.name,step:step||undefined,
    ...(code==="NO_MATCHING_EDGE" && location?.other?{missingEdgeGroup:location.other}:{}),
    ...(feature?.edges?{edges:feature.edges}:{}),
    ...(location?.testedSizeMm?{testedSizeMm:location.testedSizeMm}:{}),
    ...(location?.partialPositions?{partialPositions:location.partialPositions}:{}),
    ...(location?.nearest?{nearest:location.nearest}:{}),
    ...(location?.stockAlongNormalMm?{stockAlongNormalMm:location.stockAlongNormalMm}:{}),
    ...(location?.profileError?{profileError:location.profileError}:{}),
    ...(location?.profileLock?{profileLock:location.profileLock}:{}),
    ...(location?.bounds?{bounds:location.bounds}:{}),
    operation:feature?.kind,sketchId,sketch:sketch?.name,stroke,instance,contours,
    ...(location?.errorMm===undefined?{}:{errorMm:location.errorMm})};
  const where=[part.name,step && "bước "+step+(feature?" ("+feature.kind+")":""),
    sketch?.name,stroke && "nét "+stroke,instance && "bản sao "+instance,
    contours && "biên "+contours.join(" và ")].filter(Boolean).join(" · ");
  const service=code==="STEP_EXPORT_FAILED" || code==="MESH_FAILED";
  const gap=code==="CUT_NO_EFFECT" && location?.errorMm ? " Cách vật liệu "+location.errorMm.toFixed(3)+" mm."+
    (location.nearest?" ΔXYZ đến vật liệu ["+location.nearest.delta.map(v=>v.toFixed(3)).join(", ")+"] mm.":"") : "";
  const finish=feature && ["fillet","chamfer"].includes(feature.kind)?
    " Cạnh "+(feature.edges?.join("+")??(feature.vertical?"song song Z":"tất cả"))+" · "+feature.value+" mm."+
    (code==="NO_MATCHING_EDGE" && location?.other?" Không tìm thấy nhóm "+location.other+". Kiểm tra mặt biên sau các bước cắt.":
      location?.testedSizeMm?" OCCT đã thử thành công "+location.testedSizeMm+" mm ở bước này.":
      " Kiểm tra từng nhóm mặt biên trước khi lắp ráp."):"";
  return Object.assign(Error("Không dựng được "+where+". "+detail+gap+finish+" ["+code+"]",
    service?{cause:"service"}:undefined),{diagnostic,repair:location?.repair});
}

export function solidRequest(part: Part, sketches: Sketch[]=[]) {
  const resolve=(id:string|undefined,step:number,second=false)=>{
    if(!id) return undefined;
    const sketch=sketches.find(s=>s.id===id);
    if(!sketch) throw geometryError(part,sketches,step,"MISSING_SKETCH","reference",{sketch:second?2:1});
    return {plane:sketch.plane,strokes:sketch.strokes,constraints:sketch.constraints};
  };
  return JSON.stringify({shape:part.shape,placement:{xyz:part.xyz,yaw:part.yaw},
    features:part.features?.map((f,i)=>
      ({...f,sketch:resolve(f.sketch,i+1),second:resolve(f.second,i+1,true)}))});
}
export type SketchRepair = {before:Sketch; after:Sketch; summary:string;
  failure:{partId:string;code:string;step:number}};
