const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const ts = require("typescript");

function loadSource(file, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, name => imports[name] ?? require(name));
  return exports;
}

const model = "deepseek-ai/deepseek-v4.1-flash-1017";
const provider = { id: "configured-source", kind: "openai_compat", name: "Deploy (DeepSeek)", models: [model] };
const price = { input: 0.1, output: 0.35, cache: 0.003 };
const messages = [{ role: "assistant", provider: "openai_compat", model, logs: ["Token: vào 13501132 (cache 0), ra 608794"] }];
const labels = loadSource("lib/model-display-label.ts", { "./antigravity-models": {} });

function tooltip(source, modelPrices) {
  const { ApiTokenMeter } = loadSource("components/limits/api-token-meter.tsx", {
    "@tanstack/react-query": { useQuery: () => ({ data: { model_prices: modelPrices } }) },
    "@/apis/config.api": {},
    "@/components/features/chat/chat-store": { useChatStore: select => select({ messages }) },
    "@/lib/chat-token-usage": loadSource("lib/chat-token-usage.ts"),
    "@/lib/model-display-label": labels,
    "@/lib/model-price": loadSource("lib/model-price.ts"),
    "@/lib/use-popup-fit": { usePopupFit() {} },
    "@/text/chat": loadSource("text/chat.ts"),
    "./api-token-meter.module.css": { default: {} },
  });
  const html = renderToStaticMarkup(createElement(ApiTokenMeter, { name: labels.providerDisplayLabel(source.name), providers: [source] }));
  return /<summary[^>]+ title="([^"]*)"/.exec(html)?.[1];
}

test("a configured Deploy DeepSeek source shows the token totals and cost in its tooltip", () => {
  assert.equal(tooltip(provider, { [model]: price }), "14.109.926 (vào 13.501.132 · ra 608.794)\nChi phí ước tính ≈ $1,56");
  assert.match(tooltip(provider, {}), /Chưa có giá model/);
  assert.doesNotMatch(tooltip({ ...provider, name: "Other source" }, { [model]: price }), /Chi phí ước tính/);
});
