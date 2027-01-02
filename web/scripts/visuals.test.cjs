const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../src/components/markdown-view/visuals.ts"), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const lib = {};
const purifier = {};
new Function("exports", "require", outputText)(lib, () => ({ default: purifier }));

test("SVG export dimensions preserve aspect ratio and reject invalid boxes", () => {
  assert.deepEqual(lib.dimensions("0 0 80 40"), [2000, 1000]);
  assert.deepEqual(lib.dimensions("-1,0,1,2"), [1000, 2000]);
  for (const box of ["", "0 0 NaN 5", "0 0 1 -1", "0 0 1 0", "0 0 1 Infinity"]) {
    assert.throws(() => lib.dimensions(box), /Invalid viewBox/);
  }
});

test("local SVG sanitization shares results, evicts old drawings and retries failures", async () => {
  let calls = 0;
  purifier.sanitize = (body, options) => {
    calls++;
    assert.ok(!options.ALLOWED_TAGS.includes("script"));
    assert.ok(options.FORBID_ATTR.includes("href"));
    if (calls === 1) return { childElementCount: 0 };
    const local = { value: "url(#arrow)" };
    const external = { value: "url(https://example.org)" };
    return { childElementCount: 1, firstElementChild: {
      localName: "svg", children: [], attributes: [external, local],
      getAttribute: () => "0 0 100 50", setAttribute() {}, querySelector: () => null,
      removeAttributeNode(attr) { assert.equal(attr, external); this.attributes.splice(this.attributes.indexOf(attr), 1); },
      get outerHTML() { assert.deepEqual(this.attributes, [local]); return body; },
    } };
  };
  await assert.rejects(lib.loadVisual("ạ".repeat(100000)), /too large/);
  await assert.rejects(lib.loadVisual("A"), /Invalid SVG/);
  const drawing = lib.loadVisual("A");
  assert.equal(lib.loadVisual("A"), drawing);
  assert.equal((await drawing).svg, "A");
  assert.equal(lib.loadVisual("A"), drawing);
  for (let i = 0; i < 12; i++) await lib.loadVisual(String(i));
  await lib.loadVisual("A");
  assert.equal(calls, 15);
});

test("canvas passes slider values to the drawing body and emits a bitmap", () => {
  for (const t of [0, 0.5, 1]) {
    const rectangles = [];
    const ctx = { fillRect(...args) { rectangles.push([this.fillStyle, ...args]); } };
    const bitmap = {};
    let result;
    class OffscreenCanvas {
      getContext(type) { assert.equal(type, "2d"); return ctx; }
      transferToImageBitmap() { return bitmap; }
    }
    const program = lib.drawingProgram("// canvas\nctx.fillRect(t*width, height/2, 5, 5);", t);
    new Function("OffscreenCanvas", "postMessage", program)(OffscreenCanvas, value => { result = value; });
    assert.equal(result, bitmap);
    assert.deepEqual(rectangles, [["white",0,0,1200,720],["black",t*1200,360,5,5]]);
  }
});

test("closedFencedBlocks distinguishes completed and still-streaming visual and mermaid fences", () => {
  const streamingOne = "Intro\n```mutis-visual\n<svg viewBox='0 0 10 10'>";
  assert.deepEqual(lib.closedVisualBlocks(streamingOne), [false]);

  const finishedOne = `${streamingOne}\n</svg>\n\`\`\`\nMore text streaming...`;
  assert.deepEqual(lib.closedVisualBlocks(finishedOne), [true]);

  const mixed = [
    "```ts",
    "const x = 1;",
    "```",
    "```mutis-visual",
    "<svg viewBox='0 0 10 10'></svg>",
    "```",
    "```mermaid",
    "flowchart TD",
    "  A --> B",
    "```",
    "```mermaid",
    "sequenceDiagram",
    "  Alice->>Bob: Hi",
  ].join("\n");
  assert.deepEqual(lib.closedVisualBlocks(mixed), [true]);
  assert.deepEqual(lib.closedFencedBlocks(mixed, "mermaid"), [true, false]);
});
