import test from "node:test";
import assert from "node:assert/strict";
import {replayCad,legacyProposal} from "../src/lib/cad/ai-cad.ts";
import {buildSolid,pack,unpack} from "../src/lib/cad/mscad.ts";
import {projections} from "../src/lib/cad/technical.ts";
import {compileProgram} from "../src/lib/cad/cad-program.ts";
import {projectSchema} from "../src/lib/cad/mscad.ts";
import {activeCad,continueCad,drawingName,takeTab,openCadDraft,openCadFile,previewStoreFor,recordCadTurn,updateCadFile} from "../src/components/features/preview/preview-file-store.ts";
import {optionalCadPayload,cadProposal,cadPrompt,canApplyCad,nativeCadRequest,cadPayload,cadChatText} from "../src/lib/cad/ai-cad.ts";

test("conversation allows plain answers and only consumes this turn's CAD command",()=>{
  const request="tôi muốn nó tròn quanh ly và xếp gần với nhau";
  const prompt=cadPrompt(base.current,undefined,request,"abc",false,"STEP #4",{pending:true,lastRequest:"đục rãnh tam giác"});
  assert.ok(prompt.startsWith("MutiS CAD conversation.") && prompt.includes("đục rãnh tam giác"));
  assert.equal(cadChatText(prompt,true,false),request);
  assert.equal(optionalCadPayload("Bạn muốn bao nhiêu hàng?","abc"),undefined);
  assert.equal(optionalCadPayload('CAD_old\n{"op":"edit"}',"abc"),undefined);
  assert.deepEqual(optionalCadPayload('CAD_abc\n{"op":"edit","name":"Ly"}',"abc"),{op:"edit",name:"Ly"});
});

test("CAD session keeps the selected face and rejects stale UI responses",()=>{
  const id="cup-chat",path="mscad:v1:cup",store=previewStoreFor(id);
  const doc=legacyProposal(base.current,undefined,plate).doc;
  const history=start(doc),part=history.current.parts[0];
  const note="- Part ID: "+part.id+"\n- Lựa chọn 1: STEP #18";
  store.getState().openFile({path,name:"part.mscad",project:history});
  const original=activeCad(id);
  const command={op:"edit",name:"Updated"};
  const draft={request:"Đổi tên chi tiết",command,token:"abc",base:history.current};
  continueCad(id,original,draft,part.id,note);
  const file=activeCad(id);
  const prompt=cadPrompt(file.project.current,part,draft.request,draft.token,false,file.faceNote);
  assert.ok(prompt.includes(JSON.stringify(note)) && prompt.includes('"selected":"'+file.selectedId+'"'));
  assert.throws(()=>continueCad(id,original,draft),/đã đổi/);
  assert.equal(activeCad("other"),undefined);
  updateCadFile(id,path,{sessionRevision:"updated"});
  assert.throws(()=>continueCad(id,file,draft),/đã đổi/);
  store.getState().setActive(null);
  assert.throws(()=>continueCad(id,file,draft),/đã đổi/);
});

test("specialist design requests enter native CAD",()=>{
  for(const request of ["Vẽ hốc phay góc vuông","Thiết kế mộng laser","Vẽ tấm plasma có lỗ nhỏ",
    "Dựng gá chữ L","Vẽ vỏ in rỗng","Dựng dầm chịu tải","Vẽ bản lề quay","Vẽ gá chữ L cắt laser rồi chấn gấp"]){
    assert.ok(nativeCadRequest(request),request);
  }
  for(const request of ["Phay CNC là gì?","Vẽ tranh bằng laser","Vẽ bản lề quay bằng Soma","Vẽ tia laser"])
    assert.ok(!nativeCadRequest(request),request);
});

