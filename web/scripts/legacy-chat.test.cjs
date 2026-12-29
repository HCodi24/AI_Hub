const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const ts=require("typescript");

test("legacy chat replaces the URL and keeps query and fragment",()=>{
  const source=fs.readFileSync(path.join(__dirname,"../src/pages/chat/index.page.tsx"),"utf8");
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
  for(const suffix of ["chat","chat/","chat/index.html"]){
    const location={href:"http://localhost:7878/app/"+suffix+"?q=a%20b#turn",replace:url=>location.next=url};
    const page={};
    new Function("exports","window","require",js.outputText)(page,{location},name=>({
      react:{useEffect:fn=>fn()},"react/jsx-runtime":require("react/jsx-runtime"),
      "next/link":{default:"a"},"@/routes/routes":{routes:{home:"/"}}
    })[name]);
    page.default();
    assert.equal(location.next,"http://localhost:7878/app/?q=a%20b#turn");
  }
});
