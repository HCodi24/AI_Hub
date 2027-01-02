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

test("reopening Activity restores CAD results but never a running job",t=>{
  const id=crypto.randomUUID(),token=crypto.randomUUID(),path=lib.cadDraftPath(id,token);
  t.after(()=>lib.clearChatPreview(id));
  const store=lib.previewStoreFor(id);
  store.setState({cadBuild:{token}});
  lib.recordCadTurn(id,token,{path,saved:true,text:"Đèn"});
  const restored=load("preview/preview-file-store.ts",{zustand:require("zustand")}).previewStoreFor(id).getState();
  assert.equal(restored.cadBuild,undefined);
  assert.deepEqual(restored.turns[token],{path,saved:true,text:"Đèn"});
});

test("reopening an incomplete CAD proposal restores the draft without scheduling an AI replay", async t => {
  const session = {};
  const code = fs.readFileSync(path.join(__dirname, "../src/components/features/preview/cad/cad-session.ts"), "utf8");
  const js = ts.transpileModule(code, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const cad = require("../src/lib/cad/mscad/index.ts");
  new Function("exports","require",js.outputText)(session, name=>name==="../preview-file-store"?lib:cad);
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

const controls={
  "@/components/button/button":{Button:"button"},
  "@/components/button/switch":{Switch:props=>require("react").createElement("input",{...props,type:"checkbox",role:"switch"})},
  "@/components/select/select":{Dropdown:"select"},
  "@/components/input/input":{Input:"input",Textarea:"textarea"},
  "@/components/surface/surface":{Toolbar:"div",DialogSurface:"dialog",Card:"div"},
};
const iconModules=new Map();
function loadIcon(name){
  if(iconModules.has(name))return iconModules.get(name);
  const file=path.join(__dirname,"../src/components/icons",name.slice("@/components/icons/".length)+".tsx");
  if(!fs.existsSync(file))return {};
  const source=fs.readFileSync(file,"utf8");
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  const exports={};
  new Function("exports","require",js.outputText)(exports,dep=>dep==="react/jsx-runtime"?require("react/jsx-runtime"):{});
  iconModules.set(name,exports);
  return exports;
}
const siblingParts=new Set([
  "./display-tools","./model-inspector","./model-tree-panel","./orientation-overlay",
  "./model-pane-store","./model-loader","./model-selection","./model-toolbar",
  "./project-list","./part-outline","./project-draft-banner","./mscad-settings",
]);
function load(file,imports){
  const full=path.join(__dirname,"../src/components/features",file);
  const source=fs.readFileSync(full,"utf8");
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  const exports={};
  new Function("exports","require",js.outputText)(exports,name=>{
    if(name in imports)return imports[name];
    if(name in controls)return controls[name];
    if(name.startsWith("@/components/icons/"))return loadIcon(name);
    if(name.endsWith(".module.css"))return {default:{}};
    if(siblingParts.has(name)){
      for(const ext of [".tsx",".ts"]){
        const sibling=path.join(path.dirname(full),name+ext);
        if(fs.existsSync(sibling))return load(path.relative(path.join(__dirname,"../src/components/features"),sibling),imports);
      }
    }
    return {};
  });
  return exports;
}

test("MSCAD folders keep clean labels and reveal matching nested groups",()=>{
  const React=require("react");
  const {renderToStaticMarkup}=require("react-dom/server");
  const assembly=require("../src/lib/cad/assembly-parts.ts");
  const {AssemblyTree}=load("preview/cad/assembly-tree.tsx",{
    react:React,"react/jsx-runtime":require("react/jsx-runtime"),
    "lucide-react":require("lucide-react"),"./model-pane.module.css":{default:{}},
    "@/components/icons/cad-file-icon":{CadFileIcon:()=>null},
    "@/lib/cad/assembly-parts":assembly,
  });
  const parts=["Grip 01","Grip 02","Lens"].flatMap((name,i)=>
    assembly.partsFor(name+"-12345678.step",[{name}],i,i===2?["Ống kính"]:["Chỉnh nét","Grip"]));
  const render=matches=>renderToStaticMarkup(React.createElement(AssemblyTree,{
    project:true,parts,matches,chosen:parts[0],visible:p=>p.index!==1,toggle:()=>{},select:()=>{},
  }));
  const all=render(parts);
  assert.match(all,/Hiện cả nhánh Chỉnh nét/);
  assert.match(all,/1\/2/);
  assert.match(all,/Ẩn cả nhánh Ống kính/);
  assert.doesNotMatch(all,/12345678|<details open/);
  const match=render([parts[0]]);
  assert.equal(match.match(/<details open/g).length,2);
  assert.match(match,/aria-pressed="true"/);
  assert.doesNotMatch(match,/Grip 02|Ống kính/);
});

test("mechanical tree selects a branch, toggles all children and submits only local group fields",async t=>{
  const hooks=paneHooks(),assembly=require("../src/lib/cad/assembly-parts.ts");
  const {AssemblyTree}=load("preview/cad/assembly-tree.tsx",{
    react:{...hooks.react,useMemo:fn=>fn()},"react/jsx-runtime":require("react/jsx-runtime"),
    "lucide-react":require("lucide-react"),"./model-pane.module.css":{default:{}},
    "@/lib/cad/assembly-parts":assembly,
  });
  const parts=["Rim","Glass","Base"].flatMap((name,i)=>
    assembly.partsFor(name,[{name}],i,i===2?["Lens"]:["Body","Lens"],i!==2));
  let hidden=new Set(),edit,menu;
  const groups=[{id:"Body"},{id:"Lens",parent:"Body",xyz:[0,12,0]}];
  function render(){
    hooks.reset();
    const tree=AssemblyTree({parts,matches:parts,project:true,openMenu:(_,label,items)=>{menu={label,items};},groupControls:{groups,apply:async v=>{edit=v;}},
      visible:p=>!hidden.has(p.id),toggle:(items,show)=>{hidden=assembly.changeVisibility(hidden,items,show);}});
    const nodes=[];
    function visit(node){
      if(Array.isArray(node))node.forEach(visit);
      else if(node?.props){nodes.push(node);visit(node.props.children);}
    }
    visit(tree);return nodes;
  }
  const button=label=>render().filter(n=>n.props["aria-label"]===label);
  render().find(n=>n.type==="summary" && n.props.title==="Body").props.onContextMenu({});
  assert.deepEqual(menu,{label:"Body",items:parts.slice(0,2)});
  assert.equal(hidden.size,0);
  assert.equal(button("Di chuyển cụm Lens").length,1);
  button("Ẩn cả nhánh Body")[0].props.onClick();
  assert.deepEqual([...hidden],parts.slice(0,2).map(p=>p.id));
  button("Hiện cả nhánh Body")[0].props.onClick();
  assert.equal(hidden.size,0);
  global.HTMLDetailsElement=class {};
  t.after(()=>{delete global.HTMLDetailsElement;});
  const details=new HTMLDetailsElement();
  button("Di chuyển cụm Lens")[0].props.onClick({currentTarget:{previousElementSibling:details}});
  assert.equal(details.open,true);
  assert.equal(button("Di chuyển cụm Lens")[0].props["aria-pressed"],true);
  const editor=render().find(n=>n.props.group?.id==="Lens");
  const form=editor.type(editor.props);
  const fields=new Map([["X","0"],["Y","15,5"],["Z","=H/2"]]);
  t.mock.method(global,"FormData",function(){return fields;});
  await form.props.onSubmit({preventDefault(){},currentTarget:{}});
  assert.deepEqual(JSON.parse(JSON.stringify(edit)),{id:"Lens",xyz:[0,15.5,"=H/2"]});
});

test("MSCAD history expands by project ID and edits the requested part even before selection sync",()=>{
  const hooks=paneHooks(),storeId=crypto.randomUUID(),file=lib.cadDraftPath(storeId,crypto.randomUUID());
  const cad=require("../src/lib/cad/mscad/index.ts");
  const fixture=path.join(__dirname,"../../target/projector/p4/space/replay/project.json");
  const sample=fs.existsSync(fixture);
  const history=cad.start(sample?JSON.parse(fs.readFileSync(fixture,"utf8")):{name:"QA",parts:["A","B"].map(name=>({
    id:crypto.randomUUID(),name,folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:10,width:10,height:10},features:[{kind:"fillet",value:1}]
  }))});
  const {parts,sketches}=history.current;
  if(sample)assert.equal(parts.length,99);
  lib.openCadFile(storeId,{path:file,name:"QA.mscad",project:history,sessionRevision:crypto.randomUUID()});
  function ModelPane(){}
  function FeatureDialog(){}
  function SketchEditor(){}
  const imports={react:{...hooks.react,useMemo:f=>f()},"react/jsx-runtime":require("react/jsx-runtime"),
    "lucide-react":require("lucide-react"),"./project-pane.module.css":{default:{}},"./model-pane.module.css":{default:{}},
    "../preview/preview-file-store":lib,"../preview/cad/model-pane":{ModelPane},"./feature-dialog":{FeatureDialog},
    "./sketch-editor":{SketchEditor},"@/lib/cad/mscad":cad,"@/lib/cad/sketch":{planes:[]},
    "@/lib/cad/geometry-cache":require("../src/lib/cad/geometry-cache.ts")};
  const {ProjectPane}=load("cad-editor/project-pane.tsx",imports);
  const {SinglePartRow}=load("preview/cad/assembly-tree.tsx",imports);
  function nodes(el){
    if(Array.isArray(el))return el.flatMap(nodes);
    return el?.props?[el,...nodes(el.props.children)]:[];
  }
  function render(){hooks.reset();return nodes(ProjectPane({path:file,history,storeId,hidden:false}));}
  const {outline}=render().find(n=>n.type===ModelPane).props;
  for(const part of parts){
    const steps=nodes(outline(part.id)).filter(n=>n.type==="section");
    assert.equal(steps.length,(part.features?.length??0)+Number(!!part.shape));
  }
  const other=parts.find((p,i)=>i>0 && p.features?.length);
  const part={partId:other.id,id:"mesh",index:1,name:other.name};
  let selected,menu;
  const renderRow=(label=part.name,history=true)=>{hooks.reset();return nodes(SinglePartRow({part,outline:history?outline:undefined,label,
    openMenu:(_,name,items)=>{menu={name,items};},visible:()=>true,select:p=>selected=p}));};
  renderRow("test.step",false).find(n=>n.props.onContextMenu).props.onContextMenu({});
  assert.deepEqual(menu,{name:"test.step",items:[part]});
  const closed=renderRow();
  closed.find(n=>n.type==="summary").props.onContextMenu({});
  assert.deepEqual(menu,{name:part.name,items:[part]});
  assert.equal(selected,undefined);
  assert.ok(!closed.some(n=>n.props["data-history"]));
  closed.find(n=>n.type==="summary").props.onClick();
  assert.equal(selected,part);
  closed.find(n=>n.type==="details").props.onToggle({currentTarget:{open:true}});
  const expanded=renderRow();
  assert.ok(expanded.some(n=>n.props["data-history"]===other.id));
  expanded.find(n=>n.props.title?.startsWith("Bước 1 ")).props.onClick();
  const editor=render().find(n=>n.type===FeatureDialog);
  assert.equal(editor.props.selected.id,other.id);
  assert.equal(editor.props.initial,0);
  editor.props.close();
  if(sample){
    const sketch=sketches.find(s=>s.id===other.features[0].sketch);
    expanded.find(n=>n.props.title?.startsWith("Mở Sketch:")).props.onClick();
    assert.equal(render().find(n=>n.type===SketchEditor).props.sketch.id,sketch.id);
  }
  lib.clearChatPreview(storeId);
});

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

test("clicking an unsaved gallery card restores the pictured model even with an empty session or tab",async t=>{
  const cad=require("../src/lib/cad/mscad/index.ts"),hooks=paneHooks();
  const session=load("preview/cad/cad-session.ts",{"../preview-file-store":lib,"@/lib/cad/mscad":cad});
  const chat=crypto.randomUUID(),path=lib.cadDraftPath(chat,crypto.randomUUID());
  const empty=cad.start({name:"Thiết kế mới",parts:[]});
  const doc=cad.start({name:"Hộp đèn",parts:[{id:crypto.randomUUID(),name:"Hộp",xyz:[0,0,0],
    color:"#ffffff",folder:"",yaw:0,shape:{kind:"box",length:68,width:68,height:60}}]}).current;
  localStorage[path]=true;
  localStorage.setItem(path,cad.serialize(empty));
  t.after(()=>{delete localStorage[path];localStorage.removeItem(path);lib.clearChatPreview(chat);});
  const {ProjectList,projectsPath}=load("cad-editor/project-pane.tsx",{
    react:hooks.react,"react/jsx-runtime":require("react/jsx-runtime"),"./project-pane.module.css":{default:{card:"card"}},
    "../preview/preview-file-store":lib,"@/lib/cad/mscad":cad,"@/lib/cad/spacesift":{spaceMode:()=>"off"},
    "./drawing-thumbnail":{drawDrawing:async()=>({doc,thumb:"lamp",partial:false})}
  });
  function render(){hooks.reset();return ProjectList({storeId:chat});}
  function findCard(node){
    if(Array.isArray(node))return node.map(findCard).find(Boolean);
    if(node?.props)return node.props.className==="card"?node:findCard(node.props.children);
  }
  render();
  const cleanups=hooks.effects.map(effect=>effect());
  t.after(()=>cleanups.forEach(cleanup=>cleanup?.()));
  await new Promise(resolve=>setImmediate(resolve));
  const card=findCard(render());
  const view=()=>lib.previewStoreFor(chat).getState();
  const revision=crypto.randomUUID(),calls=[];
  t.mock.method(global,"fetch",async(_,init)=>{
    const body=JSON.parse(init.body);
    calls.push(body.op);
    if(body.op==="open")return Response.json({revision,history:empty});
    assert.equal(body.op,"change");
    assert.equal(body.revision,revision);
    assert.deepEqual(body.doc,doc);
    return Response.json({revision:crypto.randomUUID(),history:cad.change(empty,body.doc)});
  });
  for(const existing of [false,true]){
    if(existing)lib.openCadFile(chat,{path,name:"Trống",project:empty,sessionRevision:revision});
    view().openFile({path:projectsPath,name:"MSCAD"});
    card.props.onClick();
    assert.equal(view().files.length,1);
    assert.equal(view().active,path);
    if(!lib.activeCad(chat).sessionRevision)await session.cadAction(chat,path,{op:"open"});
    assert.deepEqual(lib.activeCad(chat).project.current,doc);
    view().closeFile(path);
  }
  assert.deepEqual(calls,["open","change","open","change"]);
});

test("outline repair recompiles the original command with its original token and stops on refusal",async t=>{
  const session=load("preview/cad/cad-session.ts",{"../preview-file-store":lib,"@/lib/cad/mscad":{projectSchema:{parse:v=>v}}});
  const id=crypto.randomUUID(),token=crypto.randomUUID(),file={path:lib.cadDraftPath(id,token),sessionRevision:crypto.randomUUID()};
  const command={op:"program"},patch={op:"outlineRepair",feature:5,stroke:1};
  const calls=[];
  t.mock.method(global,"fetch",async(_,init)=>{
    const body=JSON.parse(init.body);
    calls.push(body);
    assert.equal(body.token,token);
    assert.deepEqual(body.command,command);
    return Response.json(body.outlinePatches ? {doc:{name:"fixed"},focus:token,changed:1}
      : {error:"wrong edge",outlineRepair:{feedback:"check YZ",diagnostic:{code:"OUTLINE_1_0"}}});
  });
  const result=await session.compileCad(id,file,command,undefined,token,async issue=>{
    assert.equal(issue.feedback,"check YZ");
    return patch;
  });
  assert.equal(result.doc.name,"fixed");
  assert.deepEqual(calls[1].outlinePatches,[patch]);
  await assert.rejects(session.compileCad(id,file,command,undefined,token,async()=>{throw Error("unchanged")}),/unchanged/);
  await assert.rejects(session.compileCad(id,file,command,undefined,token),/wrong edge/);
  assert.equal(calls.length,4);
});

test("gallery recovery respects revisions, drafts, newer geometry, undo and closed tabs",async t=>{
  const cad=require("../src/lib/cad/mscad/index.ts");
  const session=load("preview/cad/cad-session.ts",{"../preview-file-store":lib,"@/lib/cad/mscad":cad});
  const empty=cad.start({name:"Thiết kế mới",parts:[]});
  const doc=cad.start({name:"Hộp đèn",parts:[{id:crypto.randomUUID(),name:"Hộp",xyz:[0,0,0],
    color:"#ffffff",folder:"",yaw:0,shape:{kind:"box",length:68,width:68,height:60}}]}).current;
  const newer=cad.change(empty,{...doc,name:"Bản mới"});
  for(const scenario of ["partial","pending","newer","undo","closed","conflict","deleted"]){
    const path=lib.cadDraftPath(crypto.randomUUID(),crypto.randomUUID());
    const revision=crypto.randomUUID(),calls=[];
    const history=scenario==="newer"?newer:scenario==="undo"?cad.change(newer,"undo"):empty;
    const pending={doc:newer.current,focus:doc.parts[0].id,token:crypto.randomUUID(),request:"AI",incomplete:true};
    lib.openCadFile(null,{path,project:empty,name:doc.name,galleryRestore:{doc,partial:scenario==="partial"}});
    const fetch=t.mock.method(global,"fetch",async(_,init)=>{
      const body=JSON.parse(init.body);
      calls.push(body.op);
      if(body.op==="open"){
        if(scenario==="closed")lib.previewStoreFor(null).getState().closeFile(path);
        if(scenario==="deleted")return new Response(null,{status:410});
        return Response.json({revision,history,pending:scenario==="pending"?pending:null});
      }
      assert.equal(body.revision,revision);
      if(scenario==="conflict")return new Response(null,{status:409});
      assert.equal(body.op,"stage");
      return Response.json({revision:crypto.randomUUID(),history,pending:body.proposal});
    });
    const opening=session.cadAction(null,path,{op:"open"});
    if(scenario==="conflict")await assert.rejects(opening,/đã thay đổi/);
    else if(scenario==="deleted")await assert.rejects(opening,/đã bị xóa/);
    else await opening;
    const file=lib.activeCad(null);
    assert.deepEqual(calls,scenario==="partial"?["open","stage"]:scenario==="conflict"?["open","change"]:["open"]);
    if(["closed","deleted"].includes(scenario))assert.equal(file,undefined);
    else {
      assert.deepEqual(file.project,history);
      if(scenario==="partial"){
        assert.deepEqual(file.review.doc,doc);
        assert.equal(file.review.incomplete,true);
        assert.equal(file.cadDraft,undefined);
      }
      if(scenario==="pending")assert.deepEqual(file.review,pending);
      if(scenario==="conflict")assert.equal(file.sessionRevision,undefined);
      else assert.equal(file.galleryRestore,undefined);
    }
    fetch.mock.restore();
    lib.previewStoreFor(null).getState().closeFile(path);
  }
});

test("MSCAD gallery keeps both preferences inside settings and restores the saved mode",t=>{
  const hooks=paneHooks(),spacesift=require("../src/lib/cad/spacesift.ts");
  t.after(()=>localStorage.removeItem("mscad-spacesift"));
  const {ProjectList}=load("cad-editor/project-pane.tsx",{
    react:hooks.react,"react/jsx-runtime":require("react/jsx-runtime"),
    "./project-pane.module.css":{default:{}},"@/lib/cad/spacesift":spacesift,
    "@/components/dialog/dialog":{Dialog:"dialog"},"./live-build":{LiveBuildToggle:"live-toggle"}
  });
  function find(type){
    hooks.reset();
    function visit(node){
      if(Array.isArray(node))return node.map(visit).find(Boolean);
      if(node?.props)return node.type===type?node:visit(node.props.children);
    }
    return visit(ProjectList({storeId:null}))?.props;
  }
  const open=()=>find("header").children.find(n=>n.props?.["aria-label"]==="Cài đặt MSCAD").props.onClick();
  assert.equal(find("select"),undefined);
  assert.equal(find("live-toggle"),undefined);
  open();
  assert.ok(find("live-toggle"));
  assert.equal(find("select").defaultValue,"auto");
  find("select").onChange({target:{value:"manual"}});
  find("dialog").close();
  assert.equal(find("dialog"),undefined);
  open();
  assert.equal(find("select").defaultValue,"manual");
  t.mock.method(localStorage,"setItem",()=>{throw Error("full");});
  const target={value:"off"};
  find("select").onChange({target});
  assert.equal(target.value,"manual");
  assert.ok(find("dialog").children.some(n=>n?.props?.role==="alert"));
});

test("live build remembers the toggle",()=>{
  const imports={
    "react/jsx-runtime":require("react/jsx-runtime"),"./project-pane.module.css":{default:{}},
    zustand:{create:init=>{let value=init();return Object.assign(()=>value,{setState:v=>{value=v;}});}}
  };
  const live=load("cad-editor/live-build.tsx",imports);
  const input=()=>live.LiveBuildToggle().props.children[0].props;
  assert.equal(input().checked,false);
  for(const checked of [true,false]){
    input().onChange({target:{checked}});
    assert.equal(load("cad-editor/live-build.tsx",imports).useLiveBuild(),checked);
  }
});

test("the loading viewport keeps view controls and blocks export with either live setting",()=>{
  const react=require("react"),{renderToStaticMarkup}=require("react-dom/server");
  const {ProjectStream}=require("../src/lib/cad/geometry-cache.ts");
  let live=false;
  const {ModelPane}=load("preview/cad/model-pane.tsx",{
    "@/components/select/select":load("../select/select.tsx",{
      "react/jsx-runtime":require("react/jsx-runtime"),"./select.module.css":{default:{dropdown:"rounded-menu"}}
    }),
    react,"react/jsx-runtime":require("react/jsx-runtime"),"lucide-react":require("lucide-react"),
    zustand:require("zustand"),"zustand/middleware":require("zustand/middleware"),
    "./model-workspace":{ModelWorkspace:react.createContext(null)},
    "./model-pane.module.css":{default:{canvasHost:"viewport"}},
    "../../cad-editor/live-build":{useLiveBuild:()=>live,LiveBuildToggle:()=>"Xem từng chi tiết"},
    "@/lib/cad/assembly-parts":{filterGroups:()=>[]},
    "@/components/button/button":{Button:"button"},"@/components/spinner/spinner":{Spinner:()=>null},
    "@/text/preview":{previewText:{model:{fit:"Vừa khung",measure:"Đo"}}}
  });
  const render=project=>renderToStaticMarkup(react.createElement(ModelPane,{path:"mscad:test",project}));
  const opening=render(null);
  assert.match(opening,/Đang mở bản vẽ/);
  const source=new ProjectStream(8);
  const off=render(source);
  live=true;
  const on=render(source);
  for(const html of [opening,off,on]){
    assert.match(html,/Vừa khung/);
    assert.match(html,/Chế độ hiển thị/);
    assert.match(html,/<select[^>]*class="rounded-menu"[^>]*>.*Original.*CAD.*Studio<\/option>/);
    assert.match(html,/disabled=""[^>]*aria-label="Xuất STEP"/);
    assert.match(html,/class="viewport /);
  }
  assert.match(off,/visibility:hidden/);
  assert.doesNotMatch(on,/visibility:hidden/);
  assert.match(on,/Đang dựng 0\/8 chi tiết/);
  assert.doesNotMatch(on,/Xem từng chi tiết/);
});

test("a live preview and cancellation reuse the same 3D viewer and ignore late parts",async()=>{
  const cache=require("../src/lib/cad/geometry-cache.ts"),hooks=paneHooks(),refs=[],events=[];
  let index=0,loadProject,viewerLifetime,reveal;
  class Viewer {
    constructor(){events.push("create");}
    pick(){return {mesh:0,face:1,area:1,part:"QA",size:{x:1,y:1,z:0},normal:{x:0,y:0,z:1}};}
    box={isEmpty:()=>true};
    setZUp(){} setLoading(){} setEdges(){} setKeepSharp(){} setDisplayMode(){}
    resetProject(){events.push("reset");}
    append(model,signal,file){events.push(file);}
    dispose(){events.push("dispose");}
  }
  const {ModelPane,useAppearance}=load("preview/cad/model-pane.tsx",{
    react:{...hooks.react,useRef:current=>refs[index++]??={current},useMemo:f=>f(),useContext:()=>null,useId:()=>"id",
      useEffect(fn,deps){
        if(deps?.some(dep=>dep instanceof cache.ProjectStream))loadProject=fn;
        if(deps?.length===1 && deps[0]==="mscad:test")viewerLifetime=fn;
        if(deps?.length===2 && deps[0]?.index===0 && deps[1]===true)reveal=fn;
      }},
    "react/jsx-runtime":require("react/jsx-runtime"),"lucide-react":require("lucide-react"),
    zustand:{create:()=>init=>{const state=init(()=>{});return Object.assign(()=>state,{getState:()=>state});}},
    "zustand/middleware":{persist:init=>init},
    "../../cad-editor/live-build":{useLiveBuild:()=>true},
    "./model-pane.module.css":{default:{canvasHost:"viewport"}},
    "@/lib/cad/assembly-parts":require("../src/lib/cad/assembly-parts.ts"),
    "@/lib/cad/local-model-cache":{isLocalModelPath:()=>true},
    "@/lib/cad/load-model":{stepConcurrency:()=>1,ModelReader:class {dispose=()=>{};async read(){return {meshes:[{positions:new Float32Array(9),faces:[]}]};}}},
    "@/lib/cad/geometry-cache":cache,"@/lib/cad/model-viewer":{ModelViewer:Viewer},
    three:await import("three"),"@/text/preview":require("../src/text/preview.ts")
  });
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const item=name=>({part:{name,color:"#ffffff",id:"part"},solid:{step:new ArrayBuffer(4),packet:new ArrayBuffer(4)}});
  const original=new cache.ProjectStream(1),live=new cache.ProjectStream(2);
  original.append(item("Đèn"));original.finish();
  let cleanup,unmount;
  async function show(project){
    cleanup?.();
    hooks.reset();index=0;
    const pane=ModelPane({path:"mscad:test",project,previewing:project===live});
    const host=pane.props.children[0].props.children.find(node=>node?.props?.["aria-keyshortcuts"]==="Space");
    host.props.ref.current??={clientWidth:820};
    unmount??=viewerLifetime();
    cleanup=loadProject();
    await tick();
  }
  await show(original);
  let selectedId;
  function viewport(){
    hooks.reset();index=0;
    return ModelPane({path:"mscad:test",project:original,historyTools:"history",cadTools:"commands",onPartSelect:id=>{selectedId=id;}}).props.children[0].props.children;
  }
  const screen=viewport(),canvas=screen.find(n=>n?.props?.onPointerUp);
  const bar=screen.find(n=>n?.props?.["data-cad"]).props.children;
  assert.ok(bar[0].props.children.includes("history"));
  assert.equal(bar[1],"commands");
  assert.equal(bar[2].props.cad,true);
  const modes=[];
  useAppearance.setState=({mode})=>modes.push(mode);
  for(const value of ["CAD","Studio","Original"])bar[2].props.mode.props.onChange({target:{value}});
  assert.deepEqual(modes,["CAD","Studio","Original"]);
  const event={isPrimary:true,button:0,clientX:15,clientY:20,pointerId:1,currentTarget:{focus(){}}};
  canvas.props.onPointerDown(event);
  canvas.props.onPointerUp(event);
  assert.equal(selectedId,"part");
  const root={open:false},leaf={open:false,parentElement:{closest:()=>root}};
  const cardsRef=screen.find(n=>n?.props?.cardsRef).props.cardsRef;
  cardsRef.current={querySelector:selector=>{
    assert.equal(selector,'[data-index="0"]');
    return {closest:()=>leaf,scrollIntoView(){}};
  }};
  viewport();
  reveal();
  assert.ok(leaf.open && root.open);
  await show(live);
  live.append(item("Hộp"));
  await tick();
  assert.deepEqual(events,["create","Đèn-part.step","reset","Hộp-part.step"]);
  await show(original);
  live.append(item("Trễ"));live.finish();
  await tick();
  cleanup();unmount();
  assert.deepEqual(events,["create","Đèn-part.step","reset","Hộp-part.step","reset","Đèn-part.step","dispose"]);
});

test("opening eight parts uses the final 3D workspace before the first solid and through completion",async()=>{
  const hooks=paneHooks(),storeId=crypto.randomUUID(),path=lib.cadDraftPath(storeId,crypto.randomUUID());
  const parts=Array.from({length:8},(_,i)=>({id:crypto.randomUUID(),name:"Đèn "+i,xyz:[0,0,0]}));
  const history={past:[],future:[],current:{name:"Hộp đèn",parts}};
  lib.openCadFile(storeId,{path,name:"Đèn.mscad",project:history,sessionRevision:crypto.randomUUID()});
  const gate=Promise.withResolvers();
  function ModelPane(){}
  const {ProjectPane}=load("cad-editor/project-pane.tsx",{
    react:hooks.react,"react/jsx-runtime":require("react/jsx-runtime"),"./project-pane.module.css":{default:{}},
    "../preview/preview-file-store":lib,"../preview/cad/model-pane":{ModelPane},
    "@/lib/cad/geometry-cache":require("../src/lib/cad/geometry-cache.ts"),"@/lib/cad/sketch":{planes:[]},
    "@/lib/cad/mscad":{...require("../src/lib/cad/mscad/index.ts"),serialize:()=>"{}",async buildProject(doc,signal,cache,repair,emit){
      const items=parts.map(part=>({part,solid:{}}));
      emit?.(items[0]);
      await gate.promise;
      items.slice(1).forEach(item=>emit?.(item));
      return {items,cache,issues:[],warnings:[]};
    }}
  });
  function render(){
    hooks.reset();
    const children=ProjectPane({path,history,storeId,hidden:false}).props.children;
    const view=children.find(node=>node?.type===ModelPane);
    assert.ok(view,"the 3D viewport must already be mounted");
    assert.equal(view.props.cadTools.props["aria-label"],"Công cụ MSCAD");
    assert.equal(view.props.historyTools.props["aria-label"],"Lịch sử và lưu bản vẽ");
    assert.ok(!children.includes(view.props.cadTools));
    assert.equal(view.props.actions,undefined,"the tree no longer hosts the toolbar");
    return view.props;
  }
  assert.equal(render().exportBlocked,true);
  for(const effect of hooks.effects)effect();
  const loading=render();
  assert.equal(loading.project.items.length,1);
  assert.equal(loading.exportBlocked,true);
  gate.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  const ready=render();
  assert.equal(ready.project,loading.project);
  assert.equal(ready.project.items.length,8);
  assert.equal(ready.exportBlocked,false);
  lib.clearChatPreview(storeId);
});

test("draft keeps the preview out of the completed count and rechecks dimensions before apply",async t=>{
  const storeId=crypto.randomUUID(),path=lib.cadDraftPath(storeId,crypto.randomUUID());
  t.after(()=>lib.clearChatPreview(storeId));
  const hooks=paneHooks(),history={past:[],future:[],current:{name:"QA",parts:[]}};
  const parts=Array.from({length:11},(_,i)=>({id:crypto.randomUUID(),name:"Part "+i,xyz:[0,0,0]}));
  const review={doc:{name:"QA",parts},expected:[320,400,170],focus:parts[0].id,incomplete:true,token:crypto.randomUUID()};
  lib.openCadFile(storeId,{path,name:"QA",project:history,review,sessionRevision:crypto.randomUUID()});
  let broken=true,unverified=false;
  t.mock.method(global,"fetch",async(url,init)=>{
    assert.equal(url,"/api/cad/dimensions");
    assert.equal(JSON.parse(init.body).parts.length,11);
    return Response.json({status:"mismatch",size:[332,412,170],overall:[332,412,170],deviation:12,edges:[],details:[]});
  });
  function ModelPane(){return null;}
  const {ProjectPane}=load("cad-editor/project-pane.tsx",{
    react:hooks.react,"react/jsx-runtime":require("react/jsx-runtime"),"./project-pane.module.css":{default:{}},
    "lucide-react":require("lucide-react"),"@/components/button/button":{Button:"button"},
    "./save-name-button":{SaveNameButton:()=>null},"./live-build":{LiveBuildToggle:()=>null},
    "../preview/preview-file-store":lib,"../preview/cad/model-pane":{ModelPane},
    "@/lib/cad/geometry-cache":require("../src/lib/cad/geometry-cache.ts"),"@/lib/cad/sketch":{planes:[]},
    "@/lib/cad/technical":{projections:()=>({min:[0,0,0],max:[332,412,170]})},
    "@/lib/cad/cad-program":require("../src/lib/cad/cad-program/index.ts"),
    "@/lib/cad/mscad":{...require("../src/lib/cad/mscad/index.ts"),serialize:()=>"{}",sideCutCandidate:()=>undefined,
      async buildProject(doc,signal,cache,repair,emit){
        const items=parts.slice(broken?1:0).map(part=>({part,solid:{bounds:[0,0,0,332,412,170]}}));
        items.forEach(emit);
        const error=Object.assign(Error("INVALID_SUPPORT"),{diagnostic:{step:8}});
        return {items,cache,warnings:[],preview:broken?{part:parts[0],solid:{},step:7}:undefined,issues:broken?[{part:parts[0],error,status:"failed"}]:unverified?[{part:parts[0],status:"failed",error:Error("manual"),assembly:{code:"UNVERIFIED_FIT"}}]:[]};
      }}
  });
  function render(){hooks.reset();return ProjectPane({path,history,storeId,hidden:false});}
  async function check(){
    render();
    for(const effect of hooks.effects)effect();
    await new Promise(resolve=>setImmediate(resolve));
    const node=render(),view=node.props.children.find(child=>child?.type===ModelPane).props;
    assert.equal(view.project.items.length,11);
    assert.equal(view.exportBlocked,true);
    assert.equal(view.thumbnail,undefined);
    const html=require("react-dom/server").renderToStaticMarkup(node);
    assert.match(html,/<button[^>]*disabled=""[^>]*>Áp dụng bản đã sửa/);
    return html;
  }
  const partial=await check();
  assert.match(partial,/10\/11.*Chỉ xem đến bước 7/);
  assert.doesNotMatch(partial,/Giữ nháp và chỉnh sửa/);
  broken=false;
  unverified=true;
  assert.match(await check(),/Có thể lưu nháp .mscad/);
  unverified=false;
  assert.match(await check(),/332 × 412 × 170.*11\/11.*Chưa đạt kích thước.*Giữ nháp và chỉnh sửa/);
});

test("editing keeps the same 3D model through chat, build and stop until a new version is applied",async()=>{
  const react=require("react"),{renderToStaticMarkup}=require("react-dom/server");
  const storeId=crypto.randomUUID(),path=lib.cadDraftPath(storeId,crypto.randomUUID());
  const history={past:[],future:[],current:{name:"Đèn",parts:[{id:crypto.randomUUID(),name:"Thân đèn",folder:"",xyz:[0,0,0]}]}};
  lib.openCadFile(storeId,{path,name:"Đèn.mscad",project:history,sessionRevision:crypto.randomUUID()});
  const views=[],hooks=paneHooks();
  const imports={react,"react/jsx-runtime":require("react/jsx-runtime"),
    "lucide-react":require("lucide-react"),"./save-name-button":{SaveNameButton:()=>null},
    "../preview/preview-file-store":lib,"./project-pane.module.css":{default:{editStatus:"editStatus"}},
    "@/lib/cad/sketch":{planes:[]},
    "@/lib/cad/mscad":{...require("../src/lib/cad/mscad/index.ts"),serialize:()=>"{}",buildProject:async(doc,signal,cache,repair,emit)=>{
      const items=doc.parts.map(part=>({part,solid:{packet:{}}}));
      items.forEach(emit);
      return {items,issues:[],cache,warnings:[]};
    }},
    "@/lib/cad/geometry-cache":require("../src/lib/cad/geometry-cache.ts"),
    "@/components/button/button":{Button:"button"},"@/components/spinner/spinner":{Spinner:() => null},
    "../chat/use-chat":{useChat:()=>({})},"../preview/cad/model-pane":{ModelPane:({project,historyTools,cadTools})=>{
      views.push(project);
      return react.createElement(react.Fragment,null,historyTools,cadTools,react.createElement("canvas",{"aria-label":project?.items[0]?.part.name??"Trống"}));
    }}};
  imports["./live-build"]=load("cad-editor/live-build.tsx",{...imports,zustand:require("zustand")});
  imports["./ai-cad-pane"]=load("cad-editor/ai-cad-pane.tsx",imports);
  // Run the project build effect before rendering the viewer and the real AI pane.
  const sheetHooks=paneHooks();
  const {TechnicalSheet}=load("cad-editor/technical-sheet.tsx",{
    ...imports,react:{...sheetHooks.react,useMemo:fn=>fn()},
    "../preview/cad/model-pane":{useAppearance:fn=>fn({background:"dark"})},
    "../preview/cad/model-pane.module.css":{default:{backdrop:"backdrop"}},
    "./use-drawing":{middle:()=>30,useDrawing:()=>({min:[0,0,0],max:[68,68,60]})},
    "@/lib/cad/technical":{pageFor:()=>({lines:[],texts:[]})},
    "./save-name-button":{SaveNameButton:({label})=>react.createElement("button",null,label)}
  });
  imports["./technical-sheet"]={TechnicalSheet};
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
    assert.doesNotMatch(html,/Xem từng chi tiết/);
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
  function button(node,label){
    if(!node?.props)return;
    if(node.type==="button" && (node.props["aria-label"]??node.props.children)===label)return node;
    for(const child of react.Children.toArray(node.props.children)){
      const match=button(child,label);
      if(match)return match;
    }
  }
  const modelTools=history=>pane({history}).props.children.find(n=>n?.props?.cadTools).props.cadTools;
  button(modelTools(next),"Thêm công cụ").props.onClick();
  const drawingToolbar=modelTools(next).props;
  const click={target:{closest:selector=>selector==="button:not([aria-expanded])"}};
  drawingToolbar.onClickCapture?.(click);
  const drawingButton=button(modelTools(next),"Bản vẽ");
  assert.ok(drawingButton,"the drawing command must stay mounted until its click runs");
  assert.equal(drawingButton.props.disabled,false);
  drawingButton.props.onClick();
  drawingToolbar.onClick?.(click);
  assert.ok(!hooks.states.includes("Thêm công cụ"));
  function sheet(){
    sheetHooks.reset();
    const children=pane({history:next}).props.children;
    assert.ok(!children.some(n=>n?.props?.cadTools),"no 3D toolbar above the sheet");
    return TechnicalSheet(children.find(child=>child?.type===TechnicalSheet).props);
  }
  const paper=()=>renderToStaticMarkup(sheet());
  assert.match(paper(),/Hoàn tác.*Về 3D.*Khung tên.*Mặt cắt.*PDF.*DXF A4.*data-background="dark".*Bản vẽ kỹ thuật A4/);
  assert.doesNotMatch(paper(),/Lắp ráp|AI CAD|Tạo khối|Xóa chi tiết|Người vẽ/);
  button(sheet(),"Khung tên").props.onClick();
  assert.match(paper(),/Tên bản vẽ.*Người vẽ.*Số bản vẽ/);
  button(sheet(),"Mặt cắt").props.onClick();
  assert.match(paper(),/Mặt cắt Z.*value="30".*Cắt giữa.*Kích thước bao/);
  button(sheet(),"Phóng to").props.onClick();
  assert.match(paper(),/125%/);
  button(sheet(),"Vừa khung").props.onClick();
  assert.match(paper(),/100%/);
  button(sheet(),"Về 3D").props.onClick();
  assert.match(render({history:next}),/Tạo khối.*canvas aria-label="Hộp đèn"/);
  const blank={...history,current:{name:"Mới",parts:[]}};
  await build(blank);
  const toolbar=()=>modelTools(blank);
  const controls=()=>renderToStaticMarkup(toolbar());
  const open=label=>button(toolbar(),label).props.onClick();
  for(const label of ["Sketch","Tạo khối","Lắp ráp","Thêm công cụ"])assert.ok(controls().includes(label));
  assert.doesNotMatch(controls(),/AI CAD|cad-request/);
  assert.doesNotMatch(controls(),/Bản vẽ/);
  assert.doesNotMatch(controls(),/\+ Sketch|\+ Chi tiết|<summary/);
  open("Sketch");
  assert.match(controls(),/Mặt phẳng.*Dời mặt phẳng.*\+ Sketch/);
  open("Tạo khối");
  assert.match(controls(),/\+ Chi tiết/);
  assert.doesNotMatch(controls(),/\+ Sketch|Xóa chi tiết/);
  assert.match(render({history:next}),/Dựng 3D.*Hộp đèn.*Xóa chi tiết/);
  open("Thêm công cụ");
  assert.match(controls(),/Lắp ráp.*Bản vẽ.*Xem từng chi tiết/);
  assert.doesNotMatch(controls(),/AI CAD|Tham số dự án/);
  const parametric={...blank,current:{...blank.current,parameters:{width:42}}};
  button(modelTools(parametric),"Tham số dự án").props.onClick();
  const parameters=render({history:parametric});
  assert.match(parameters,/Tham số dự án.*name="width".*Đổi tham số/);
  assert.doesNotMatch(parameters,/textarea|Gửi AI và vẽ/);
  toolbar().props.onKeyDown({key:"Escape",stopPropagation(){}});
  assert.doesNotMatch(controls(),/aria-expanded="true"|Xem từng chi tiết/);
  const empty=render({history:blank,draft});
  assert.match(empty,/<canvas aria-label="Trống"/);
  assert.match(empty,/editStatus/);
  assert.doesNotMatch(empty,/AI CAD · Chi tiết mới|textarea/);
  const workspace=()=>pane({history:blank,draft}).props.children;
  const viewport=()=>workspace().find(node=>node?.type===imports["../preview/cad/model-pane"].ModelPane).props;
  const ai=workspace().find(node=>node?.type===imports["./ai-cad-pane"].AiCadPane);
  const original=viewport().project;
  assert.ok(viewport().cadTools);
  const live=new imports["@/lib/cad/geometry-cache"].ProjectStream(2);
  live.append({part:history.current.parts[0]});
  ai.props.onPreview(live);
  assert.equal(viewport().project,live);
  assert.ok(!viewport().cadTools && !viewport().historyTools,"live preview must not expose editing commands");
  assert.equal(viewport().thumbnail,undefined);
  assert.equal(viewport().exportBlocked,true);
  assert.match(render({history:blank,draft}),/canvas aria-label="Thân đèn"/);
  ai.props.onPreview(undefined);
  assert.equal(viewport().project,original);
  assert.ok(viewport().cadTools && viewport().historyTools);
  lib.clearChatPreview(storeId);
});

test("four-view review reads only photos belonging to the drawing and marks missing and excess pixels",async t=>{
  const api=load("cad-editor/view-comparison.ts",{"@/lib/cad/ai-cad":require("../src/lib/cad/ai-cad.ts"),zod:require("zod")});
  const key=crypto.randomUUID(),other=crypto.randomUUID();
  const turn=(token,angles)=>[{role:"user",content:"Draw",attachments:angles.map(a=>({id:String(a),name:"goc"+a+".png",mime:"image/png"}))},
    {role:"assistant",content:"CAD_"+token+"\n{}"}];
  const angles=[20,110,200,300],messages=[...turn(key,angles),...turn(other,[1,2,3,4])];
  const calls=[],tiles=[];
  const ctx={fillRect(){},drawImage(){},getImageData:()=>({data:new Uint8Array(128*128*4)}),
    createImageData:()=>({data:new Uint8Array(128*128*4)}),putImageData:tile=>tiles.push(tile.data)};
  const prior=[global.document,global.createImageBitmap];
  t.after(()=>{[global.document,global.createImageBitmap]=prior;});
  global.document={createElement:()=>({getContext:()=>ctx,toDataURL:()=>"data:image/webp;base64,test"})};
  global.createImageBitmap=async()=>({width:1000,height:800,close(){}});
  t.mock.method(global,"fetch",async url=>{calls.push(url);return new Response("photo");});
  const signal=new AbortController().signal;
  assert.equal(await api.referenceViews("chat",turn(key,[1,2,3]),[key],signal),undefined);
  const photos=await api.referenceViews("chat",messages,[key],signal);
  assert.deepEqual(calls,angles.map(a=>"/api/attachments/chat/"+a+".png"));
  assert.deepEqual(photos.map(p=>p.azimuth),angles);
  assert.equal(atob(photos[0].rgb).length,128*128*3);
  assert.equal(api.overlaySheet({overlays:angles.map(()=>btoa("\x01\x02"+"\0".repeat(128*128-2)))}),"test");
  assert.equal(tiles.length,4);
  assert.deepEqual([...tiles[0].slice(0,8)],[230,80,32,255,30,116,214,255]);
});
test("AI CAD reserves each repair before sending, rejects late answers and never retries on reopen",async t=>{
  t.after(()=>localStorage.removeItem("mscad-photo-review"));
  // Run the pane's draft callback with real project validation, build loop and session client.
  const cad=require("../src/lib/cad/mscad/index.ts"), ai=require("../src/lib/cad/ai-cad.ts");
  const session=load("preview/cad/cad-session.ts",{"../preview-file-store":lib,"@/lib/cad/mscad":cad});
  for(const scenario of ["mismatch","still-invalid","null","empty","truncated","invalid-json","log-failure","repair-photo-correct","repair-photo-cancel","switch","cancel","revision","offline","conflict","wrong-token","foreign","reopen",
    "photo-off","photo-ok","photo-switch","photo-cancel","photo-correct","photo-worse","photo-fail","photo-revision","photo-chat","photo-close"]){
    const registered=scenario==="photo-correct" || scenario==="photo-worse";
    const photo=scenario.startsWith("photo-");
    const repairPhoto=scenario.startsWith("repair-photo-");
    if(scenario==="photo-off")localStorage.removeItem("mscad-photo-review");
    else localStorage.setItem("mscad-photo-review","on");
    const id=crypto.randomUUID(),token=crypto.randomUUID(),key=lib.cadDraftPath(id,token);
    const history=cad.start({name:"QA",parts:[]}),view=lib.previewStoreFor(id);
    const part={id:crypto.randomUUID(),name:"Rim",folder:"",xyz:[0,0,0],yaw:0,color:"#224466",
      shape:{kind:"box",length:20,width:20,height:10},features:[{kind:"fillet",axis:0,count:2,value:9}]};
    const doc={name:"QA",parts:[part]};
    lib.openCadDraft(id,token,{command:{op:"program"},request:"Rim"},history);
    lib.updateCadFile(id,key,{sessionRevision:crypto.randomUUID()});
    if(scenario==="reopen")lib.recordCadTurn(id,token,{path:key,repairAttempts:1});
    let sends=0,stops=0,applied=0,proposal;
    const state={id,messages:[]},reserved=[],writes=[],traces=[],events=[];
    const fetch=t.mock.method(global,"fetch",async (url,init)=>{
      const body=JSON.parse(init.body);
      if(url==="/api/cad/build-project"){
        const code=!photo && !(scenario==="mismatch" && sends) && !(repairPhoto && sends>=1) && ["INVALID_RADIUS","NO_MATCHING_EDGE","FILLET_FAILED"][sends];
        return require("./cad-frames.cjs")([{index:0,error:code?{code,step:1}:undefined}]);
      }
      if(url==="/api/cad/dimensions"){
        assert.deepEqual(body.parts[0].bounds,[0,0,0,20,20,10]);
        return Response.json({status:scenario==="mismatch"?"mismatch":"built",size:[20,20,10],overall:[20,20,10],deviation:0,edges:[],details:[]});
      }
      const {op,revision}=body;
      if(op==="compile"){
        if(!sends)assert.equal(view.getState().cadBuild?.token,token);
        if((photo || repairPhoto) && sends){
          assert.equal(revision,view.getState().files[0].sessionRevision);
          assert.equal(body.command.parts[0].id,part.id);
          const current=proposal?.doc?.parts?.[0]??part;
          return Response.json({doc:{...doc,parts:[{...current,color:"#112233"}]},focus:part.id,changed:1});
        }
        return Response.json({doc,focus:part.id,changed:1,expected:scenario==="mismatch"?[10,20,10]:undefined});
      }
      if(op==="trace"){
        traces.push(body);
        if(scenario==="log-failure")return new Response(null,{status:500});
        return Response.json({recorded:body.attempt});
      }
      if(op==="coordinate"){
        if(scenario==="conflict")return new Response(null,{status:409});
        const {kind,attempt}=body.event;
        events.push(kind);
        if(kind==="repair"){
          assert.equal(body.event.singlePass,true);
          assert.equal(body.event.failures,1);
          assert.equal(body.event.diagnostic.partId,part.id);
          reserved.push({...body,attempt});
        }
        return Response.json({revision,token:body.token,action:kind,attempt,limit:kind==="picture"?2:1});
      }
      writes.push(op);
      if(events.at(-1)==="stop")assert.equal(body.run,undefined); // Recover the saved checkpoint separately.
      else if(reserved.length || events.includes("picture"))assert.equal(body.run,token);
      if(op==="stage")proposal=body.proposal;
      return Response.json({revision:crypto.randomUUID(),pending:op==="stage"?proposal:null,history});
    });
    const send=async prompt=>{
      sends++;
      const inPicture=events.at(-1)==="picture";
      assert.equal(view.getState().cadBuild?.token,token);
      assert.match(view.getState().cadBuild?.progress,inPicture?/xem ảnh bản vẽ [12]\/2/:/tự sửa bản vẽ lần 1\/1/);
      if(inPicture){
        const picSends=events.filter(e=>e==="picture").length;
        assert.equal(writes.at(-1),"stage");
        assert.equal(proposal.token,token);
        assert.ok(prompt.includes(part.id));
        if(picSends===2)assert.ok(prompt.includes("#112233"));
        if(scenario==="photo-correct"){
          renderPane();
          assert.deepEqual(preview.items.map(item=>item.part.color),[picSends===1?part.color:"#112233"]);
        }
        if(scenario==="photo-switch"){view.getState().setActive("other");view.getState().setActive(key);}
        if(scenario==="photo-cancel" || scenario==="repair-photo-cancel")clickStop("AI đang xem ảnh bản vẽ 1/2…");
        if(scenario==="photo-chat")state.id=crypto.randomUUID();
        if(scenario==="photo-close")view.getState().closeFile(key);
        if(scenario==="photo-revision")lib.updateCadFile(id,key,{sessionRevision:crypto.randomUUID()});
        if(scenario==="photo-fail")throw new TypeError("offline");
        const marker=/CAD_[a-f0-9-]{36}/.exec(prompt)[0];
        const correction={op:"program",parts:[{id:part.id,color:"#112233"}]};
        if(registered)assert.match(prompt,/MSCAD silhouette overlay/);
        state.messages.push({role:"assistant",content:(registered || scenario==="repair-photo-correct") && picSends===1?marker+"\n"+JSON.stringify(correction):"OK"});
        return true;
      }
      if(scenario==="cancel"){
        state.streaming=true;
        state.messages.push({role:"user",content:prompt},{role:"assistant",content:""});
        clickStop("Đang tự sửa bản vẽ lần 1/1…");
      }
      if(scenario==="switch"){view.getState().setActive("other");view.getState().setActive(key);}
      if(scenario==="revision")lib.updateCadFile(id,key,{sessionRevision:crypto.randomUUID()});
      if(scenario==="offline"){state.error="Failed to fetch";return true;}
      const marker=scenario==="wrong-token"?crypto.randomUUID():/CAD_([a-f0-9-]{36})/.exec(prompt)[1];
      const patch={op:"repair",partId:scenario==="foreign"?crypto.randomUUID():part.id,step:1,feature:{value:9-sends}};
      assert.match(prompt,/"originalCommand":\{"op":"program"/);
      const raw={empty:"",truncated:'{"op":"repair","feature":{}',"invalid-json":'{"op":}'}[scenario]??JSON.stringify(patch);
      state.messages.push({role:"assistant",content:scenario==="null"?"null":"CAD_"+marker+"\n"+raw});
      return true;
    };
    const hooks=paneHooks();
    let live=scenario==="photo-correct",preview,clearPreview;
    const pane=load("cad-editor/ai-cad-pane.tsx",{
      "./live-build":{useLiveBuild:()=>live,LiveBuildToggle:"label"},
      "@/lib/cad/geometry-cache":require("../src/lib/cad/geometry-cache.ts"),
      react:hooks.react,"react/jsx-runtime":require("react/jsx-runtime"),"./project-pane.module.css":{default:{editStatus:"editStatus"}},
      "@/components/button/button":{Button:"button"},"@/components/spinner/spinner":{Spinner:()=>null},
      zod:require("zod"),"@/lib/cad/mscad":cad,"@/lib/cad/ai-cad":ai,
      "@/lib/cad/cad-program":require("../src/lib/cad/cad-program/index.ts"),
      "@/lib/cad/technical":{projections:()=>({min:[0,0,0],max:[20,20,10]})},
      "./drawing-thumbnail":{reviewShot:async()=>"image"},
      "./view-comparison":{
        referenceViews:async()=>registered?[1,2,3,4]:undefined,
        compareViews:async(_doc,photos,_signal,previous)=>{
          assert.equal(photos.length,4);
          if(previous)assert.equal(previous.mean,0.8);
          const mean=previous?(scenario==="photo-worse"?0.7:0.9):0.8;
          return {mean,improved:mean>=0.8,views:photos.map(()=>({iou:mean}))};
        },
        overlaySheet:()=>"image",scores:result=>String(result.mean)
      },
      "@/lib/http":{http:{request:async()=>Response.json({id:"image",mime:"image/webp"})}},
      "@/lib/cad/spacesift":{spaceMode:()=>"off"},"../preview/cad/cad-session":session,
      "../preview/preview-file-store":lib,"../chat/use-chat":{useChat:()=>({send,stop(){stops++;}})},
      "../chat/chat-store":{useChatStore:{getState:()=>state}}
    });
    function renderPane(){
      hooks.reset();
      const element=pane.AiCadPane({path:key,storeId:id,history,onPreview:value=>{preview=value;},draft:lib.activeCad(id).cadDraft,cache:{current:new Map()},applied(){applied++;}});
      clearPreview?.();
      clearPreview=hooks.effects[0]();
      return element;
    }
    function clickStop(label){
      if(scenario==="photo-cancel"){
        live=true;
        const status=renderPane();
        assert.equal(preview.items[0].part.id,part.id);
        assert.equal(status.props.className,"editStatus");
        live=false;
      }
      const status=renderPane();
      assert.equal(preview,undefined);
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
      assert.equal(view.getState().cadBuild,undefined,scenario);
    }
    await start();
    if(scenario==="cancel" || scenario==="photo-cancel" || scenario==="repair-photo-cancel")assert.equal(events.at(-1),"stop");
    if(scenario==="photo-correct")assert.deepEqual(events,["picture","picture"]);
    if(repairPhoto){
      fetch.mock.restore();
      const cancelled=scenario==="repair-photo-cancel";
      assert.deepEqual(events,cancelled?["repair","picture","stop"]:["repair","picture","picture"],scenario);
      assert.deepEqual(writes,cancelled?["stage"]:["stage","stage","apply"],scenario);
      assert.equal(applied,cancelled?0:1);
      assert.equal(proposal.doc.parts[0].features[0].value,8);
      assert.equal(proposal.doc.parts[0].color,cancelled?part.color:"#112233");
      assert.equal(view.getState().turns[token].repairAttempts,1);
      assert.equal(view.getState().turns[token].looked,true);
      assert.equal(view.getState().turns[token].stopped,cancelled?"cancel":undefined);
      continue;
    }
    if(scenario==="photo-off"){
      // Without the opt-in a good build is saved with no second AI pass.
      assert.equal(sends,0);
      assert.deepEqual(events,[]);
      assert.deepEqual(writes,["stage","apply"]);
      assert.equal(applied,1);
      fetch.mock.restore();
      continue;
    }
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
      if(registered)assert.match(turn.text,scenario==="photo-worse"?/0\.8 → 0\.7 .*80\.0%/:/0\.8 → 0\.9 .*90\.0%/);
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
    if(scenario==="mismatch"){
      assert.deepEqual(writes,["stage"]);
      assert.equal(proposal.incomplete,true);
      assert.equal(proposal.doc.parts[0].features[0].value,8);
      assert.deepEqual(proposal.expected,[10,20,10]);
      assert.match(view.getState().turns[proposal.token].text,/1\/1.*Đo được/);
      assert.deepEqual(traces.map(t=>t.frame.result.status),["failed","mismatch"]);
      continue;
    }
    assert.equal(sends,["reopen","conflict"].includes(scenario)?0:1,scenario);
    assert.equal(traces.length,scenario==="still-invalid"?2:scenario==="reopen"?0:1);
    assert.ok(traces.every((b,i)=>b.token===token && b.attempt===i && b.chat===id && b.project===token));
    if(scenario==="still-invalid"){
      assert.deepEqual(events,["repair"]);
      assert.deepEqual(traces.map(b=>b.frame.result.issues[0]?.code),["INVALID_RADIUS","NO_MATCHING_EDGE"]);
      assert.deepEqual(traces.map(b=>b.frame.changes),[[],[part.id]]);
    }
    assert.equal(reserved.length,sends);
    assert.ok(reserved.every((b,i)=>b.token===token && b.attempt===i+1 && b.chat===id && b.project===token));
    assert.equal(stops,scenario==="cancel"?1:0);
    if(["revision","switch","cancel","conflict"].includes(scenario)){
      assert.deepEqual(writes,[],scenario);
      assert.equal(applied,0);
    }else{
      assert.deepEqual(writes,["stage"],scenario);
      assert.equal(proposal.incomplete,true);
      assert.deepEqual(proposal.doc,doc);
      const error={offline:/Mất kết nối/,empty:/trống/,truncated:/chưa đầy đủ/,"invalid-json":/sai định dạng/}[scenario];
      if(error)assert.match(Object.values(view.getState().turns).find(turn=>turn.failed)?.text,error);
    }
  }
});

test("CAD deletion waits for confirmation, closes all copies and blocks old chat replies", async t => {
  const session = {};
  const code = fs.readFileSync(path.join(__dirname, "../src/components/features/preview/cad/cad-session.ts"), "utf8");
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  new Function("exports", "require", js.outputText)(session, name => name === "../preview-file-store" ? lib : {});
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

test("MSCAD toolbar keeps action buttons outside and groups display + MSCAD settings inside the settings popover", t => {
  const react = require("react"), { renderToStaticMarkup } = require("react-dom/server");
  const spacesift = require("../src/lib/cad/spacesift.ts");
  t.after(() => {
    localStorage.removeItem("mscad-spacesift");
    localStorage.removeItem("mscad-live-build");
  });
  spacesift.saveSpaceMode("manual");
  const { renderModelToolbar } = load("preview/cad/model-toolbar.tsx", {
    react, "react/jsx-runtime": require("react/jsx-runtime"), "lucide-react": require("lucide-react"),
    "./model-pane.module.css": { default: { pillGroup: "pill-group", toolMenu: "tool-menu", settingsBtn: "settings-btn" } },
    "@/text/preview": { previewText: { model: { fit: "Vừa khung", top: "Trên", front: "Trước", right: "Phải", measure: "Đo", measureTitle: "Đo", edgesTitle: "Cạnh", keepSharpTitle: "Giữ nét", reload: "Tải lại" } } },
  });
  const { MscadSettings } = load("cad-editor/mscad-settings.tsx", {
    react, "react/jsx-runtime": require("react/jsx-runtime"),
    "@/lib/cad/spacesift": spacesift,
    "./live-build": { useLiveBuild: () => true },
    "../preview/cad/model-pane.module.css": { default: {} },
  });
  const html = renderToStaticMarkup(renderModelToolbar({
    state: { status: "ready", parts: 3, size: [10, 10, 10], unit: "mm", brep: true },
    loadingProject: false, emptyProject: false, hasFallback: false, exploded: false,
    mode: "Studio", background: "auto", edges: true, keepSharp: false, measureMode: false, tool: null,
    cadTools: react.createElement("div"),
    cadSettings: react.createElement(MscadSettings),
    onSetView() {}, onChangeMode() {}, onChangeBackground() {}, onOpenOrientation() {},
    onToggleEdges() {}, onToggleSharp() {}, onToggleMeasure() {}, onChangeTool() {}, onReload() {},
  }));
  const [barHtml, popoverHtml] = html.split('popover="auto"');
  assert.ok(popoverHtml, "settings popover is rendered");
  assert.match(barHtml, /Đo/);
  assert.match(barHtml, /Cắt/);
  assert.match(barHtml, /Tách/);
  assert.match(barHtml, /aria-label="Cài đặt hiển thị &amp; MSCAD"/);
  assert.doesNotMatch(barHtml, /Chế độ hiển thị/);
  assert.doesNotMatch(barHtml, /Đường viền cạnh/);
  assert.doesNotMatch(barHtml, /Giữ nét khi xoay/);
  assert.match(popoverHtml, /Hiển thị/);
  assert.match(popoverHtml, /Chế độ hiển thị/);
  assert.match(popoverHtml, /Nền mô hình/);
  assert.match(popoverHtml, /Đường viền cạnh/);
  assert.match(popoverHtml, /Giữ nét khi xoay/);
  assert.match(popoverHtml, /MSCAD/);
  assert.match(popoverHtml, /SpaceSift/);
  assert.match(popoverHtml, /option value="manual" selected=""/);
  assert.match(popoverHtml, /Xem từng chi tiết/);
  assert.match(popoverHtml, /Tải lại mô hình/);
});
