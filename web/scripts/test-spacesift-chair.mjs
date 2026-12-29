// Replay the development fixture with the same compiler, OCCT and archive code as MSCAD.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import test from "node:test";
import {cadPayload, cadPrompt, cadReviewFeedback, referenceImages} from "../src/lib/cad/ai-cad.ts";
import {compileProgram} from "../src/lib/cad/cad-program.ts";
import {verifyGeometry} from "./mesh-reference.mjs";
import {buildSolid, change, pack, projectSchema, unpack} from "../src/lib/cad/mscad.ts";
import {projections} from "./drawing-reference.ts";

test("SpaceSift chair review keeps the original reference when editing",()=>{
  const ref={id:"photo",mime:"image/jpeg"}, shot={id:"render",mime:"image/webp"};
  const doc={name:"Chair",parts:[]};
  const messages=[
    {role:"user",content:cadPrompt(doc,undefined,"Draw","first",true),attachments:[ref]},
    {role:"user",content:cadPrompt(doc,undefined,"Draw\n"+cadReviewFeedback("18 parts"),"review"),attachments:[ref,shot]},
  ];
  assert.match(messages[1].content,/\nReview the built drawing: the last attached picture/);
  assert.deepEqual(referenceImages(messages),[ref]);
});

const {MUTIS_CAD_TEST_URL,SPACESIFT_HOME}=process.env;
test("SpaceSift development chair: rebuild, reopen, edit and undo",{
  skip:!MUTIS_CAD_TEST_URL || !SPACESIFT_HOME
},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(path,options)=>native(new URL(path,MUTIS_CAD_TEST_URL),options));
  const read=name=>readFile(join(SPACESIFT_HOME,"reports","chair-dev",name));
  const validate=x=>projectSchema.parse(x);
  const cmd=cadPayload("CAD_probe\n"+await read("program.json"),"probe");
  const {doc,expected}=compileProgram({name:"Chair",parts:[]},cmd,validate);
  const stored=await unpack(new Blob([await read("chair.mscad")]));
  const edited=await unpack(new Blob([await read("chair-edit.mscad")]));
  assert.deepEqual(change(edited,"undo"),{past:[],current:stored.current,future:[edited.current]});
  const next=compileProgram(stored.current,{op:"program",parameters:{T:34}},validate).doc;
  assert.deepEqual(edited.current,next);
  const volumes=[];
  for(const project of [doc,next]){
    const items=[], solids=new Map();
    for(const part of project.parts){
      const solid=await buildSolid(part,new AbortController().signal,project.sketches,project.parts);
      items.push({part,solid});
      solids.set(part.id,solid);
    }
    const bounds=projections(items.map(x=>x.solid.packet),null);
    verifyGeometry(items,bounds,expected);
    const seat=items.find(x=>x.part.name==="Mặt ghế");
    volumes.push(seat.solid.volume);
    const history={past:[],current:project,future:[]};
    assert.deepEqual(await unpack(await pack(history,solids)),history);
  }
  assert.ok(volumes[1]>volumes[0]);
});
