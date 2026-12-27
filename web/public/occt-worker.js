// Classic worker so the bundled Emscripten script can use importScripts.
const base = "/app/vendor/occt/";
importScripts(base + "occt-import-js.js");
importScripts("/app/step-surfaces.js");
importScripts("/app/step-assembly.js");
importScripts("/app/native-step.js");
let engine;
let receive;
self.onmessage = async ({ data }) => {
  if (receive) {
    const reply = receive;
    receive = null;
    reply(data);
    return;
  }
  let { bytes, iges } = data;
  try {
    let assembly;
    if (!iges) {
      try {
        assembly = await self.resolveStep(bytes, name => new Promise((resolve, reject) => {
          receive = reply => reply.error ? reject(new Error(reply.error)) : resolve(reply.bytes);
          self.postMessage({ reference: name });
        }));
        bytes = assembly.bytes;
      } catch (error) {
        self.postMessage({ error: error.message });
        return;
      }
    }
    let result;
    if (!iges && data.packet?.byteLength && !assembly?.references?.length) {
      try { result = self.decodeNativeStep(data.packet); } catch { /* Invalid packet: use WASM. */ }
    } else if (!data.packet && data.native && !iges && bytes.byteLength <= 500 * 1024 * 1024) {
      try {
        const response = await fetch("/api/step-engine", {
          method: "POST", body: bytes, redirect: "error", signal: AbortSignal.timeout(bytes.byteLength > 32 * 1024 * 1024 ? 300000 : 30000),
        });
        if (response.ok) result = self.decodeNativeStep(await response.arrayBuffer());
      } catch { /* Native unavailable, busy or incompatible. Use the local WASM reader. */ }
    }
    if (result?.meshes.some(m => !m.attributes.position.array.length || !m.index.array.length)) result = undefined;
    const native = !!result;
    if (!result) {
      const occt = await (engine ??= self.occtimportjs({ locateFile: name => base + name }));
      const params = { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001, angularDeflection: 0.5 };
      // The bounding box grows when parts are grouped. Compare both sides
      // at a constant 0.05 mm deflection, independent of assembly size.
      if (data.verify) {
        params.linearDeflectionType = "absolute_value";
        params.linearDeflection = 0.05;
      }
      const read = input => occt.ReadStepFile(input, params);
      result = iges ? occt.ReadIgesFile(bytes, params) : self.readStepBatches(assembly?.text, read) ?? read(bytes);
    }
    if (!result.success) throw new Error("Invalid model");
    if (result.meshes.length && !result.meshes.some(m => m.attributes.position.array.length && m.index?.array.length)) {
      self.postMessage({ error: "Đọc được danh sách chi tiết nhưng không tạo được lưới 3D. Hãy thử mở từng cụm nhỏ hơn." });
      return;
    }
    const paths = new Map();
    function visit(node, path, ancestors) {
      const names = node.name ? [...ancestors, node.name] : ancestors;
      node.meshes?.forEach((index, slot) => paths.set(index, { occurrence: path + ":" + slot, names }));
      node.children?.forEach((child, i) => visit(child, path + "/" + i, names));
    }
    if (result.root) visit(result.root, "root", []);
    const transfers = [bytes.buffer];
    const meshes = result.meshes.map((mesh, i) => {
      const floats = array => array instanceof Float32Array ? array : new Float32Array(array);
      const positions = floats(mesh.attributes.position.array);
      const normals = mesh.attributes.normal ? floats(mesh.attributes.normal.array) : null;
      const indices = mesh.index ? (mesh.index.array instanceof Uint32Array ? mesh.index.array : new Uint32Array(mesh.index.array)) : null;
      transfers.push(positions.buffer);
      if (normals) transfers.push(normals.buffer);
      if (indices) transfers.push(indices.buffer);
      return { ...paths.get(i), native, name: mesh.name || "Part " + (i + 1), positions, normals, indices, color: mesh.color ?? null, faces: mesh.brep_faces ?? [] };
    });
    if (!iges) self.attachStepSurfaces(bytes, meshes);
    if (assembly?.text) {
      try { self.stepBranches(assembly.text, meshes); } catch { /* Keep the OCCT tree for ambiguous products. */ }
      try { self.stepAppearance(assembly.text, meshes); } catch { /* Retain OCCT colors for unsupported styles. */ }
    }
    self.postMessage({ meshes, source: bytes, references: assembly?.references, roots: result.root?.children?.map(node => node.name) }, transfers);
  } catch {
    self.postMessage({ meshes: null });
  }
};
