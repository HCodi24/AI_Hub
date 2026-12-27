import test from "node:test";
import assert from "node:assert/strict";
import {cadProposal,cadPrompt,canApplyCad} from "../src/lib/cad/ai-cad.ts";
import {start,change,serialize,deserialize,solidRequest} from "../src/lib/cad/mscad.ts";

const base=start({name:"Test",parts:[]});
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
