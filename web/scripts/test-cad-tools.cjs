// node scripts/test-cad-tools.cjs C:/CAD/cube_100mm.step C:/CAD/test-plate/CAD_pipeline_test.step
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const paneCss = fs.readFileSync(path.join(__dirname, "../src/components/features/preview/cad/model-orientation.module.css"), "utf8");
assert.doesNotMatch(paneCss, /\.orientation\s+svg\s*\{/, "Viewer sizing must not stretch the close icon");
const ts = require("typescript");
const THREE = require("three");
global.self = global;
require("../public/step-surfaces.js");
require("../public/step-assembly.js");
require("../public/native-step.js");

// Two triangles on separate faces test the local-to-mesh vertex offset.
const packet = new ArrayBuffer(512), binary = new DataView(packet);
let cursor = 0;
function words(...numbers) {
  for (const n of numbers) { binary.setUint32(cursor, n, true); cursor += 4; }
}
words(1, 0, 1, 1, 65, 0);
for (let i = 0; i < 2; i++) {
  words(1, 1);
  for (const c of [0.25, 0.5, 1]) { binary.setFloat64(cursor, c, true); cursor += 8; }
  words(36, 0, 12);
  for (const v of [0, 0, i, 1, 0, i, 0, 1, i]) { binary.setFloat32(cursor, v, true); cursor += 4; }
  words(0, 1, 2);
}
words(0, 0, 0);
const decoded = self.decodeNativeStep(packet.slice(0, cursor));
assert.equal(decoded.meshes[0].name, "A");
assert.deepEqual([...decoded.meshes[0].index.array], [0, 1, 2, 3, 4, 5]);
assert.deepEqual(decoded.meshes[0].brep_faces[1], { first: 1, last: 1, color: [0.25, 0.5, 1] });
assert.throws(() => self.decodeNativeStep(packet.slice(0, cursor - 1)));

// Exercise Three.js geometry, projection and picking without a desktop GPU.
global.window = Object.assign(new EventTarget(), { devicePixelRatio: 2, pageXOffset: 0, pageYOffset: 0 });
global.ResizeObserver = class { observe() {} disconnect() {} };
const frames = [];
global.requestAnimationFrame = callback => frames.push(callback);
function flush(limit = 20) {
  for (let i = 0; frames.length && i < limit; i++) frames.shift()(performance.now() + i * 20);
  assert.equal(frames.length, 0);
}
global.cancelAnimationFrame = () => {};
class Renderer {
  shadowMap = { enabled: false };
  domElement = Object.assign(new EventTarget(), {
    ownerDocument: Object.assign(new EventTarget(), { documentElement: { clientLeft: 0, clientTop: 0 } }),
    style: {}, setPointerCapture() {}, releasePointerCapture() {}, remove() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 640 }),
  });
  setPixelRatio(value) { this.ratio = value; }
  getPixelRatio() { return this.ratio; }
  getViewport(v) { return v.set(0, 0, 640, 640); }
  setViewport() {}
  render(scene, camera) { this.lastCamera = camera; }
  setSize() {}
  dispose() {}
}
function load(name) {
  const full = path.join(__dirname, "../src/lib/cad", name + ".ts");
  const src = fs.readFileSync(full, "utf8");
  const exports = {};
  const js = ts.transpile(src, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });
  new Function("exports", "require", js)(exports, id => {
    if (id === "three") return { ...THREE, WebGLRenderer: Renderer };
    if (id.startsWith(".")) {
      const target = path.relative(path.join(__dirname, "../src/lib/cad"), path.resolve(path.dirname(full), id));
      return load(target);
    }
    return require(id);
  });
  return exports;
}
const { ModelViewer } = load("model-viewer");
const { stepPlaneGap } = load("load-model");
const { verifyStep } = load("merge-step");
const {mergeStep}=require("./step-reference.ts");
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + " != " + b);

