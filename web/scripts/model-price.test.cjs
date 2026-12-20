const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../src/lib/model-price.ts"), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const lib = {};
new Function("exports", outputText)(lib);
const { reportCost, formatUsd } = lib;

const flash = { input: 0.1, output: 0.35, cache: 0.003 };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("cached tokens are billed at the cache price and only the rest at the input price", () => {
  // the real reply from the chat: vào 372961 (cache 371282), ra 931
  close(reportCost(flash, { input: 372961, output: 931, cachedInput: 371282 }), (1679 * 0.1 + 371282 * 0.003 + 931 * 0.35) / 1e6);
});

test("a report without a cache count is priced as all uncached, so it never understates", () => {
  const unknown = reportCost(flash, { input: 1_000_000, output: 0 });
  close(unknown, 0.1);
  assert.ok(unknown >= reportCost(flash, { input: 1_000_000, output: 0, cachedInput: 900_000 }));
});

test("a cache count above the input or below zero cannot make the cost negative", () => {
  close(reportCost(flash, { input: 100, output: 0, cachedInput: 500 }), (100 * 0.003) / 1e6);
  close(reportCost(flash, { input: 100, output: 0, cachedInput: -5 }), (100 * 0.1) / 1e6);
});

test("today's totals from the provider page come to about 48 cents", () => {
  const usd = reportCost(flash, { input: 38_034_176 + 2_042_510, output: 462_262, cachedInput: 38_034_176 });
  assert.equal(formatUsd(usd), "$0,48");
});

test("small amounts keep enough digits to be told from zero", () => {
  assert.equal(formatUsd(0.0013), "$0,0013");
  assert.equal(formatUsd(0.013), "$0,013");
  assert.equal(formatUsd(12.345), "$12,35");
  assert.equal(formatUsd(0), "$0");
});
