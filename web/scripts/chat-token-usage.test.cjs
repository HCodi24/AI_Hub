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

const { chatTokenReplies, chatTokenSeries, chatTokenUsage, lastTokenReport, tokenUsageFromReports } = loadSource("lib/chat-token-usage.ts");

/** Exact shape emitted by Rust `worker_token_line`: report line, newline, suffix line. */
const workerLine = (report, providerId, model, slot) =>
  `${report}\nWorker token: ${JSON.stringify({ provider_id: providerId, model, slot })}`;

test("reads the Rust worker_token_line fixture with two interleaved workers and an old report", () => {
  const leadWorkerOne = workerLine("Token: vào 20, ra 2", "codex", "worker-model", 1);
  const leadWorkerTwo = workerLine("Token: vào 30, ra 3", "codex", "worker-model", 2);
  const checkerWorkerOne = workerLine("Token: vào 50, ra 5", "claude", "checker-worker-model", 1);
  const checkerWorkerTwo = workerLine("Token: vào 60, ra 6", "claude", "checker-worker-model", 3);
  const messages = [
    {
      role: "assistant",
      model: "lead-model",
      logs: ["Token: vào 10, ra 1", leadWorkerOne, "Token: vào 40, ra 4", leadWorkerTwo],
    },
    {
      role: "assistant",
      model: "checker-model",
      logs: [checkerWorkerOne, checkerWorkerTwo],
    },
  ];

  const usage = chatTokenUsage(messages);
  assert.deepEqual(usage.models, [
    { model: "checker-worker-model", input: 110, output: 11, total: 121, reports: 2 },
    { model: "worker-model", input: 50, output: 5, total: 55, reports: 2 },
    { model: "lead-model", input: 40, output: 4, total: 44, reports: 1 },
  ]);
  assert.equal(usage.input, 200);
  assert.equal(usage.output, 20);
  assert.equal(usage.total, 220);
  assert.equal(usage.reports, 5);

  const replies = chatTokenReplies(messages);
  assert.deepEqual(replies.map(reply => ({
    step: reply.step,
    model: reply.model,
    providerId: reply.providerId,
    slot: reply.slot,
    messageIndex: reply.messageIndex,
    input: reply.input,
    output: reply.output,
    total: reply.total,
  })), [
    { step: 1, model: "worker-model", providerId: "codex", slot: 1, messageIndex: 0, input: 20, output: 2, total: 22 },
    { step: 2, model: "lead-model", providerId: undefined, slot: undefined, messageIndex: 0, input: 40, output: 4, total: 44 },
    { step: 3, model: "worker-model", providerId: "codex", slot: 2, messageIndex: 0, input: 30, output: 3, total: 33 },
    { step: 4, model: "checker-worker-model", providerId: "claude", slot: 1, messageIndex: 1, input: 50, output: 5, total: 55 },
    { step: 5, model: "checker-worker-model", providerId: "claude", slot: 3, messageIndex: 1, input: 60, output: 6, total: 66 },
  ]);

  const series = chatTokenSeries(messages);
  assert.deepEqual(series.models, ["worker-model", "lead-model", "checker-worker-model"]);
  assert.equal(series.steps, 5);
  assert.equal(series.max, 121);
  assert.deepEqual(series.series.map(entry => ({ model: entry.model, last: entry.points.at(-1) })), [
    { model: "worker-model", last: { step: 5, input: 50, output: 5, total: 55 } },
    { model: "lead-model", last: { step: 5, input: 40, output: 4, total: 44 } },
    { model: "checker-worker-model", last: { step: 5, input: 110, output: 11, total: 121 } },
  ]);
  assert.deepEqual(chatTokenUsage(messages), tokenUsageFromReports(chatTokenReplies(messages)));
});

test("keeps the old report rule with trailing whitespace or newline", () => {
  const messages = [
    { role: "assistant", model: "old-model", logs: ["Token: vào 10, ra 1\n", "Token: vào 20, ra 2  \n"] },
  ];
  assert.deepEqual(lastTokenReport(messages[0].logs), { input: 20, output: 2 });
  assert.deepEqual(chatTokenUsage(messages).models, [{ model: "old-model", input: 20, output: 2, total: 22, reports: 1 }]);

  const mixed = [{
    role: "assistant",
    model: "lead-model",
    logs: ["Token: vào 10, ra 1\n", workerLine("Token: vào 20, ra 2", "p", "worker-model", 1)],
  }];
  assert.deepEqual(chatTokenReplies(mixed).map(reply => ({ model: reply.model, providerId: reply.providerId, slot: reply.slot, total: reply.total })), [
    { model: "lead-model", providerId: undefined, slot: undefined, total: 11 },
    { model: "worker-model", providerId: "p", slot: 1, total: 22 },
  ]);
});