async function testEdges(occt) {
  const view = new ModelViewer({ clientWidth: 960, clientHeight: 640, appendChild() {} });
  view.setEdges(true);
  const mesh = (g, faces) => ({
    positions: g.attributes.position.array, normals: g.attributes.normal.array,
    indices: Uint32Array.from(g.index.array), faces, name: "sample", color: null,
  });
  // One periodic CAD face. Its tessellation and the two parameter seams are not creases.
  const round = new THREE.TorusGeometry(84, 2, 10, 80);
  const ring = mesh(round, [{ first: 0, last: round.index.count / 3 - 1 }]);
  const cube = mesh(new THREE.BoxGeometry(), Array.from({ length: 6 }, (_, i) => ({ first: i * 2, last: i * 2 + 1 })));
  await view.append({ meshes: [ring, cube, { ...ring, faces: [] }] }, new AbortController().signal);
  const segments = i => view.edges[i].geometry.attributes.position.count / 2;
  assert.equal(segments(0), 0, "Smooth CAD rounds have no internal edge strokes");
  assert.equal(segments(1), 12, "Preserve sharp edges exactly once");
  assert.ok(segments(2) > 0, "Plain meshes still use the crease angle");

  // The STEP fixture has one quarter-cylinder running along Y. Only three sharp rails remain.
  const bytes = fs.readFileSync(path.join(__dirname, "../node_modules/occt-import-js/test/testfiles/rounded-cube/rounded-cube.step"));
  const [fillet] = occt.ReadStepFile(bytes, null).meshes;
  await view.append({ meshes: [{
    positions: Float32Array.from(fillet.attributes.position.array), normals: Float32Array.from(fillet.attributes.normal.array),
    indices: Uint32Array.from(fillet.index.array), faces: fillet.brep_faces, name: "fillet", color: null,
  }] }, new AbortController().signal);
  const points = view.edges[3].geometry.attributes.position;
  let rails = 0;
  const arcs = new Set();
  for (let i = 0; i < points.count; i += 2) {
    if (Math.abs(points.getY(i) - points.getY(i + 1)) > 1e-5) rails++;
    else if (points.getX(i) >= 5 && points.getZ(i) >= 5 && points.getX(i + 1) >= 5 && points.getZ(i + 1) >= 5) {
      arcs.add(Math.round(points.getY(i)));
    }
  }
  assert.equal(rails, 3, "No lines across the fillet or along its tangencies");
  assert.deepEqual(arcs, new Set([0, 10]), "Keep the curved rims on both ends");
  view.dispose();
  flush();
  console.log("PASS CAD rounds, seams, sharp edges and plain mesh fallback");
}

