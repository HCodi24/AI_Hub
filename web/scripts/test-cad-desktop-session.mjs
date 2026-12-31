// Creates one isolated local QA session only when explicitly enabled.
import test from "node:test";
import assert from "node:assert/strict";
import {start,buildProject,pack,unpack} from "../src/lib/cad/mscad/index.ts";

test("desktop: cancel, reject late writes, restore, validate, export, undo and redo",
  {skip:process.env.MSCAD_DESKTOP_QA!=="1"},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(path,init)=>native(new URL(path,"http://127.0.0.1:7878"),init));
  const id=()=>crypto.randomUUID(),chat=id(),project=id(),token=id();
  const signal=AbortSignal.timeout(30000);
  let revision;
  async function call(action,status=200){
    const r=await fetch("/api/cad/session",{method:"POST",signal,headers:{"Content-Type":"application/json"},
      body:JSON.stringify({chat,project,revision,...action})});
    assert.equal(r.status,status,action.op+" status "+r.status);
    if(!r.ok)return;
    const result=await r.json();
    revision=result.revision;
    return result;
  }
  const open={op:"open",history:start({name:"QA-Stage8",parts:[]})};
  await call(open);
  const base={id:id(),name:"Base",color:"#123456",folder:"",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:10,width:20,height:5}};
  const cap={...base,id:id(),name:"Cap",mount:{parent:base.id,kind:"distance",value:5,
    rotation:[0,0,0],offset:[0,0,0],fixed:false}};
  const doc={name:"QA-Stage8",parts:[base,cap]};
  const proposal={doc,token,request:"QA-Stage8",focus:cap.id,expected:[10,20,10]};
  const staged=await call({op:"stage",proposal});
  const event=event=>call({op:"coordinate",token,event});
  assert.equal((await event({kind:"picture",attempt:1})).action,"picture");
  assert.equal((await event({kind:"stop"})).reason,"cancelled");
  await call({op:"apply",token,run:token},409);
  const restored=await call(open);
  assert.deepEqual(restored.pending,staged.pending);
  assert.equal(restored.history.current.parts.length,0);
  const saved=await call({op:"apply",token});
  const result=await buildProject(saved.history.current,signal,new Map());
  assert.deepEqual(result.issues,[]);
  assert.deepEqual(result.items[1].solid.bounds.map(Math.round),[0,0,5,10,20,10]);
  const archive=await pack(saved.history,new Map(result.items.map(i=>[i.part.id,i.solid])));
  assert.deepEqual((await unpack(archive)).current,doc);
  assert.equal((await call({op:"undo"})).history.current.parts.length,0);
  assert.deepEqual((await call({op:"redo"})).history.current,doc);
});