test("keeps the old report at its log position relative to worker reports", () => {
  const oldFirst = [{
    role: "assistant",
    model: "lead-model",
    logs: ["Token: vào 10, ra 1", workerLine("Token: vào 20, ra 2", "p", "worker-model", 2)],
  }];
  const oldFirstReplies = chatTokenReplies(oldFirst);
  assert.deepEqual(oldFirstReplies.map(reply => ({ model: reply.model, slot: reply.slot, total: reply.total })), [
    { model: "lead-model", slot: undefined, total: 11 },
    { model: "worker-model", slot: 2, total: 22 },
  ]);
  assert.equal(oldFirstReplies.at(-1).model, "worker-model");
  assert.equal(oldFirstReplies.at(-1).slot, 2);
  assert.equal(chatTokenUsage(oldFirst).total, 33);
  assert.equal(chatTokenUsage(oldFirst).reports, 2);

  const workerFirst = [{
    role: "assistant",
    model: "lead-model",
    logs: [workerLine("Token: vào 20, ra 2", "p", "worker-model", 2), "Token: vào 10, ra 1"],
  }];
  const workerFirstReplies = chatTokenReplies(workerFirst);
  assert.deepEqual(workerFirstReplies.map(reply => ({ model: reply.model, slot: reply.slot, total: reply.total })), [
    { model: "worker-model", slot: 2, total: 22 },
    { model: "lead-model", slot: undefined, total: 11 },
  ]);
  assert.equal(workerFirstReplies.at(-1).model, "lead-model");
  assert.equal(workerFirstReplies.at(-1).slot, undefined);
  assert.equal(chatTokenUsage(workerFirst).total, 33);
  assert.equal(chatTokenUsage(workerFirst).reports, 2);
});

test("accepts trailing whitespace or newline after a valid worker suffix", () => {
  const base = workerLine("Token: vào 20, ra 2", "p", "worker-model", 1);
  for (const tail of ["\n", "\n\n", "  \n", "\r\n", "\t \n\n"]) {
    const messages = [{ role: "assistant", model: "lead-model", logs: [`${base}${tail}`] }];
    const replies = chatTokenReplies(messages);
    assert.equal(replies.length, 1, `should accept tail ${JSON.stringify(tail)}`);
    assert.deepEqual({
      model: replies[0].model,
      providerId: replies[0].providerId,
      slot: replies[0].slot,
      input: replies[0].input,
      output: replies[0].output,
    }, { model: "worker-model", providerId: "p", slot: 1, input: 20, output: 2 });
    const usage = chatTokenUsage(messages);
    assert.equal(usage.reports, 1, `should count once for tail ${JSON.stringify(tail)}`);
    assert.equal(usage.total, 22);
  }
});

test("reads cached input from DeepSeek logs, including worker reports", () => {
  const messages = [{
    role: "assistant",
    model: "deepseek-ai/deepseek-v4.1-flash-1214",
    logs: [
      "Token: vào 900 (cache 600), ra 100",
      workerLine("Token: vào 120 (cache 80), ra 30", "p", "deepseek-ai/deepseek-v4.1-flash-1214", 1),
      workerLine("Token: vào 80 (cache 0), ra 20", "p", "deepseek-ai/deepseek-v4.1-flash-1214", 2),
      workerLine("Token: vào 60, ra 15", "p", "deepseek-ai/deepseek-v4.1-flash-1214", 1),
    ],
  }];
  const replies = chatTokenReplies(messages);
  assert.deepEqual(replies.map(reply => ({
    input: reply.input,
    output: reply.output,
    total: reply.total,
    cachedInput: reply.cachedInput,
    slot: reply.slot,
  })), [
    { input: 900, output: 100, total: 1000, cachedInput: 600, slot: undefined },
    { input: 120, output: 30, total: 150, cachedInput: 80, slot: 1 },
    { input: 80, output: 20, total: 100, cachedInput: 0, slot: 2 },
    { input: 60, output: 15, total: 75, cachedInput: undefined, slot: 1 },
  ]);
  assert.equal("cachedInput" in replies[2], true);
  assert.equal("cachedInput" in replies[3], false);
  assert.equal(chatTokenUsage(messages).total, 1325);

  const deepseek = [{ role: "assistant", model: "m", logs: ["Token: vào 1200 (cache 300), ra 45 (suy luận 10)"] }];
  const [reply] = chatTokenReplies(deepseek);
  assert.deepEqual({ input: reply.input, output: reply.output, total: reply.total, cachedInput: reply.cachedInput }, {
    input: 1200, output: 45, total: 1245, cachedInput: 300,
  });
});

