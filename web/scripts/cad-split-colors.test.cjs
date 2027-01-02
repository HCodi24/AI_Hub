const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { previewText } = require("../src/text/preview.ts");

function load(file, imports) {
  const source = fs.readFileSync(path.join(__dirname, "../src/components/features", file), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, name => imports[name] ?? {});
  return exports;
}
test("split colors runs one session action without chat and reports skipped parts", async () => {
  const parts = [{ color: "#abcdef" }, { color: "#ABCDEF" }];
  const calls = [], messages = [];
  let running = false;
  const { SplitColorsButton } = load("cad-editor/split-colors-button.tsx", {
    "react/jsx-runtime": require("react/jsx-runtime"),
    react: { useRef: current => ({ current }), useState: value => [value, () => {}] },
    "@/text/preview": { previewText },
    "@/components/toast/toast": { notify: message => messages.push(message) },
    "../chat/chat-store": { useChatStore: () => false },
    "../chat/card-store": { useCardStore: () => running },
    "../preview/cad/cad-session": { cadAction: async (...args) => {
      calls.push(args);
      return { split: { count: 1, skipped: ["Thân – đã tách màu"] } };
    } },
  });
  const buttons = (building = false, picks = []) => SplitColorsButton({ storeId: null, path: "drawing", parts, building, picks }).props.children;
  const button = building => buttons(building)[0].props;
  assert.equal(buttons()[1].props.title, "Bấm vào bộ phận cần tách trước (giữ Ctrl để chọn nhiều)");
  assert.equal(button().title, previewText.needTwoColors);
  parts[1].color = "#ffffff";
  assert.equal(button(true).disabled, true);
  running = true;
  assert.equal(button().disabled, true);
  running = false;
  const { disabled, onClick } = button();
  assert.equal(disabled, false);
  await Promise.all([onClick({ detail: 1 }), onClick({ detail: 1 })]);
  await onClick({ detail: 2 });
  assert.deepEqual(calls, [[null, "drawing", { op: "splitcolors" }]]);
  const picks = [{ part: "arm", point: [3, 2, 1] }, { part: "arm", point: [-3, 2, 1] }];
  assert.equal(buttons(true, picks)[1].props.disabled, true);
  await buttons(false, picks)[1].props.onClick({ detail: 1 });
  assert.deepEqual(calls[1][2], { op: "splitjoint", picks });
  assert.match(messages[0], /1 chi tiết.*Thân – đã tách màu/);
});