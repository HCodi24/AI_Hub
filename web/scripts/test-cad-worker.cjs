// node scripts/test-cad-worker.cjs first.step second.step
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const ts = require("typescript");

function load(name) {
  const src = fs.readFileSync(path.join(__dirname, "../src/lib/cad", name + ".ts"), "utf8");
  const exports = {};
  new Function("exports", ts.transpile(src, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }))(exports);
  return exports;
}

const { ModelReader, StepReferenceError, stepConcurrency } = load("load-model");
const { stepCache } = load("step-cache");
const { prepareStep, stepExportName, verifyStep, verifyStepSources } = load("merge-step");
const {mergeStep}=require("./step-reference.ts");
const { partsFor, partTree, filterGroups, changeVisibility, isVisible } = load("assembly-parts");

async function testFolder(input) {
  assert.deepEqual([2, 4, 8, undefined].map(ram => stepConcurrency(209, 12, ram)), [1, 2, 4, 2]);
  assert.equal(stepConcurrency(209, 2, 8), 1);
  const files = Array.from({ length: 16 }, (_, i) => ({ name: i + ".step" }));
  const sources = new Map(files.map(({ name }, i) => [name, new Uint8Array([...input, ...Array(i).fill(32)])]));
  // Use structured clones in Node, where the browser's IndexedDB is unavailable.
  const saved = new Map();
  let writes = 0;
  const cache = {
    key: stepCache.key,
    async get(key) { return structuredClone(saved.get(key)); },
    async put(key, geometry) {
      assert.ok(!geometry.source);
      saved.set(key, structuredClone(geometry));
      writes++;
    },
  };
  async function batch(cores, disk) {
    Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, value: cores });
    const reader = new ModelReader(undefined, undefined, disk);
    const start = performance.now(), before = workers;
    const names = [];
    try {
      for await (const { file, model } of reader.loadFolder(files, async n => sources.get(n).slice(),
        () => false, new AbortController().signal)) {
        assert.deepEqual(model.source, sources.get(file));
        assert.ok(model.meshes.length);
        names.push(file);
      }
      assert.deepEqual(names, files.map(f => f.name));
      console.log("Folder", workers - before, "workers", Math.round(performance.now() - start), "ms");
      return workers - before;
    } finally { reader.dispose(); }
  }
  assert.equal(await batch(2), 1);
  assert.equal(await batch(8, cache), 2);
  assert.equal(writes, files.length);
  assert.equal(await batch(8, cache), 0);
  sources.set("2.step", new Uint8Array([...input, 10]));
  assert.equal(await batch(8, cache), 1);
  assert.equal(writes, files.length + 1);
  const reader = new ModelReader(undefined, undefined, stepCache);
  try {
    assert.ok((await reader.load(input.slice(), "offline.step")).meshes.length);
    const controller = new AbortController();
    controller.signal.addEventListener("abort", reader.dispose);
    const pending = reader.loadFolder(files, async () => input.slice(), () => false, controller.signal).next();
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
  } finally { reader.dispose(); }
  console.log("PASS pool order, warm cache, one change, unavailable storage, cancel");
}

async function testExternal() {
  const dir = path.join(__dirname, "../node_modules/occt-import-js/test/testfiles/cax-if/s1-c5-214");
  const source = name => new Uint8Array(fs.readFileSync(path.join(dir, name)));
  const reader = new ModelReader(undefined, async name => source(name));
  try {
    const file = "s1-c5-214.stp";
    const full = await reader.load(source(file), file);
    assert.equal(full.references.length, 12);
    assert.equal(full.meshes.length, 11);
    assert.equal(reader.cache.has(file), false);
    const tree = partTree(partsFor(file, full.meshes, 0));
    const root = [...tree.children.values()][0];
    const feet = [...root.children.values()].filter(child => child.name.includes("FOOT"));
    assert.deepEqual(feet.map(node => node.all.length), [2, 2]);
    assert.notDeepEqual(...feet.map(node => full.meshes[node.all[0].index].positions));
    assert.ok(!new TextDecoder().decode(full.source).includes("DOCUMENT_FILE("));
    const exported = mergeStep([full.source], { name: "Linked", files: [{ name: "Demo" }] });
    verifyStep(full.meshes, (await reader.read(exported, "linked.step")).meshes);
    for (const replacement of ["missing.stp", "../FOOT_FRONT_000.stp"]) {
      const invalid = new TextDecoder().decode(source("FOOT.stp")).replaceAll("FOOT_FRONT_000.stp", replacement);
      await assert.rejects(reader.read(new TextEncoder().encode(invalid), "FOOT.stp"), StepReferenceError);
    }
    console.log("PASS linked AP214, repeated subassemblies, placements, export, invalid links");
  } finally { reader.dispose(); }
}