test("keeps input and output when only the cache is invalid", () => {
  const invalidCaches = [
    "Token: vào 100 (cache 101), ra 10",
    "Token: vào 100 (cache -1), ra 10",
    "Token: vào 100 (cache 1.5), ra 10",
    "Token: vào 100 (cache abc), ra 10",
    "Token: vào 100 (cache 9007199254740992), ra 10",
    "Token: vào 100 (cache 50, extra), ra 10",
    "Token: vào 100 (cache), ra 10",
  ];
  for (const log of invalidCaches) {
    const messages = [{ role: "assistant", model: "m", logs: [log] }];
    const replies = chatTokenReplies(messages);
    assert.equal(replies.length, 1, `should keep report for ${JSON.stringify(log)}`);
    assert.deepEqual({ input: replies[0].input, output: replies[0].output, total: replies[0].total }, { input: 100, output: 10, total: 110 });
    assert.equal("cachedInput" in replies[0], false, `should ignore cache for ${JSON.stringify(log)}`);
    assert.equal(chatTokenUsage(messages).total, 110);
  }

  const valid = [{ role: "assistant", model: "m", logs: ["Token: vào 1160 (cache 770), ra 165"] }];
  const replies = chatTokenReplies(valid);
  assert.equal(replies.length, 1);
  assert.deepEqual({ input: replies[0].input, output: replies[0].output, total: replies[0].total, cachedInput: replies[0].cachedInput }, {
    input: 1160, output: 165, total: 1325, cachedInput: 770,
  });
  assert.equal(chatTokenUsage(valid).total, 1325);
});

test("rejects same-line suffixes, invalid slots, extra fields and unsafe integers", () => {
  const invalid = [
    'Token: vào 10, ra 2 Worker token: {"provider_id":"p","model":"m","slot":1}',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"p","model":"m","slot":0}',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"p","model":"m","slot":4}',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"p","model":"m","slot":1,"extra":true}',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"p","model":"m"}',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"p","model":"m","slot":"1"}',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":1,"model":"m","slot":1}',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"","model":"m","slot":1}',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"   ","model":"m","slot":1}',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"p","model":"","slot":1}',
    'Token: vào 10, ra 2\nWorker token: []',
    'Token: vào 10, ra 2\nWorker token: not json',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"p","model":"m","slot":1}\nextra',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"p","model":"m","slot":1}\nextra\n',
    'Token: vào 10, ra 2\nWorker token: {"provider_id":"p","model":"m","slot":1}\n\nextra',
    'Token: vào 10, ra 2\n\nWorker token: {"provider_id":"p","model":"m","slot":1}',
    'Token: vào 9007199254740992, ra 0\nWorker token: {"provider_id":"p","model":"m","slot":1}',
    "Token: vào 9007199254740992, ra 0",
  ];
  for (const log of invalid) {
    const messages = [{ role: "assistant", model: "lead", logs: [log] }];
    assert.equal(chatTokenReplies(messages).length, 0, `should reject ${JSON.stringify(log)}`);
    assert.equal(chatTokenUsage(messages).reports, 0, `should reject ${JSON.stringify(log)}`);
  }

  const maxSafe = workerLine("Token: vào 9007199254740991, ra 0", "p", "m", 1);
  const replies = chatTokenReplies([{ role: "assistant", model: "lead", logs: [maxSafe] }]);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].input, 9007199254740991);
});

test("preserves original provider_id and model values and accepts any field order", () => {
  const line = 'Token: vào 10, ra 2\nworker token: {"slot":1,"model":" m ","provider_id":" p "}';
  const replies = chatTokenReplies([{ role: "assistant", model: "lead", logs: [line] }]);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].providerId, " p ");
  assert.equal(replies[0].model, " m ");
  assert.equal(replies[0].slot, 1);
});

test("tokenUsageFromReports aggregates reports with model, input and output", () => {
  const usage = tokenUsageFromReports([
    { model: "a", input: 1, output: 2 },
    { model: "a", input: 3, output: 4 },
    { model: "b", input: 5, output: 6 },
  ]);
  assert.deepEqual(usage.models, [
    { model: "b", input: 5, output: 6, total: 11, reports: 1 },
    { model: "a", input: 4, output: 6, total: 10, reports: 2 },
  ]);
  assert.equal(usage.input, 9);
  assert.equal(usage.output, 12);
  assert.equal(usage.total, 21);
  assert.equal(usage.reports, 3);
});
