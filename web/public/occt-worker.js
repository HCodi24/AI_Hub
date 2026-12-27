// Classic worker so the bundled Emscripten script can use importScripts.
const base = "/app/vendor/occt/";
importScripts(base + "occt-import-js.js");
importScripts("/app/step-surfaces.js");
importScripts("/app/step-assembly.js");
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
    const occt = await (engine ??= self.occtimportjs({ locateFile: name => base + name }));
    const params = { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001, angularDeflection: 0.5 };
    const result = iges ? occt.ReadIgesFile(bytes, params) : occt.ReadStepFile(bytes, params);
    if (!result.success) throw new Error("Invalid model");
    const paths = new Map();
    function visit(node, path, ancestors) {
      const names = node.name ? [...ancestors, node.name] : ancestors;
      node.meshes?.forEach((index, slot) => paths.set(index, { occurrence: path + ":" + slot, names }));
      node.children?.forEach((child, i) => visit(child, path + "/" + i, names));
    }
    if (result.root) visit(result.root, "root", []);
    const transfers = [bytes.buffer];
    const meshes = result.meshes.map((mesh, i) => {
      const positions = new Float32Array(mesh.attributes.position.array);
      const normals = mesh.attributes.normal ? new Float32Array(mesh.attributes.normal.array) : null;
      const indices = mesh.index ? new Uint32Array(mesh.index.array) : null;
      transfers.push(positions.buffer);
      if (normals) transfers.push(normals.buffer);
      if (indices) transfers.push(indices.buffer);
      return { ...paths.get(i), name: mesh.name || "Part " + (i + 1), positions, normals, indices, color: mesh.color ?? null, faces: mesh.brep_faces ?? [] };
    });
    if (!iges) self.attachStepSurfaces(bytes, meshes);
    if (assembly?.text) {
      try { self.stepBranches(assembly.text, meshes); } catch { /* Keep the OCCT tree for ambiguous products. */ }
    }
    self.postMessage({ meshes, source: bytes, references: assembly?.references, roots: result.root?.children?.map(node => node.name) }, transfers);
  } catch {
    self.postMessage({ meshes: null });
  }
};
