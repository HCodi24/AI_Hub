const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const root = path.join(__dirname, "../src");

test("screens use shared controls instead of private native implementations", () => {
  const owners = {
    button: ["button/button"], input: ["input/input", "button/switch"],
    textarea: ["input/input"], select: ["select/select"], dialog: ["surface/surface"],
  };
  const errors = [];
  for (const entry of fs.readdirSync(root, {recursive:true})) {
    const file = entry.replaceAll("\\", "/");
    if (!/\.[jt]sx$/.test(file) || file.includes("__mutis-demo/")) continue;
    const source = fs.readFileSync(path.join(root, entry), "utf8");
    if (!/<(button|input|textarea|select|dialog)\b/.test(source)) continue;
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const name = node.tagName.getText(tree);
        if (Object.hasOwn(owners,name) && !owners[name].some(owner => file === "components/"+owner+".tsx"))
          errors.push(file+" <"+name+">");
      }
      ts.forEachChild(node,visit);
    }
    visit(tree);
  }
  assert.deepEqual(errors, []);
});

function load(file) {
  const source = fs.readFileSync(path.join(root, "components", file+".tsx"), "utf8");
  const {outputText} = ts.transpileModule(source, {compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX
  }});
  const exports = {};
  const imports = {
    "@/lib/utils": {cn:(...names)=>names.filter(Boolean).join(" ")},
    "./button.module.css": {default:{}}, "./select.module.css": {default:{dropdown:"shared-picker"}}
  };
  new Function("exports","require",outputText)(exports, id=>imports[id]??require(id));
  return exports;
}

test("shared controls preserve form values, native tags, submit behavior and refs", () => {
  const {Input,Textarea} = load("input/input");
  const {Dropdown,Select} = load("select/select");
  const {Button} = load("button/button");
  const {Card,Toolbar,DialogSurface} = load("surface/surface");
  const h = React.createElement;
  const html = renderToStaticMarkup(h(DialogSurface,{open:true},
    h(Card,{as:"form"},h(Input,{type:"file",name:"step",accept:".step"}),
      h(Textarea,{name:"note",defaultValue:"CAD"}),
      h(Select,{label:"Mode",defaultValue:"b"},h("option",{value:"b"},"Studio")),
      h(Toolbar,null,h(Button,{variant:"plain",type:"submit"},"Save"),h(Button,null,"Cancel")))));
  assert.match(html, /<dialog .*<form .*<input [^>]*accept="\.step"/);
  assert.match(html, /<textarea name="note">CAD<\/textarea>/);
  assert.match(html, /<select class="shared-picker"><option value="b" selected="">Studio/);
  assert.match(html, /<button type="submit">Save<\/button><button type="button"/);
  assert.doesNotMatch(renderToStaticMarkup(h(Dropdown,{multiple:true})),/shared-picker/);
  const ref = React.createRef(), onChange = () => {};
  for (const component of [Input,Textarea,Dropdown,Button,DialogSurface,Toolbar,Card]) {
    const node = component({ref,onChange});
    assert.equal(node.props.ref,ref);
    assert.equal(node.props.onChange,onChange);
  }
});