function testParts() {
  const meshes = ["root/0:0", "root/1:0", "root/2:0"].map(occurrence => ({ occurrence, name: "Đế van" }));
  meshes[2].name = "Open CASCADE STEP translator 7.9";
  const file = "Cụm_ống.step";
  const parts = partsFor(file, meshes, 0);
  const reloaded = partsFor(file, [...meshes].reverse(), 7);
  assert.equal(reloaded[2].id, parts[0].id);
  assert.notEqual(parts[0].id, parts[1].id);
  assert.notEqual(parts[0].id, partsFor("other.step", meshes, 0)[0].id);
  const groups = [{ file, parts }];
  assert.equal(filterGroups(groups, "cum ong")[0].matches.length, 3);
  assert.equal(filterGroups(groups, "de van")[0].matches.length, 2);
  assert.equal(filterGroups(groups, "chi tiet 3")[0].matches[0], parts[2]);
  assert.equal(filterGroups(groups, "absent").length, 0);
  const hidden = changeVisibility(new Set(), [parts[0]], false);
  assert.deepEqual(parts.map(p => isVisible(p, hidden, parts[1])), [false, true, false]);
  assert.deepEqual(parts.map(p => isVisible(p, hidden)), [false, true, true]);
  assert.equal(isVisible(reloaded[2], hidden), false);
  assert.equal(changeVisibility(hidden, parts, true).size, 0);
  assert.equal(changeVisibility(hidden, parts, false).size, 3);
}
let workers = 0;
// Bridge browser worker globals to a real Node thread and the installed OCCT WASM.
global.Worker = class {
  constructor(url) {
    assert.equal(url, "/app/occt-worker.js");
    workers++;
    this.thread = new Worker(`
      const { parentPort, workerData } = require("node:worker_threads");
      global.self = global;
      global.importScripts = url => {
        if (url.endsWith("step-surfaces.js")) require(workerData.surfaces);
        else if (url.endsWith("step-assembly.js")) require(workerData.assembly);
        else if (url.endsWith("native-step.js")) require(workerData.native);
        else self.occtimportjs = () => require(workerData.engine)();
      };
      self.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
      require(workerData.script);
      parentPort.on("message", data => self.onmessage({ data }));
    `, { eval: true, workerData: {
      engine: require.resolve("occt-import-js"),
      surfaces: path.join(__dirname, "../public/step-surfaces.js"),
      assembly: path.join(__dirname, "../public/step-assembly.js"),
      native: path.join(__dirname, "../public/native-step.js"),
      script: path.join(__dirname, "../public/occt-worker.js"),
    } });
    this.thread.on("message", data => this.onmessage?.({ data }));
    this.thread.on("error", error => this.onerror?.(error));
  }
  postMessage(data, transfer) { this.thread.postMessage(data, transfer); }
  terminate() { this.thread.terminate(); }
};

async function testProjectExport() {
  const name = stepExportName("  Ghế tựa lượn.mscad ");
  assert.equal(name, "Ghế tựa lượn");
  assert.equal(stepExportName("Bàn: gỗ.STP"), "Bàn- gỗ");
  assert.equal(stepExportName("  "), "Bản vẽ");
  const reader = new ModelReader();
  try {
    const groups = [];
    for (const [partName, file] of [["Khung", "cube-fcstd/cube.step"], ["Đệm", "rounded-cube/rounded-cube.step"]]) {
      const source = new Uint8Array(fs.readFileSync(path.join(__dirname, "../node_modules/occt-import-js/test/testfiles", file)));
      const model = await reader.read(source.slice(), file, "verify");
      groups.push({ file, partName, source, meshes: model.meshes.map(m => ({ ...m, name: partName, color: [1,0,0] })) });
    }
    const files = groups.map(g => ({ name: g.partName, visible: [true] }));
    const sources = groups.map(g => g.source);
    let output;
    if (process.env.MSCAD_DESKTOP_QA === "1") {
      const response = await fetch("http://127.0.0.1:7878/api/cad/export-step", {
        method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify(prepareStep(sources, {name,files})), signal: AbortSignal.timeout(30000)
      });
      assert.equal(response.status,200);
      output = new Uint8Array(await response.arrayBuffer());
    } else output = mergeStep(sources, { name, files });
    const result = await reader.read(output, "assembly.step", "verify");
    assert.deepEqual(result.roots, [name]);
    await verifyStepSources(reader, groups, files, result.meshes, result.source);
    await assert.rejects(verifyStepSources(reader, groups, files, result.meshes.slice(1), result.source));
    console.log("PASS MSCAD export, Vietnamese names, original STEP verification and missing part rejection");
  } finally {
    reader.dispose();
  }
}