async function run() {
  const occt = await require("occt-import-js")();
  await testEdges(occt);
  if (process.argv[2] === "--edges") return;
  const [cube, plate] = process.argv.slice(2).map(file => fs.readFileSync(file));
  function read(bytes, angularDeflection = 0.5) {
    const model = occt.ReadStepFile(bytes, { linearUnit: "millimeter", angularDeflection,
      linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001 });
    const meshes = model.meshes.map(m => ({
      positions: new Float32Array(m.attributes.position.array), indices: new Uint32Array(m.index.array),
      name: m.name, color: m.color, faces: m.brep_faces,
    }));
    attachStepSurfaces(bytes, meshes);
    return meshes;
  }
  const [block] = read(cube);
  assert.equal(block.faces.length, 6);
  block.faces.forEach(face => near(face.surface.area, 10000));
  near(stepPlaneGap(block.faces[0].surface, block.faces[1].surface), 100);
  assert.equal(stepPlaneGap(block.faces[0].surface, block.faces[2].surface), null);
  const [sheet] = read(plate);
  const moved = { ...sheet, positions: sheet.positions.map(x => x + 500),
    faces: sheet.faces.map(({ first, last }) => ({ first, last })) };
  attachStepSurfaces(plate, [moved]);
  assert.ok(moved.faces.every(face => !face.surface), "Unmatched placements must fall back to mesh data");
  const [fine] = read(plate, 0.12);
  assert.notEqual(sheet.indices.length, fine.indices.length);
  for (const mesh of [sheet, fine]) {
    const holes = mesh.faces.filter(f => f.surface?.diameter);
    assert.equal(holes.length, 4);
    holes.forEach(({ surface }) => {
      near(surface.diameter, 6);
      near(surface.area, 30 * Math.PI);
    });
    const planes = mesh.faces.filter(f => f.surface?.area > 5000);
    assert.equal(planes.length, 2);
    planes.forEach(f => near(f.surface.area, 6000 - 36 * Math.PI));
    near(stepPlaneGap(...planes.map(f => f.surface)), 5);
  }
  const host = { clientWidth: 960, clientHeight: 640, appendChild() {} };
  const view = new ModelViewer(host);
  view.setLoading(true);
  view.setEdges(true);
  // A hidden model tab has zero layout size while the worker keeps loading.
  host.clientWidth = host.clientHeight = 0;
  view.fitCanvas();
  assert.equal(view.camera.aspect, 1.5);
  const signal = new AbortController().signal;
  const source = cube.toString().replace("SURFACE_SIDE_STYLE('',(#379))", "SURFACE_SIDE_STYLE('',(#379,#383))")
    .replace(/ENDSEC;\s*END-ISO-10303-21;/, "#383=SURFACE_STYLE_RENDERING_WITH_PROPERTIES(.NORMAL_SHADING.,#382,(#384));\n" +
      "#384=SURFACE_STYLE_TRANSPARENT(0.65);\nENDSEC;\nEND-ISO-10303-21;");
  const [glass] = read(Buffer.from(source));
  stepAppearance(source, [glass]);
  near(glass.opacity, .35);
  glass.color = null;
  stepAppearance(source, [glass]);
  glass.color.forEach((c, i) => near(c, block.color[i]));
  near(glass.opacity, .35);
  const demo = new ModelViewer(host);
  demo.setEdges(true);
  await demo.append({ meshes: [glass, block, { ...block, faces: block.faces.map((f,i) => i ? f : {...f, opacity: .5}) }] }, signal);
  near(demo.objects[0].material.opacity, .35);
  assert.equal(demo.objects[0].material.depthWrite, false);
  const rgba = demo.objects[2].geometry.getAttribute("color");
  near(rgba.getW(block.indices[0]), .5);
  demo.setDisplayMode("Studio");
  assert.ok(demo.floor.visible && demo.objects[1].castShadow && !demo.objects[0].castShadow);
  demo.setDisplayMode("CAD");
  assert.ok(!demo.floor.visible && demo.edges[0].material.opacity > .9);
  demo.setDisplayMode("Original");
  assert.deepEqual(demo.objects[1].material.color.toArray(), block.color);
  demo.dispose();
  flush();
  console.log("PASS STEP RGB fallback, surface opacity, face alpha and display modes");
  const painted = { ...block, faces: block.faces.map((face, i) => i ? face : { ...face, color: [1, 0, 0] }) };
  await view.append({ meshes: [painted] }, signal);
  const position = view.camera.position.clone();
  host.clientWidth = host.clientHeight = 640;
  view.fitCanvas();
  assert.equal(view.camera.aspect, 1);
  flush();
  assert.equal(view.renderer.ratio, 1);
  assert.equal(view.edges.length, 0);
  view.setLoading(false);
  flush();
  assert.equal(view.renderer.ratio, 2);
  assert.equal(view.edges.length, 1);
  view.controls.dispatchEvent({ type: "start" });
  flush();
  assert.equal(view.renderer.ratio, 1);
  view.setKeepSharp(true);
  flush();
  assert.equal(view.renderer.ratio, 2);
  view.controls.dispatchEvent({ type: "end" });
  view.controls.dispatchEvent({ type: "start" });
  flush();
  assert.equal(view.renderer.ratio, 2);
  view.setKeepSharp(false);
  flush();
  assert.equal(view.renderer.ratio, 1);
  view.controls.dispatchEvent({ type: "end" });
  flush();
  assert.equal(view.renderer.ratio, 2);
  view.setEdges(false);
  assert.ok(view.camera.position.equals(position));
  const canvas = view.renderer.domElement;
  function pointer(type, button, pageX, pageY) {
    const target = type === "pointerdown" ? canvas : canvas.ownerDocument;
    target.dispatchEvent(Object.assign(new Event(type), { pointerType: "mouse", pointerId: 1, button, pageX, pageY }));
    flush();
  }
  view.setView("front");
  flush();
  const origin = view.controls.target.clone();
  const offset = () => view.camera.position.clone().sub(view.controls.target);
  const radius = offset().length();
  // Two full vertical turns, including both poles, without releasing the mouse.
  pointer("pointerdown", 0, 320, 320);
  for (let i = 1; i <= 16; i++) {
    pointer("pointermove", 0, 320, 320 + i * Math.PI * 40);
    near(offset().z / radius, Math.cos(i * Math.PI / 4));
    near(offset().length(), radius);
  }
  pointer("pointerup", 0, 320, 320 + 640 * Math.PI);
  pointer("pointerdown", 2, 320, 320);
  pointer("pointermove", 2, 380, 320);
  pointer("pointerup", 2, 380, 320);
  assert.ok(view.controls.target.distanceTo(origin) > 0);
  near(offset().length(), radius);
  canvas.dispatchEvent(Object.assign(new Event("wheel"), { deltaY: -100, deltaMode: 0 }));
  flush();
  assert.ok(offset().length() < radius);
  const beforeSelector = view.camera.position.clone(), pivot = view.controls.target.clone();
  const selector = view.beginOrientation();
  flush();
  assert.equal(new Set(selector.faces.map(face => face.direction.join())).size, 26);
  assert.equal(selector.faces.filter(face => face.visible).length, 13);
  assert.equal(selector.faces.filter(face => face.wing).length, 4);
  Object.assign(view.renderer.domElement, { width: 640, height: 640 });
  const preview = { width: 512, height: 512, getContext: () => ({
    clearRect() {}, drawImage() { preview.camera = view.renderer.lastCamera; },
  }) };
  selector.finish();
  flush();
  near(view.camera.position.distanceTo(beforeSelector), 0);
  near(view.controls.target.distanceTo(pivot), 0);
  for (const { direction, points } of selector.faces) {
    assert.equal(points.split(" ").length, [0, 8, 4, 6][direction.filter(Boolean).length]);
    const saved = view.camera.position.clone();
    view.previewOrientation(direction, preview);
    assert.equal(view.renderer.lastCamera, view.camera);
    near(view.camera.position.distanceTo(saved), 0);
    view.beginOrientation().finish(direction);
    flush();
    near(offset().normalize().distanceTo(offset().set(...direction).normalize()), 0);
    near(Math.abs(preview.camera.quaternion.dot(view.camera.quaternion)), 1);
    near(offset().length(), radius);
    near(view.camera.up.dot(offset().normalize()), 0);
  }
  console.log("PASS 26 view directions, camera fit and cancel after pan/zoom");
  view.setView("top");
  near(offset().normalize().y, 1);
  near(view.camera.up.z, -1);
  view.setView("right");
  near(offset().normalize().x, 1);
  near(view.camera.up.y, 1);
  view.setView("front");
  flush();
  console.log("PASS Trackball 720 degrees, pan, wheel zoom and presets");
  const start = block.indices[block.faces[0].first * 3] * 3;
  assert.deepEqual(Array.from(view.objects[0].geometry.getAttribute("color").array.slice(start, start + 3)), [1, 0, 0]);
  assert.throws(() => verifyStep([painted], [block]));
  view.camera.position.set(0, 0, 300);
  view.camera.lookAt(0, 0, 0);
  view.camera.updateMatrixWorld();
  view.group.updateMatrixWorld(true);
  const front = view.pick(320, 320);
  near(front.point.z, 100);
  near(front.area, 10000);
  for (const axis of ["x", "y", "z"]) {
    view.setSection(axis, 50, true);
    near(view.section.distanceToPoint(new THREE.Vector3(0, 0, 50)), 0);
    assert.equal(view.renderer.clippingPlanes.length, 1);
  }
  const back = view.pick(320, 320);
  near(back.point.z, 0);
  near(stepPlaneGap(front.surface, back.surface), 100);
  view.setSection("z", 50, false);
  near(view.pick(320, 320).point.z, 100);
  view.setSection(null, 0, false);
  assert.equal(view.renderer.clippingPlanes.length, 0);
  await view.append({ meshes: [sheet, sheet] }, signal);
  const groups = [[0], [1, 2]];
  view.setExplosion(80, groups);
  view.setEdges(true);
  flush();
  assert.ok(view.objects[0].position.length() > 0);
  // Aim the same ray at the exploded block. Its pick stays in model coordinates.
  view.camera.position.set(0, 0, 300).add(view.objects[0].position);
  view.camera.lookAt(view.objects[0].position);
  view.camera.updateMatrixWorld();
  view.objects[1].visible = view.objects[2].visible = false;
  near(view.pick(320, 320).point.distanceTo(front.point), 0);
  view.objects[1].visible = view.objects[2].visible = true;
  assert.ok(view.objects[1].position.equals(view.objects[2].position));
  assert.ok(view.edges[1].position.equals(view.objects[1].position));
  const before = view.objects[1].position.clone();
  view.setExplosion(10, groups);
  view.setExplosion(80, groups);
  assert.ok(view.objects[1].position.equals(before));
  const output = mergeStep([cube, plate], { name: "Original", files: [{ name: "Cube" }, { name: "Plate" }] });
  const exported = read(output);
  verifyStep([block, sheet], exported);
  // Large assemblies skip optional analytic surface extraction.
  const large = Buffer.alloc(24 * 1024 * 1024 + 1, 32);
  large.set(output);
  const largeExport = read(large);
  assert.ok(largeExport[1].faces.every(face => !face.surface));
  verifyStep([block, sheet], largeExport);
  const quad = { ...block, positions: new Float32Array([0,0,0, 1,0,0, 1,1,0, 0,1,0]),
    indices: new Uint32Array([0,1,2, 0,2,3]), faces: [{ first: 0, last: 1 }] };
  const flipped = { ...quad, indices: new Uint32Array([0,1,3, 1,2,3]) };
  verifyStep([quad], [flipped]);
  quad.positions[8] = 1;
  assert.throws(() => verifyStep([quad], [flipped], ["elbow.step"]), /elbow.step.*lưới tam giác/);
  const cylinder = exported[1].faces.find(face => face.surface?.diameter);
  const tri = cylinder.first * 3;
  const indices = exported[1].indices;
  [indices[tri], indices[tri + 1]] = [indices[tri + 1], indices[tri]];
  assert.throws(() => verifyStep([block, sheet], exported), /không khớp/);
  view.setExplosion(0, groups);
  for (const obj of [...view.objects, ...view.edges]) near(obj.position.length(), 0);
  const last = view.objects[2], edge = view.edges[2];
  view.removeParts(new Set([1]));
  assert.equal(view.objects[1], last);
  assert.equal(last.userData.index, 1);
  assert.equal(view.edges[1], edge);
  view.dispose();
  // Compare CPU work before the first view, excluding parsing and real GPU draws.
  for (const progressive of [false, true]) {
    const viewer = new ModelViewer(host);
    viewer.setLoading(progressive);
    viewer.setEdges(true);
    const startTime = performance.now();
    await viewer.append({ meshes: Array(100).fill(sheet) }, signal);
    flush();
    const first = performance.now() - startTime;
    assert.equal(viewer.edges.length, progressive ? 0 : 100);
    viewer.setLoading(false);
    flush(100); // At least one mesh per frame, even on a slow CPU.
    assert.equal(viewer.edges.length, 100);
    console.log(progressive ? "Deferred" : "Immediate", "100 plates before edges/refinement", Math.round(first),
      "ms, total", Math.round(performance.now() - startTime), "ms");
    viewer.dispose();
  }
  console.log("PASS: cube, four holes, two tessellations, clipping, picking, grouped explosion, reset and STEP round-trip");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
