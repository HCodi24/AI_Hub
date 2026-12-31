import test from "node:test";
import { solidRequest } from "../src/lib/cad/mscad/index.ts";
import { options, remap, solve } from "../src/lib/cad/constraints.ts";
import assert from "node:assert/strict";
import { anchors, distance, frame, mirror, offset, pathPoints, planes, trim } from "../src/lib/cad/sketch.ts";
import { start, change, serialize, deserialize } from "../src/lib/cad/mscad/index.ts";

const line={kind:"line",a:[0,0],b:[100,0],width:10,sides:6,sweep:90,construction:false};
const rect={...line,kind:"rect",b:[100,50]};
const circle={...line,kind:"circle",a:[50,0],b:[60,0]};
const drawing={id:crypto.randomUUID(),name:"Sketch 1",plane:planes[0],strokes:[line,rect,circle]};
test("feature references survive MSCAD, changing a profile invalidates the build key",()=>{
  const part={id:crypto.randomUUID(),shape:null,name:"Đế",color:"#abc123",folder:"",xyz:[0,0,0],yaw:0,
    features:[{kind:"extrude",sketch:drawing.id,value:20,count:2,axis:0}]};
  const sketch={...drawing,strokes:[rect]};
  const h=start({name:"Test",parts:[part],sketches:[sketch]});
  const reopened=deserialize(serialize(h)).current;
  const before=solidRequest(reopened.parts[0],reopened.sketches);
  assert.deepEqual(JSON.parse(before).features[0].sketch.strokes,[rect]);
  assert.throws(()=>solidRequest(part,[]));
  assert.notEqual(before,solidRequest(part,[{...sketch,strokes:[circle]}]));
});
test("extrusion support survives undo, redo and reload and is forwarded to Rust",()=>{
  const hole={...drawing,id:crypto.randomUUID(),plane:{...planes[0],origin:[0,0,20]},strokes:[circle]};
  const root={kind:"extrude",value:20,axis:0,count:2,sketch:drawing.id};
  const cut={...root,kind:"cut",value:-20,sketch:hole.id,support:"through"};
  const part={id:crypto.randomUUID(),name:"Base",color:"#123456",folder:"",xyz:[0,0,0],yaw:0,shape:null,features:[root,cut]};
  const h=start({name:"Project",parts:[part],sketches:[{...drawing,strokes:[rect]},hole]});
  const edited={...part,features:[{...root,value:30},cut]};
  const saved=deserialize(serialize(change(h,{...h.current,parts:[edited]})));
  const key=p=>solidRequest(p.parts[0],p.sketches);
  const previous=change(saved,"undo");
  assert.equal(key(previous.current),key(h.current));
  assert.notEqual(key(saved.current),key(h.current));
  assert.equal(JSON.parse(key(change(previous,"redo").current)).features[1].support,"through");
  assert.deepEqual(JSON.parse(solidRequest(edited,[drawing,{...hole,plane:planes[1]}])).features[1].sketch.plane,planes[1]);
  assert.equal(JSON.parse(solidRequest({...part,features:[{...root,kind:"revolve"},cut]},[drawing,hole])).features[0].kind,"revolve");
});
test("constraints survive history and remap after deletion",()=>{
  const rules=[{kind:"length",i:0,value:100},{kind:"distance",i:0,j:2,value:50},{kind:"width",i:1,value:100}];
  const h=start({name:"Ràng buộc",parts:[],sketches:[{...drawing,constraints:rules}]});
  assert.deepEqual(deserialize(serialize(h)).current.sketches[0].constraints,rules);
  const kept=remap(drawing.strokes,[line,circle],rules);
  assert.equal(kept.length,2);
  assert.equal(kept[1].j,1);
  assert.throws(()=>start({name:"X",parts:[],sketches:[{...drawing,constraints:[{kind:"equal",i:0,j:4}]}]}));
  assert.ok(options(line,circle).includes("tangent"));
  assert.ok(options(circle,circle).includes("concentric"));
  assert.ok(!options(line,rect).includes("parallel"));
});
test("reject conflicting edit without replacing geometry",async t=>{
  t.mock.method(globalThis,"fetch",async (_,req)=>{
    assert.equal(JSON.parse(req.body).pin,0);
    return new Response(null,{status:422});
  });
  await assert.rejects(solve([line],[{kind:"vertical",i:0}],new AbortController().signal,0),/xung đột/);
  assert.deepEqual(line.b,[100,0]);
});
test("XY XZ YZ and oblique coordinate frames",()=>{
  assert.deepEqual(planes.map(p=>frame(p).world([2,3])),[[2,3,0],[2,0,3],[0,2,3]]);
  const basis=frame({normal:[0,.6,.8],origin:[5,1,2]});
  assert.ok(distance(basis.local(basis.world([4,8])),[4,8])<1e-9);
});
test("six stroke types and midpoint",()=>{
  assert.deepEqual(anchors(line)[2],[50,0]);
  assert.equal(pathPoints(rect).length,5);
  assert.equal(pathPoints({...line,kind:"polygon"}).length,7);
  assert.ok(distance(pathPoints({...line,kind:"arc"}).at(-1),[0,100])<1e-8);
  assert.ok(pathPoints(circle).every(p=>Math.abs(distance(p,circle.a)-10)<1e-8));
  const slot=pathPoints({...line,kind:"slot"});
  assert.equal(Math.min(...slot.map(p=>p[0])),-5);
  assert.equal(Math.max(...slot.map(p=>p[0])),105);
});
test("offset, reflection and trim",()=>{
  assert.deepEqual(offset(line,3).b,[100,3]);
  assert.deepEqual(offset(rect,4).a,[-4,-4]);
  assert.equal(offset(circle,-10),null);
  assert.deepEqual(mirror(mirror(rect,1),1),rect);
  const pieces=trim(line,[circle],[50,0]);
  assert.deepEqual(pieces.map(p=>[p.a[0],p.b[0]]),[[0,40],[60,100]]);
  assert.equal(trim(line,[{...line,a:[30,-5],b:[30,5]}],[0,0])[0].a[0],30);
});
test("legacy project and sketch undo, redo, draft, malformed entities",()=>{
  const old=start({name:"Project",parts:[]});
  const h=change(old,{...old.current,sketches:[drawing]});
  const reopened=deserialize(serialize(h));
  assert.deepEqual(change(reopened,"undo").current,old.current);
  assert.deepEqual(change(change(reopened,"undo"),"redo").current,h.current);
  assert.throws(()=>start({...old.current,sketches:[{...drawing,strokes:[{...rect,b:[0,5]}]}]}));
});