async function run() {
  if (process.argv[2] === "--export") return testProjectExport();
  testParts();
  const files = process.argv.slice(2);
  if (files[0] === "--large") {
    const reader = new ModelReader();
    try {
      const input = new Uint8Array(fs.readFileSync(files[1]));
      const bytes = input.slice();
      if (files[3]) bytes.nativePacket = new Uint8Array(fs.readFileSync(files[3])).buffer;
      const started = performance.now();
      const { meshes, source } = await reader.load(bytes, files[1]);
      console.log("Worker ms", performance.now() - started);
      if (files[3]) assert.ok(meshes.every(mesh => mesh.native), "Unexpected WASM fallback");
      assert.deepEqual(source, input);
      assert.equal(meshes.length, Number(files[2]));
      assert.equal(new Set(meshes.map(m => m.occurrence)).size, meshes.length);
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const mesh of meshes) {
        assert.ok(mesh.positions.length && mesh.indices.length, mesh.name);
        mesh.positions.forEach((v, i) => {
          min[i % 3] = Math.min(min[i % 3], v);
          max[i % 3] = Math.max(max[i % 3], v);
        });
      }
      const size = max.map((v, i) => v - min[i]);
      assert.ok(size.every(v => Number.isFinite(v) && v > 0));
      console.log("PASS large STEP", meshes.length, "parts", size, "mm",
        meshes.reduce((n, m) => n + m.indices.length / 3, 0), "triangles",
        meshes.filter(m => m.color).length, "colored", meshes.filter(m => m.opacity < 1).length, "transparent");
    } finally { reader.dispose(); }
    return;
  }
  assert.ok(files.length >= 2, "Pass at least two STEP files of the same schema");
  const inputs = files.map(file => new Uint8Array(fs.readFileSync(file)));
  const occt = await require("occt-import-js")();
  let reader = new ModelReader();
  const models = [];
  try {
    for (let i = 0; i < files.length; i++) {
      const bytes = inputs[i].slice();
      const model = await reader.load(bytes, files[i]);
      assert.equal(bytes.byteLength, 0);
      assert.deepEqual(model.source, inputs[i]);
      const reference = occt.ReadStepFile(inputs[i], { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001, angularDeflection: 0.5 });
      assert.equal(model.meshes.length, reference.meshes.length);
      assert.ok(model.meshes.every(mesh => mesh.occurrence));
      assert.equal(new Set(model.meshes.map(mesh => mesh.occurrence)).size, model.meshes.length);
      model.meshes.forEach((mesh, j) => {
        assert.deepEqual(mesh.positions, new Float32Array(reference.meshes[j].attributes.position.array));
        assert.deepEqual(mesh.faces.map(({ surface, ...face }) => face), reference.meshes[j].brep_faces ?? []);
      });
      models.push(model);
    }
    assert.equal(workers, 1);
    // Node has no local API for the relative URL. A native failure must fall back.
    for (const nativePacket of [new ArrayBuffer(0), new ArrayBuffer(12)]) {
      const fallback = await reader.load(Object.assign(inputs[0].slice(), { nativePacket }), "fallback.step");
      assert.ok(fallback.meshes.every(m => !m.native));
      verifyStep(models[0].meshes, fallback.meshes);
    }
    verifyStep(models[0].meshes, (await reader.read(inputs[0].slice(), files[0], true)).meshes);
    const merged = await reader.read(mergeStep(models.map(model => model.source)), "assembly.step");
    assert.equal(merged.meshes.length, models.flatMap(model => model.meshes).length);
    verifyStep(models.flatMap(m => m.meshes), merged.meshes);
    const name = "Cụm van 'A' #23";
    const options = { name, files: models.map((_, i) => ({ name: "File " + i, group: "Nhóm 1" })) };
    const assembly = mergeStep(inputs, options);
    const whole = await reader.read(assembly, "all.step");
    assert.deepEqual(whole.roots, [name]);
    assert.ok(whole.meshes.every(mesh => mesh.names.includes("Nhóm 1")));
    // Check the source product links independently of the flattened viewer tree.
    const step = new TextDecoder().decode(whole.source);
    const ids = new Set([...step.matchAll(/^#(\d+)\s*=/gm)].map(m => m[1]));
    for (const [, ref] of step.replace(/'(?:[^']|'')*'/g, "").matchAll(/#(\d+)/g)) assert.ok(ids.has(ref), "Dangling STEP reference " + ref);
    const usages = text => (text.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\s*\(/g) ?? []).length;
    assert.equal(usages(step), inputs.reduce((sum, b) => sum + usages(new TextDecoder().decode(b)), 0) + 2 * files.length + 1);
    assert.equal((step.match(/CONTEXT_DEPENDENT_SHAPE_REPRESENTATION\s*\(/g) ?? []).length, usages(step));
    verifyStep(models.flatMap(m => m.meshes), whole.meshes);
    // A small fillet is meshed more coarsely inside a large assembly.
    const rounded = await reader.read(new Uint8Array(fs.readFileSync(path.join(__dirname,
      "../node_modules/occt-import-js/test/testfiles/rounded-cube/rounded-cube.step"))), "rounded.step");
    const pair = [{ ...rounded, file: "rounded.step" }, { ...models[1], file: files[1] }];
    const pairFiles = [{ name: "Rounded" }, { name: "Large" }];
    const combined = mergeStep(pair.map(m => m.source), { name, files: pairFiles });
    const reread = await reader.read(combined.slice(), "assembly.step");
    assert.throws(() => verifyStep(pair.flatMap(m => m.meshes), reread.meshes), /số đỉnh hoặc tam giác/);
    await verifyStepSources(reader, pair, pairFiles, reread.meshes, reread.source);
    assert.deepEqual(reread.source, combined);
    const changedFile = mergeStep([inputs[0], inputs[1]], { name, files: pairFiles });
    await assert.rejects(verifyStepSources(reader, pair, pairFiles, reread.meshes, changedFile), /không khớp/);
    console.log("PASS fixed STEP deflection, rounded part vertices", rounded.meshes[0].positions.length / 3,
      "vs", reread.meshes[0].positions.length / 3, "and substituted part rejected");
    // A native preview can triangulate the same STEP differently from WASM.
    const mixed = models.map((m, i) => ({ ...m, file: files[i] }));
    mixed[0].meshes = mixed[0].meshes.map(m => ({ ...m, native: true, indices: m.indices.slice().reverse() }));
    assert.throws(() => verifyStep(mixed.flatMap(m => m.meshes), whole.meshes));
    await verifyStepSources(reader, mixed, options.files, whole.meshes);
    assert.deepEqual(mixed[0].source, inputs[0]);
    await assert.rejects(verifyStepSources(reader, mixed, options.files,
      whole.meshes.map(m => ({ ...m, positions: m.positions.map(x => x + 1) }))), /không khớp/);
    assert.throws(() => verifyStep(whole.meshes, whole.meshes.slice(1)));
    assert.throws(() => verifyStep(whole.meshes, whole.meshes.map(m => ({ ...m, positions: m.positions.map(x => x + 1) }))));
    const duplicate = await reader.read(mergeStep([inputs[0], inputs[0]], {
      name: "Copies", files: [{ name: "A" }, { name: "B" }],
    }), "copies.step");
    verifyStep([...models[0].meshes, ...models[0].meshes], duplicate.meshes);
    const mask = models[1].meshes.map((_, i) => i % 2 === 0);
    const subset = await reader.read(mergeStep([inputs[1]], {
      name, files: [{ name: "Visible", visible: mask }],
    }), "visible.step");
    assert.deepEqual(subset.roots, [name]);
    verifyStep(models[1].meshes.filter((_, i) => mask[i]), subset.meshes);
    assert.throws(() => mergeStep([inputs[1]], { name, files: [{ name: "Empty", visible: mask.map(() => false) }] }));
    assert.throws(() => mergeStep([inputs[0].slice(0, 100)], { name, files: [{ name: "Truncated" }] }));
    const incompatible = new TextEncoder().encode(new TextDecoder().decode(inputs[0]).replace(/FILE_SCHEMA\s*\(\(\x27[^']+\x27/, "FILE_SCHEMA(('OTHER'"));
    assert.throws(() => mergeStep([inputs[0], incompatible]), /FILE_SCHEMA/);
    console.log("PASS STEP parent, groups, names, duplicates, geometry, colours, filtered export", subset.meshes.length);
    await assert.rejects(reader.read(new Uint8Array([0]), "bad.step"));
    reader.dispose();
    const cache = reader.cache;
    reader = new ModelReader(cache);
    for (let i = 0; i < files.length; i++) {
      if (cache.has(files[i])) assert.equal(await reader.load(inputs[i].slice(), files[i]), models[i]);
    }
    assert.equal(workers, 1);
    reader.dispose();
    reader = new ModelReader(reader.cache);
    const changed = await reader.load(inputs[1].slice(), files[0]);
    assert.deepEqual(changed.source, inputs[1]);
    assert.equal(workers, 2);
    const pending = reader.read(inputs[0].slice(), files[0]);
    reader.dispose();
    await assert.rejects(pending, { name: "AbortError" });
    await testExternal();
    await testFolder(inputs[1]);
    console.log("PASS", merged.meshes.length, "meshes, transfer, export, invalid input, reload, cancellation");
  } finally {
    reader.dispose();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
