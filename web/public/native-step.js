// Binary counterpart of native/step.cpp. Keep one position/index buffer per mesh.
self.decodeNativeStep = function (buffer) {
  const view = new DataView(buffer), decoder = new TextDecoder(), meshes = [];
  let offset = 0;
  function word() {
    const n = view.getUint32(offset, true);
    offset += 4;
    return n;
  }
  function text() {
    const size = word();
    const value = decoder.decode(new Uint8Array(buffer, offset, size));
    offset += Math.ceil(size / 4) * 4;
    return value;
  }
  function color() {
    if (!word()) return null;
    offset += 24;
    return [24, 16, 8].map(back => view.getFloat64(offset - back, true));
  }
  function mesh() {
    const name = text(), rgb = color(), faces = [], chunks = [];
    let vertices = 0, indices = 0, hasNormals = true;
    while (word()) {
      const tint = color(), p = word(), n = word(), t = word();
      if (p % 12 || n % 12 || t % 12 || offset + p + n + t > buffer.byteLength) throw Error("STEP face");
      if (p !== n) hasNormals = false;
      chunks.push({ offset, p, n, t, vertices, indices });
      faces.push({ first: indices / 3, last: (indices + t / 4) / 3 - 1, color: tint });
      vertices += p / 12;
      indices += t / 4;
      offset += p + n + t;
    }
    const attributes = { position: { array: new Float32Array(vertices * 3) } };
    if (hasNormals) attributes.normal = { array: new Float32Array(vertices * 3) };
    const array = new Uint32Array(indices);
    for (const { offset: start, p, n, t, vertices: base, indices: at } of chunks) {
      attributes.position.array.set(new Float32Array(buffer, start, p / 4), base * 3);
      if (hasNormals) attributes.normal.array.set(new Float32Array(buffer, start + p, n / 4), base * 3);
      const local = new Uint32Array(buffer, start + p + n, t / 4);
      for (let i = 0; i < local.length; i++) {
        if (local[i] >= p / 12) throw Error("STEP index");
        array[at + i] = base + local[i];
      }
    }
    return { name, color: rgb, attributes, index: { array }, brep_faces: faces };
  }
  function node(depth) {
    if (depth > 128) throw Error("STEP depth");
    const value = { name: text(), meshes: [], children: [] };
    while (word()) value.meshes.push(meshes.push(mesh()) - 1);
    for (let i = word(); i > 0; i--) value.children.push(node(depth + 1));
    return value;
  }
  if (word() !== 1) throw Error("STEP version");
  const root = node(0);
  if (offset !== buffer.byteLength || !meshes.length) throw Error("STEP result");
  return { success: true, root, meshes };
};
