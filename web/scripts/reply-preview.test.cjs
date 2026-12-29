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

test("AI CAD reserves each repair before sending, rejects late answers and never retries on reopen",async t=>{
  // Run the pane's draft callback with real project validation, build loop and session client.
  const cad=require("../src/lib/cad/mscad.ts"), ai=require("../src/lib/cad/ai-cad.ts");
  function load(file,imports){
    const source=fs.readFileSync(path.join(__dirname,"../src/components/features",file),"utf8");
    const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
    const exports={};
    new Function("exports","require",js.outputText)(exports,name=>imports[name]??{});
    return exports;
  }
  const session=load("preview/cad-session.ts",{"./preview-file-store":lib,"@/lib/cad/mscad":cad});
  for(const scenario of ["third","log-failure","switch","cancel","revision","offline","conflict","wrong-token","foreign","reopen"]){
    const id=crypto.randomUUID(),token=crypto.randomUUID(),key=lib.cadDraftPath(id,token);
    const history=cad.start({name:"QA",parts:[]}),view=lib.previewStoreFor(id);
    const part={id:crypto.randomUUID(),name:"Rim",folder:"",xyz:[0,0,0],yaw:0,color:"#224466",
      shape:{kind:"box",length:20,width:20,height:10},features:[{kind:"fillet",axis:0,count:2,value:9}]};
    const doc={name:"QA",parts:[part]};
    lib.openCadDraft(id,token,{command:{op:"program"},request:"Rim"},history);
    lib.updateCadFile(id,key,{sessionRevision:crypto.randomUUID()});
    if(scenario==="reopen")lib.recordCadTurn(id,token,{path:key,repairAttempts:1});
    let start,job,sends=0,stops=0,applied=0,proposal;
    const state={id,messages:[]},reserved=[],writes=[],traces=[];
    const fetch=t.mock.method(global,"fetch",async (url,init)=>{
      const body=JSON.parse(init.body);
      if(url==="/api/cad/primitive"){
        const code=["INVALID_RADIUS","NO_MATCHING_EDGE","FILLET_FAILED"][sends];
        return code?Response.json({code,step:1},{status:422}):new Response(new Uint8Array([1,2]),{headers:{"x-step-size":"1"}});
      }
      const {op,revision}=body;
      if(op==="compile")return Response.json({doc,focus:part.id,changed:1});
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
      if(scenario==="cancel"){
        state.streaming=true;
        state.messages.push({role:"user",content:prompt},{role:"assistant",content:""});
        job.abort("cancel");
      }
      if(scenario==="switch"){view.getState().setActive("other");view.getState().setActive(key);}
      if(scenario==="revision")lib.updateCadFile(id,key,{sessionRevision:crypto.randomUUID()});
      if(scenario==="offline")throw new TypeError("offline");
      const marker=scenario==="wrong-token"?crypto.randomUUID():/CAD_([a-f0-9-]{36})/.exec(prompt)[1];
      const patch={op:"repair",partId:scenario==="foreign"?crypto.randomUUID():part.id,step:1,feature:{value:9-sends}};
      state.messages.push({role:"assistant",content:"CAD_"+marker+"\n"+JSON.stringify(patch)});
      return true;
    };
    const pane=load("cad-editor/ai-cad-pane.tsx",{
      react:{useEffect(){},useState(init){
        const value=typeof init==="function"?init():init;
        if(typeof value==="function")start=value;
        return [value,next=>{if(next instanceof AbortController)job=next;}];
      }},"react/jsx-runtime":{jsx(){},jsxs(){}},"./project-pane.module.css":{default:{}},
      zod:require("zod"),"@/lib/cad/mscad":cad,"@/lib/cad/ai-cad":ai,
      "@/lib/cad/cad-program":require("../src/lib/cad/cad-program.ts"),
      "@/lib/cad/technical":{projections:()=>({min:[0,0,0],max:[20,20,10]})},
      "@/lib/cad/spacesift":{spaceMode:()=>"off"},"../preview/cad-session":session,
      "../preview/preview-file-store":lib,"../chat/use-chat":{useChat:()=>({send,stop(){stops++;}})},
      "../chat/chat-store":{useChatStore:{getState:()=>state}}
    });
    pane.AiCadPane({path:key,storeId:id,history,draft:lib.activeCad(id).cadDraft,cache:{current:new Map()},applied(){applied++;}});
    await start();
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