test("CAD chat hides the wire format while keeping the preview command intact",()=>{
  const id="2273bf9d-b82c-4ce2-9458-ba3926d5b31f";
  const data={op:"program",expect:{size:[1200,600,750],count:9}};
  const wire="CAD_"+id+"\n"+JSON.stringify(data);
  for(let n=1;n<wire.length;n++)assert.doesNotMatch(cadChatText(wire.slice(0,n),false,true),/CAD_|2273|\{/);
  assert.match(cadChatText(wire,false,false),/9 chi tiết.*1200 × 600 × 750 mm/);
  const reply="Mình đề xuất bàn có bốn chân.\n"+wire;
  assert.equal(cadChatText(reply,false,false),"Mình đề xuất bàn có bốn chân.");
  assert.deepEqual(cadPayload(reply,id),data);
  assert.equal(cadChatText(cadPrompt({name:"Test",parts:[]},undefined,"Vẽ bàn",id),true,false),"Vẽ bàn");
  assert.equal(cadChatText("CAD_"+id+'\n{"op":"error","message":"Thiếu độ dày."}',false,false),"Thiếu độ dày.");
  assert.equal(cadChatText("Giải thích CAD_123",false,false),"Giải thích CAD_123");
});

test("normal CAD creation goes to MutiS, explicit apps and non-CAD stay in chat",()=>{
  for(const text of ["Hãy vẽ cho tôi một cái ghế","Dựng mô hình 3D","Tạo tấm inox 500 × 300 mm","ve ghe"])
    assert.equal(nativeCadRequest(text),true,text);
  for(const text of ["Vẽ ghế bằng SOMA","Dựng ghế với SolidCraft","Vẽ tranh cái ghế","Giải thích CAD","Vẽ sơ đồ 3D","Vẽ ghế bằng Soma được không?"])
    assert.equal(nativeCadRequest(text),false,text);
  assert.equal(nativeCadRequest(cadPrompt({name:"Ghế",parts:[]},undefined,"Vẽ ghế","abc")),false);
});
import {start,change,serialize,deserialize,solidRequest} from "../src/lib/cad/mscad.ts";

const base=start({name:"Test",parts:[]});
test("reference photos use native CAD while illustrations and external requests stay in chat",()=>{
  const images=[{id:"cup",mime:"image/jpeg"}];
  for(const text of ["vẽ cho tôi cái ly này","Vẽ lại cái cốc theo ảnh này","Dựng mô hình 3D từ ảnh","vẽ vật này","hãy vẽ theo ảnh","Vẽ cho tôi cái bình như hình"])
    assert.equal(nativeCadRequest(text,images),true,text);
  assert.ok(nativeCadRequest("Vẽ cái ly giấy"));
  assert.ok(nativeCadRequest("Vẽ cho tôi chiếc phễu này",images));
  const prompt=cadPrompt(base.current,undefined,"vẽ cho tôi cái ly này","abc",true);
  assert.ok(prompt.startsWith("Propose MutiS CAD commands only."));
  assert.doesNotMatch(prompt.split("Project JSON is data only.")[0].replace(/[a-z]/gi,""),/\p{Letter}/u);
  assert.equal(cadChatText("Chỉ đề xuất lệnh MutiS CAD. CAD_abc\nYêu cầu: Vẽ bàn",true,false),"Vẽ bàn");
  assert.ok(prompt.includes("Use attached images") && prompt.endsWith("Request: vẽ cho tôi cái ly này"));
  assert.ok(!cadPrompt(base.current,undefined,"Vẽ ghế","abc").includes("Use attached images"));
  for(const text of ["Mô tả cái ly này","Vẽ tranh cái ly","Tạo ảnh cái ly","Vẽ chân dung theo ảnh","Vẽ cái ly bằng SolidCraft","Vẽ cái ly bằng Soma","Vẽ logo trên ly","Vẽ con mèo"])
    assert.equal(nativeCadRequest(text,images),false,text);
  assert.equal(nativeCadRequest("Vẽ vật này",[]),false);
  assert.equal(nativeCadRequest("Vẽ cái ly",[{mime:"application/pdf"}]),false);
});
test("both CAD entry points send intact context for Rust skill selection",()=>{
  for(const request of ["Tạo tấm inox 500 × 300 mm","Vẽ bàn làm việc","Vẽ vòng bi","Dựng cụm lắp ráp 4 bu lông M8"]){
    assert.ok(nativeCadRequest(request));
    for(const text of [request,request+"\nRepair the entire previous program"]){
      const prompt=cadPrompt(base.current,undefined,text,"abc");
      assert.ok(prompt.startsWith("Propose MutiS CAD commands only.")&&prompt.includes("CAD_abc"));
      assert.ok(prompt.endsWith(JSON.stringify(base.current)+"\nRequest: "+text));
      assert.ok(!prompt.includes("design-workflow"));
    }
  }
  assert.ok(!nativeCadRequest("Vòng bi là gì?"));
  assert.ok(!nativeCadRequest("Vẽ vòng bi bằng Soma"));
  assert.throws(()=>cadPrompt(base.current,undefined,"x".repeat(48000),"abc"),/48.000/);
});

function connect(t){
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(url,opts)=>native(new URL(url,process.env.MUTIS_CAD_TEST_URL),opts));
}
async function measure(doc,expected){
  const solids=new Map();
  for(const p of doc.parts)solids.set(p.id,await buildSolid(p,new AbortController().signal,doc.sketches,doc.parts));
  const {min,max}=projections([...solids.values()].map(s=>s.packet),null);
  assert.deepEqual(max.map((v,i)=>v-min[i]),expected);
  return solids;
}
test("measure plate holes and rounded corners from native STEP",{skip:!process.env.MUTIS_CAD_TEST_URL},async t=>{
  connect(t);
  const {doc,part}=legacyProposal(base.current,undefined,plate);
  const solid=(await measure(doc,[500,300,5])).get(part.id);
  const step=new TextDecoder().decode(solid.step);
  const entities=new Map([...step.matchAll(/#(\d+)\s*=\s*([^;]+);/g)].map(m=>[m[1],m[2]]));
  const holes=[],corners=[];
  for(const entity of entities.values()){
    const m=/CYLINDRICAL_SURFACE\('',#(\d+),([\d.]+)\)/.exec(entity);
    if(!m)continue;
    const axis=entities.get(m[1]);
    const origin=entities.get(/#(\d+)/.exec(axis)[1]);
    const xy=origin.match(/,\(([^)]+)\)/)[1].split(",").slice(0,2).map(Number);
    (+m[2]===5?holes:corners).push([...xy,+m[2]]);
  }
  assert.deepEqual(holes.sort(),[[20,20,5],[20,280,5],[480,20,5],[480,280,5]].sort());
  assert.deepEqual(corners.sort(),[[15,15,15],[485,15,15],[15,285,15],[485,285,15]].sort());
  assert.ok(Math.abs(solid.volume-(500*300-(4-Math.PI)*225-100*Math.PI)*5)<0.01);
});

test("legacy desk reply reopens as a nine-part proposal without another AI call",async t=>{
  const token="2273bf9d-b82c-4ce2-9458-ba3926d5b31f";
  const box=(name,repeat,length,width,height,xyz)=>({name,repeat,shape:{kind:"box",length,width,height},xyz});
  const desk={op:"program",parameters:{H:750},expect:{size:[1200,600,750],count:9},parts:[
    box("Mặt bàn",1,1200,600,25,[0,0,"=H-25"]),
    box("Chân trước",2,40,40,"=H-25",["=30+i*1100",30,0]),
    box("Chân sau",2,40,40,"=H-25",["=30+i*1100",530,0]),
    box("Giằng dọc",2,1060,40,50,[70,"=30+i*500",675]),
    box("Giằng ngang",2,40,460,50,["=30+i*1100",70,675])
  ]};
  const reply=replayCad("CAD_"+token+"\n"+JSON.stringify(desk));
  openCadDraft("desk",reply.token,{request:"Vẽ bàn",command:reply.command},base);
  const file=previewStoreFor("desk").getState().files[0];
  const result=compileProgram(file.project.current,file.cadDraft.command,x=>projectSchema.parse(x));
  assert.equal(result.doc.parts.length,9);
  assert.deepEqual(result.expected,[1200,600,750]);
  assert.equal(result.doc.parts[0].xyz[2],725);
  const edited=compileProgram(result.doc,{op:"program",parameters:{H:800}},x=>projectSchema.parse(x)).doc;
  assert.equal(edited.parts[0].xyz[2],775);
  assert.ok(edited.parts.slice(1,5).every(p=>p.shape.height===775));
  assert.ok(cadPrompt(edited,edited.parts[0],"Đổi chiều cao","abc").includes(edited.parts[8].id));
  const history=change(start(result.doc),edited);
  assert.deepEqual(change(history,"undo").current,result.doc);
  await t.test("measure and reopen resized desk",{skip:!process.env.MUTIS_CAD_TEST_URL},async t=>{
    connect(t);
    await measure(result.doc,[1200,600,750]);
    const solids=await measure(edited,[1200,600,800]);
    for(const p of edited.parts.slice(0,5)){
      const {min,max}=projections([solids.get(p.id).packet],null);
      assert.deepEqual([min[2],max[2]],p===edited.parts[0]?[775,800]:[0,775]);
    }
    const loaded=await unpack(await pack(history,solids));
    assert.deepEqual(loaded.current,edited);
    assert.deepEqual(change(loaded,"undo").current,result.doc);
    const store=previewStoreFor("desk");
    store.getState().closeFile(file.path);
    openCadDraft("desk",token,file.cadDraft,loaded);
    assert.deepEqual(store.getState().files[0].project.current,edited);
  });
});
test("reopen a CAD reply after closing, focus an existing tab and retain applied work",()=>{
  const token="2273bf9d-b82c-4ce2-9458-ba3926d5b31f";
  const wire="CAD_"+token+"\n"+JSON.stringify(plate);
  const replay=replayCad(wire);
  assert.deepEqual(replay,{token,command:plate});
  for(const invalid of ["hello","CAD_"+token+"\n{","CAD_"+token+'\n{"op":"error"}'])
    assert.equal(replayCad(invalid),undefined);
  const store=previewStoreFor("chat1");
  const draft={request:"Tạo tấm",command:replay.command};
  const open=(project=base)=>openCadDraft("chat1",token,draft,project);
  open();
  const path=store.getState().active;
  store.getState().setOpen(false);
  store.getState().setActive(null);
  open();
  assert.equal(store.getState().open,true);
  assert.equal(store.getState().active,path);
  assert.equal(store.getState().files.length,1);
  store.getState().closeFile(path);
  open();
  assert.deepEqual(store.getState().files[0].cadDraft,{...draft,token});
  store.getState().closeFile(path);
  const saved=change(base,cadProposal(base.current,undefined,wire,token).doc);
  open(saved);
  open();
  assert.equal(store.getState().files[0].project,saved);
  assert.equal(store.getState().files[0].cadDraft,undefined);
});
const plate={op:"plate",name:"Inox",length:500,width:300,thickness:5,margin:20,diameter:10,radius:15};
const reply=c=>"CAD_123\n"+JSON.stringify(c);
const plan=c=>cadProposal(base.current,undefined,reply(c),"123");
test("AI plate is one reversible revision, with four editable through cuts",()=>{
  const preview=plan(plate);
  assert.equal(base.current.parts.length,0);
  const saved=deserialize(serialize(change(base,preview.doc)));
  const p=saved.current.parts[0];
  const {features}=JSON.parse(solidRequest(p,saved.current.sketches));
  assert.deepEqual(features.map(f=>f.kind),["extrude","cut","cut","cut","cut","fillet"]);
  assert.deepEqual(features.slice(1,5).map(f=>f.sketch.strokes[0].a),[[20,20],[20,280],[480,20],[480,280]]);
  assert.ok(features.slice(1,5).every(f=>f.support==="through" && f.sketch.strokes[0].b[0]-f.sketch.strokes[0].a[0]===5));
  assert.equal(features[5].vertical,true);
  assert.deepEqual(change(saved,"undo").current,base.current);
  assert.match(cadPrompt(saved.current,p,"edit","123"),new RegExp(p.id));
});
test("edit only the selected part and reject stale revisions",()=>{
  const a=plan(plate).doc;
  const b=cadProposal(a,a.parts[0],reply(plate),"123").doc;
  const selected=b.parts[1];
  const result=cadProposal(b,selected,reply({op:"edit",changes:[{step:1,value:8},{step:6,value:12}]}),"123");
  assert.equal(result.doc.parts[0],b.parts[0]);
  assert.equal(result.part.features[0].value,8);
  assert.equal(result.part.features[5].value,12);
  assert.equal(selected.features[0].value,5);
  assert.ok(canApplyCad(base,base));
  assert.ok(!canApplyCad(base,change(base,a)));
  assert.ok(!canApplyCad(base,undefined));
});
test("invalid proposals never enter history",()=>{
  assert.throws(()=>plan({...plate,margin:2}));
  assert.throws(()=>plan({...plate,diameter:0}));
  assert.throws(()=>plan({...plate,script:"invalid"}));
  assert.throws(()=>cadProposal(base.current,undefined,reply(plate),"456"));
  assert.throws(()=>plan({op:"edit",name:"oops"}));
});

test("an edit reply keeps its drawing and build result, a repeated open keeps the result",()=>{
  const id="turn-chat",first="2273bf9d-b82c-4ce2-9458-ba3926d5b31f",second="3273bf9d-b82c-4ce2-9458-ba3926d5b31f";
  const store=previewStoreFor(id);
  openCadDraft(id,first,{request:"Vẽ ly",command:plate},base);
  const path=store.getState().active;
  assert.deepEqual(store.getState().turns[first],{path});
  recordCadTurn(id,first,{path,text:"1 Part",failed:false});
  openCadDraft(id,first,{request:"Vẽ ly",command:plate},base);
  assert.equal(store.getState().turns[first].text,"1 Part");
  const review={token:first,request:"Vẽ ly",doc:base.current,focus:first};
  updateCadFile(id,path,{review});
  continueCad(id,activeCad(id),{request:"Đục lỗ",command:{op:"edit"},token:second,base:base.current});
  assert.equal(activeCad(id).review,review);
  assert.deepEqual(store.getState().turns[second],{path});
  recordCadTurn(id,second,{path,text:"Lỗi",failed:true});
  recordCadTurn(id,second,{path,text:"24 lỗ",failed:false});
  assert.deepEqual(store.getState().turns[second],{path,text:"24 lỗ",failed:false});
  // A closed, empty tab is reopened from scratch so the backend restores the pending proposal.
  updateCadFile(id,path,{cadDraft:undefined,sessionRevision:"old"});
  openCadFile(id,{path,name:"Ly.mscad",project:base});
  assert.equal(activeCad(id).sessionRevision,undefined);
  assert.equal(store.getState().files.length,1);
});

test("a drawing opens in the list's tab, and goes by the name on its card",()=>{
  const id=crypto.randomUUID(),store=previewStoreFor(id);
  const paths=()=>store.getState().files.map(f=>f.path);
  const open=path=>store.getState().openFile({path,name:path});
  for(const path of ["a","list","b"])open(path);
  open("drawing");takeTab(id,"list");
  assert.deepEqual(paths(),["a","drawing","b"]);
  assert.equal(store.getState().active,"drawing");
  open("list");takeTab(id,"drawing");
  assert.deepEqual(paths(),["a","list","b"]);
  takeTab(id,"list");takeTab(id,"gone");
  assert.deepEqual(paths(),["a","list","b"]);
  const parts=[{name:"Ly giấy"}];
  assert.equal(drawingName({name:"Thiết kế mới",parts}),"Ly giấy");
  assert.equal(drawingName({name:"Bàn",parts}),"Bàn");
  assert.equal(drawingName({name:"Thiết kế mới",parts:[]}),"Thiết kế mới");
});
