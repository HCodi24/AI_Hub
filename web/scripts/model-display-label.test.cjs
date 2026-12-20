const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

function loadSource(file, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {};
  new Function("exports", "require", outputText)(exports, name => imports[name] ?? require(name));
  return exports;
}

const antigravityModels = loadSource("lib/antigravity-models.ts", { "@/constants/chat": loadSource("constants/chat.ts") });
const { deepseekLabel, shortModelName, modelDisplayLabel, providerDisplayLabel } = loadSource("lib/model-display-label.ts", {
  "./antigravity-models": antigravityModels,
});

test("shortens DeepSeek V4.1 Flash release ids in lists and labels", () => {
  for (const build of ["1214", "1017"]) {
    const model = `deepseek-ai/deepseek-v4.1-flash-${build}`;
    assert.equal(deepseekLabel(model), `V4.1 F · ${build}`);
    assert.equal(shortModelName(model), `V4.1 F · ${build}`);
    assert.equal(modelDisplayLabel(model), `V4.1 F · ${build}`);
    assert.equal(modelDisplayLabel(model, "codex_cli"), `V4.1 F · ${build}`);
  }
  assert.equal(deepseekLabel("DeepSeek-V4.1-Flash"), "V4.1 F");
  assert.equal(shortModelName("DeepSeek-V4.1-Flash"), "V4.1 F");
  assert.equal(modelDisplayLabel("DeepSeek-V4.1-Flash"), "V4.1 F");
  assert.equal(deepseekLabel("deepseek-v4.1-flash-20260101"), "V4.1 F · 20260101");
});

test("keeps existing labels for models outside the V4.1 Flash line", () => {
  assert.equal(deepseekLabel("deepseek-ai/deepseek-v3.2-chat"), "DeepSeek-V3.2-Chat");
  assert.equal(deepseekLabel("deepseek-v3.2-chat-1017"), "DeepSeek-V3.2-Chat · 1017");
  assert.equal(deepseekLabel("deepseek-v4.1-pro"), "DeepSeek-V4.1-Pro");
  assert.equal(deepseekLabel("deepseek-v4.1-flash-lite"), undefined);
  assert.equal(shortModelName("deepseek-v4.1-flash-lite"), "deepseek-v4.1-flash-lite");
  assert.equal(modelDisplayLabel("deepseek-v4.1-flash-lite"), "deepseek-v4.1-flash-lite");
  assert.equal(modelDisplayLabel("claude-sonnet-4-5"), "Sonnet-4.5");
  assert.equal(modelDisplayLabel("gpt-5-codex", "codex_cli"), "Codex-5");
  assert.equal(modelDisplayLabel("gemini-2.5-pro", "antigravity_cli"), "Pro-2.5");
});

test("shows the default DeepSeek provider as DeepSeek and keeps custom names", () => {
  assert.equal(providerDisplayLabel("Deploy (DeepSeek)"), "DeepSeek");
  assert.equal(providerDisplayLabel("Deploy (Codex)"), "Deploy (Codex)");
  assert.equal(providerDisplayLabel("DeepSeek nội bộ"), "DeepSeek nội bộ");
  assert.equal(providerDisplayLabel(""), "");
});
