const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../src/components/features/preview/preview-file-store.ts"), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const saved = new Map();
global.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
let storage;
global.window = { location: { origin: "http://127.0.0.1:7878" }, addEventListener: (name, fn) => { if (name === "storage") storage = fn; } };
const lib = {};
new Function("exports", "require", outputText)(lib, require);

test("a reply opens the preview the first time only; after the user closes it, only the address follows", () => {
  const view = () => lib.previewStoreFor("chat-1").getState();
  lib.openReplyPreview("chat-1", "xong\npreview: localhost:3000/a");
  assert.equal(view().open, true);
  view().setOpen(false);
  lib.openReplyPreview("chat-1", "xong\npreview: localhost:3000/b");
  assert.equal(view().open, false);
  assert.equal(view().url, "localhost:3000/b");
});

test("reopening an incomplete CAD proposal restores the draft without scheduling an AI replay", async t => {
  const session = {};
  const code = fs.readFileSync(path.join(__dirname, "../src/components/features/preview/cad-session.ts"), "utf8");
  const js = ts.transpileModule(code, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const cad = require("../src/lib/cad/mscad.ts");
  new Function("exports","require",js.outputText)(session, name=>name==="./preview-file-store"?lib:cad);
  const chat=crypto.randomUUID(), token=crypto.randomUUID(), focus=crypto.randomUUID();
  const original=cad.start({name:"Complete",parts:[]});
  const doc={name:"Draft",parts:[{id:focus,name:"Rim",xyz:[0,0,0],color:"#ffffff",folder:"",yaw:0,
    shape:{kind:"box",length:20,width:10,height:5}}]};
  lib.openCadDraft(chat,token,{request:"build",command:{op:"program"}},original);
  const key=lib.cadDraftPath(chat,token);
  const calls=[];
  t.mock.method(global,"fetch",async(_,init)=>{
    const {op}=JSON.parse(init.body);
    calls.push(op);
    return Response.json({revision:crypto.randomUUID(),history:original,
      pending:op==="cancel"?null:{token,focus,doc,request:"build",incomplete:true}});
  });
  await session.cadAction(chat,key,{op:"open"});
  assert.equal(lib.activeCad(chat).cadDraft,undefined);
  assert.deepEqual(lib.activeCad(chat).review.doc,doc);
  assert.deepEqual(lib.activeCad(chat).project,original);
  await session.cadAction(chat,key,{op:"cancel"});
  assert.equal(lib.activeCad(chat).review,undefined);
  assert.deepEqual(lib.activeCad(chat).project,original);
  assert.deepEqual(calls,["open","cancel"]);
});

function load(file,imports){
  const source=fs.readFileSync(path.join(__dirname,"../src/components/features",file),"utf8");
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  const exports={};
  new Function("exports","require",js.outputText)(exports,name=>imports[name]??{});
  return exports;
}

function paneHooks(){
  const effects=[],states=[];
  let index=0;
  return {effects,states,reset(){index=effects.length=0;},react:{
    useRef:current=>({current}),useEffect:fn=>effects.push(fn),
    useState(init){
      const i=index++;
      if(!(i in states))states[i]=typeof init==="function"?init():init;
      return [states[i],next=>{states[i]=typeof next==="function"?next(states[i]):next;}];
    }
  }};
}

test("live build remembers the toggle and appends only new geometry to one viewer",async()=>{
  const hooks=paneHooks(),appended=[];
  const target={dataset:{},querySelector:()=>null};
  const refs=[{current:target},{current:undefined}];
  let ref=0,created=0,released=0;
  const imports={
    react:{...hooks.react,useRef:()=>refs[ref++]},
    "react/jsx-runtime":require("react/jsx-runtime"),"./project-pane.module.css":{default:{}},
    zustand:{create:init=>{let value=init();return Object.assign(()=>value,{setState:v=>{value=v;}});}},
    "@/lib/cad/geometry-cache":{GeometryCache:class {}},
    "@/lib/cad/load-model":{ModelReader:class {dispose(){released++;}}},
    "@/lib/cad/model-viewer":{ModelViewer:class {
      constructor(){created++;}
      setZUp(){} setDisplayMode(){} dispose(){released++;}
    }},
    "./drawing-thumbnail":{appendPreview:async(viewer,reader,cache,parts)=>appended.push(...parts)}
  };
  const live=load("cad-editor/live-build.tsx",imports);
  const input=()=>live.LiveBuildToggle().props.children[0].props;
  assert.equal(input().checked,false);
  input().onChange({target:{checked:true}});
  assert.equal(load("cad-editor/live-build.tsx",imports).useLiveBuild(),true);
  function render(items){
    hooks.reset();ref=0;
    live.LiveBuildPreview({items});
    const cleanup=created?undefined:hooks.effects[0]();
    hooks.effects[1]();
    return cleanup;
  }
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const cleanup=render([{part:"đèn"}]);
  await tick();
  assert.deepEqual(appended,["đèn"]);
  assert.equal(target.dataset.ready,"true");
  render([{part:"đèn"},{part:"hộp"}]);
  await tick();
  assert.deepEqual(appended,["đèn","hộp"]);
  assert.equal(created,1);
  render([{part:"đèn"},{part:"hộp"},{part:"dây"}]);
  input().onChange({target:{checked:false}});
  cleanup();
  await tick();
  assert.deepEqual(appended,["đèn","hộp"]);
  assert.equal(released,2);
  assert.equal(load("cad-editor/live-build.tsx",imports).useLiveBuild(),false);
});

test("editing keeps the same 3D model through chat, build and stop until a new version is applied",async()=>{
  const react=require("react"),{renderToStaticMarkup}=require("react-dom/server");
  const storeId=crypto.randomUUID(),path=lib.cadDraftPath(storeId,crypto.randomUUID());
  const history={past:[],future:[],current:{name:"Đèn",parts:[{id:crypto.randomUUID(),name:"Thân đèn",xyz:[0,0,0]}]}};
  lib.openCadFile(storeId,{path,name:"Đèn.mscad",project:history,sessionRevision:crypto.randomUUID()});
  const views=[],hooks=paneHooks();
  const imports={react,"react/jsx-runtime":require("react/jsx-runtime"),
    "../preview/preview-file-store":lib,"./project-pane.module.css":{default:{editStatus:"editStatus"}},
    "@/lib/cad/sketch":{planes:[]},
    "@/lib/cad/mscad":{serialize:()=>"{}",buildProject:async doc=>({
      items:doc.parts.map(part=>({part})),issues:[],cache:new Map()
    })},
    "@/lib/cad/geometry-cache":{GeometryCache:class {}},
    "@/components/button/button":{Button:"button"},"@/components/spinner/spinner":{Spinner:() => null},
    "../chat/use-chat":{useChat:()=>({})},"../preview/model-pane":{ModelPane:({project})=>{
      views.push(project);
      return react.createElement("canvas",{"aria-label":project[0].part.name});
    }}};
  imports["./live-build"]=load("cad-editor/live-build.tsx",{...imports,zustand:require("zustand")});
  imports["./ai-cad-pane"]=load("cad-editor/ai-cad-pane.tsx",imports);
  // Run the project build effect before rendering the viewer and the real AI pane.
  const {ProjectPane}=load("cad-editor/project-pane.tsx",{...imports,react:hooks.react});
  const pane=props=>{
    hooks.reset();
    return ProjectPane({path,history,storeId,hidden:false,...props});
  };
  async function build(next){
    pane({history:next});
    for(const effect of hooks.effects)effect();
    await new Promise(resolve=>setImmediate(resolve));
  }
  await build(history);
  const render=props=>renderToStaticMarkup(pane(props));
  const initial=render({});
  assert.match(initial,/<canvas aria-label="Thân đèn"/);
  const waiting=render({waitingForEdit:true});
  assert.match(waiting,/role="status">AI đang chỉnh sửa bản vẽ/);
  assert.match(waiting,/Dừng sửa/);
  const draft={token:crypto.randomUUID(),request:"Thêm hộp",command:{op:"program"}};
  const building=render({draft});
  for(const html of [waiting,building]){
    assert.match(html,/<canvas aria-label="Thân đèn"/);
    assert.match(html,/class="editStatus"/);
    assert.match(html,/Xem từng chi tiết/);
    assert.doesNotMatch(html,/AI CAD|textarea|Gửi AI và vẽ/);
  }
  assert.equal(render({}),initial);
  assert.equal(views.length,4);
  assert.ok(views.every(items=>items===views[0]));
  const next={...history,current:{name:"Hộp",parts:[{...history.current.parts[0],name:"Hộp đèn"}]}};
  await build(next);
  const updated=render({history:next});
  assert.match(updated,/<canvas aria-label="Hộp đèn"/);
  assert.doesNotMatch(updated,/editStatus/);
  const empty=render({history:{...history,current:{name:"Mới",parts:[]}},draft});
  assert.match(empty,/AI CAD · Chi tiết mới/);
  assert.doesNotMatch(empty,/canvas|editStatus/);
  lib.clearChatPreview(storeId);
});

test("AI CAD reserves each repair before sending, rejects late answers and never retries on reopen",async t=>{
  // Run the pane's draft callback with real project validation, build loop and session client.
  const cad=require("../src/lib/cad/mscad.ts"), ai=require("../src/lib/cad/ai-cad.ts");
  const session=load("preview/cad-session.ts",{"./preview-file-store":lib,"@/lib/cad/mscad":cad});
  for(const scenario of ["third","log-failure","switch","cancel","revision","offline","conflict","wrong-token","foreign","reopen",
    "photo-ok","photo-switch","photo-cancel","photo-correct","photo-fail","photo-revision","photo-chat","photo-close"]){
    const photo=scenario.startsWith("photo-");
    const id=crypto.randomUUID(),token=crypto.randomUUID(),key=lib.cadDraftPath(id,token);
    const history=cad.start({name:"QA",parts:[]}),view=lib.previewStoreFor(id);
    const part={id:crypto.randomUUID(),name:"Rim",folder:"",xyz:[0,0,0],yaw:0,color:"#224466",
      shape:{kind:"box",length:20,width:20,height:10},features:[{kind:"fillet",axis:0,count:2,value:9}]};
    const doc={name:"QA",parts:[part]};
    lib.openCadDraft(id,token,{command:{op:"program"},request:"Rim"},history);
    lib.updateCadFile(id,key,{sessionRevision:crypto.randomUUID()});
    if(scenario==="reopen")lib.recordCadTurn(id,token,{path:key,repairAttempts:1});
    let sends=0,stops=0,applied=0,proposal;
    const state={id,messages:[]},reserved=[],writes=[],traces=[];
    const fetch=t.mock.method(global,"fetch",async (url,init)=>{
      const body=JSON.parse(init.body);
      if(url==="/api/cad/primitive"){
        const code=!photo && ["INVALID_RADIUS","NO_MATCHING_EDGE","FILLET_FAILED"][sends];
        return code?Response.json({code,step:1},{status:422}):new Response(new Uint8Array([1,2]),{headers:{"x-step-size":"1"}});
      }
      const {op,revision}=body;
      if(op==="compile"){
        if(photo && sends){
          assert.equal(revision,view.getState().files[0].sessionRevision);
          assert.equal(body.command.parts[0].id,part.id);
          return Response.json({doc:{...doc,parts:[{...part,color:"#112233"}]},focus:part.id,changed:1});
        }
        return Response.json({doc,focus:part.id,changed:1});
      }
      if(op==="trace"){
        traces.push(body);
        if(scenario==="log-failure")return new Response(null,{status:500});
        return Response.json({recorded:body.attempt});
      }
      if(op==="repair"){
        if(scenario==="conflict")return new Response(null,{status:409});
        reserved.push(body);
        return Response.json({revision,repairs:{[token]:body.attempt}});
      }
      writes.push(op);
      if(op==="stage")proposal=body.proposal;
      return Response.json({revision:crypto.randomUUID(),pending:op==="stage"?proposal:null,history});
    });
    const send=async prompt=>{
      sends++;
      if(photo){
        assert.equal(writes.at(-1),"stage");
        assert.equal(proposal.token,token);
        assert.ok(prompt.includes(part.id));
        if(sends===2)assert.ok(prompt.includes("#112233"));
        if(scenario==="photo-correct"){
          const [preview]=renderPane().props.children;
          assert.equal(preview.key,String(sends));
          assert.deepEqual(preview.props.items.map(item=>item.part.color),[sends===1?part.color:"#112233"]);
        }
        if(scenario==="photo-switch"){view.getState().setActive("other");view.getState().setActive(key);}
        if(scenario==="photo-cancel")clickStop("AI đang xem ảnh bản vẽ…");
        if(scenario==="photo-chat")state.id=crypto.randomUUID();
        if(scenario==="photo-close")view.getState().closeFile(key);
        if(scenario==="photo-revision")lib.updateCadFile(id,key,{sessionRevision:crypto.randomUUID()});
        if(scenario==="photo-fail")throw new TypeError("offline");
        const marker=/CAD_[a-f0-9-]{36}/.exec(prompt)[0];
        const correction={op:"program",parts:[{id:part.id,color:"#112233"}]};
        state.messages.push({role:"assistant",content:scenario==="photo-correct" && sends===1?marker+"\n"+JSON.stringify(correction):"OK"});
        return true;
      }
      if(scenario==="cancel"){
        state.streaming=true;
        state.messages.push({role:"user",content:prompt},{role:"assistant",content:""});
        clickStop("Đang tự sửa bản vẽ lần 1/3…");
      }
      if(scenario==="switch"){view.getState().setActive("other");view.getState().setActive(key);}
      if(scenario==="revision")lib.updateCadFile(id,key,{sessionRevision:crypto.randomUUID()});
      if(scenario==="offline")throw new TypeError("offline");
      const marker=scenario==="wrong-token"?crypto.randomUUID():/CAD_([a-f0-9-]{36})/.exec(prompt)[1];
      const patch={op:"repair",partId:scenario==="foreign"?crypto.randomUUID():part.id,step:1,feature:{value:9-sends}};
      state.messages.push({role:"assistant",content:"CAD_"+marker+"\n"+JSON.stringify(patch)});
      return true;
    };
    const hooks=paneHooks();
    let live=scenario==="photo-correct";
    const pane=load("cad-editor/ai-cad-pane.tsx",{
      "./live-build":{useLiveBuild:()=>live,LiveBuildToggle:"label",LiveBuildPreview:"canvas"},
      react:hooks.react,"react/jsx-runtime":require("react/jsx-runtime"),"./project-pane.module.css":{default:{editStatus:"editStatus"}},
      "@/components/button/button":{Button:"button"},"@/components/spinner/spinner":{Spinner:()=>null},
      zod:require("zod"),"@/lib/cad/mscad":cad,"@/lib/cad/ai-cad":ai,
      "@/lib/cad/cad-program":require("../src/lib/cad/cad-program.ts"),
      "@/lib/cad/technical":{projections:()=>({min:[0,0,0],max:[20,20,10]})},
      "./drawing-thumbnail":{reviewShot:async()=>"image"},
      "@/lib/http":{http:{request:async()=>Response.json({id:"image",mime:"image/webp"})}},
      "@/lib/cad/spacesift":{spaceMode:()=>"off"},"../preview/cad-session":session,
      "../preview/preview-file-store":lib,"../chat/use-chat":{useChat:()=>({send,stop(){stops++;}})},
      "../chat/chat-store":{useChatStore:{getState:()=>state}}
    });
    function renderPane(){
      hooks.reset();
      return pane.AiCadPane({path:key,storeId:id,history,compact:true,draft:lib.activeCad(id).cadDraft,cache:{current:new Map()},applied(){applied++;}});
    }
    function clickStop(label){
      if(scenario==="photo-cancel"){
        live=true;
        const [preview,status]=renderPane().props.children;
        assert.equal(preview.props.items[0].part.id,part.id);
        assert.equal(status.props.className,"editStatus");
        live=false;
      }
      const status=renderPane();
      assert.equal(status.props.className,"editStatus");
      const [,message,button]=status.props.children;
      assert.equal(message.props.children[0],label);
      assert.equal(button.props.children,"Dừng dựng");
      button.props.onClick();
    }
    async function start(){
      hooks.states.length=0;
      renderPane();
      await hooks.states.find(value=>typeof value==="function")();
    }
    await start();
    if(photo){
      const stopped={"photo-switch":"switch","photo-cancel":"cancel","photo-revision":"changed","photo-chat":"chat","photo-close":"closed"}[scenario];
      const interrupted=!!stopped;
      const turn=view.getState().turns[token];
      assert.equal(turn.stopped,stopped,scenario);
      if(interrupted)assert.ok(turn.text.includes("dừng"));
      else assert.equal(turn.saved,true);
      assert.equal(sends,scenario==="photo-correct"?2:1,scenario);
      assert.deepEqual(writes,interrupted?["stage"]:scenario==="photo-correct"?["stage","stage","apply"]:["stage","apply"],scenario);
      assert.equal(applied,interrupted?0:1);
      assert.equal(proposal.doc.parts[0].color,scenario==="photo-correct"?"#112233":part.color);
      if(scenario==="photo-switch"){
        await start();
        assert.deepEqual(writes,["stage","apply"]);
        assert.equal(view.getState().turns[token].stopped,undefined);
        assert.equal(sends,1);
        assert.equal(applied,1);
      }
      fetch.mock.restore();
      continue;
    }
    fetch.mock.restore();
    const success=["third","log-failure"].includes(scenario);
    assert.equal(sends,success?3:["reopen","conflict"].includes(scenario)?0:1,scenario);
    assert.equal(traces.length,scenario==="third"?4:scenario==="reopen"?0:1);
    assert.ok(traces.every((b,i)=>b.token===token && b.attempt===i && b.chat===id && b.project===token));
    if(scenario==="third"){
      assert.deepEqual(traces.map(b=>b.frame.result.issues[0]?.code),["INVALID_RADIUS","NO_MATCHING_EDGE","FILLET_FAILED",undefined]);
      assert.deepEqual(traces.map(b=>b.frame.changes),[[],[part.id],[part.id],[part.id]]);
      assert.deepEqual(traces[3].frame.result.size,[20,20,10]);
    }
    assert.equal(reserved.length,sends);
    assert.ok(reserved.every((b,i)=>b.token===token && b.attempt===i+1 && b.chat===id && b.project===token));
    assert.equal(stops,scenario==="cancel"?1:0);
    if(["revision","switch","cancel","conflict"].includes(scenario)){
      assert.deepEqual(writes,[],scenario);
      assert.equal(applied,0);
    }else if(success){
      assert.deepEqual(writes,["stage","apply"]);
      assert.equal(proposal.doc.parts[0].features[0].value,6);
      assert.equal(view.getState().turns[token].repairAttempts,3);
    }else{
      assert.deepEqual(writes,["stage"],scenario);
      assert.equal(proposal.incomplete,true);
      assert.deepEqual(proposal.doc,doc);
    }
  }
});

test("CAD deletion waits for confirmation, closes all copies and blocks old chat replies", async t => {
  const session = {};
  const code = fs.readFileSync(path.join(__dirname, "../src/components/features/preview/cad-session.ts"), "utf8");
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  new Function("exports", "require", js.outputText)(session, name => name === "./preview-file-store" ? lib : {});
  const chat = crypto.randomUUID(), token = crypto.randomUUID(), edit = crypto.randomUUID();
  const key = lib.cadDraftPath(chat, token), other = "mscad:v1:" + crypto.randomUUID();
  const project = {current:{name:"QA", parts:[]}, past:[], future:[]};
  const ids = [chat, crypto.randomUUID(), null, ""];
  for (const id of ids) {
    for (const path of [other, key]) lib.openCadFile(id, {path, name:"QA", project});
  }
  lib.recordCadTurn(chat, edit, {path:key, saved:true, text:"QA"});
  const keys = [key, lib.thumbKey(key), "mscad-thumb:" + key];
  for (const k of [...keys, other]) saved.set(k, "QA");
  const seen = [];
  const unsubscribe = lib.onCadDeleted(path => seen.push(path));
  let response = new Response(null, {status:500});
  t.mock.method(global, "fetch", async (url, init) => {
    assert.equal(url,"/api/cad/session");
    assert.deepEqual(JSON.parse(init.body), {op:"delete", chat:null, project:token});
    return response;
  });
  await assert.rejects(session.deleteCadDrawing(key), /500/);
  response = Response.json({});
  await assert.rejects(session.deleteCadDrawing(key), /xác nhận/);
  assert.ok(keys.every(k => saved.has(k)));
  assert.equal(lib.activeCad(chat).path, key);
  assert.equal(lib.cadDeleted(key), false);
  response = Response.json({deleted:true});
  await session.deleteCadDrawing(key);
  unsubscribe();
  assert.deepEqual(seen,[key]);
  assert.ok(keys.every(k => !saved.has(k)));
  assert.equal(saved.get(other),"QA");
  for (const id of ids) assert.deepEqual(lib.previewStoreFor(id).getState().files.map(f=>f.path),[other]);
  lib.recordCadTurn(chat,edit,{path:key,text:"late save"});
  assert.deepEqual(lib.previewStoreFor(chat).getState().turns[edit],{path:key});
  const fresh = {};
  new Function("exports", "require", outputText)(fresh, require);
  assert.ok(fresh.cadDeleted(key));
  fresh.openCadDraft(chat, token, {request:"QA",command:{}}, project);
  fresh.openCadFile(chat, {path:key,name:"QA",project});
  assert.equal(fresh.activeCad(chat), undefined);
  fresh.openCadFile(chat, {path:other,name:"QA",project});
  storage({key:"mscad-deleted:"+other,newValue:"1"});
  assert.equal(fresh.activeCad(chat), undefined);
});
