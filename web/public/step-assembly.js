// STEP Part 21 product relationships. OCCT sometimes flattens several product
// levels into one mesh list, so recover the missing levels before display.
const stepStrings = /'(?:[^']|'')*'/g;
function stepName(text) {
  return text.slice(1, -1).replace(/''/g, "'").replace(/\\X2\\([\da-f]+)\\X0\\/gi,
    (_, hex) => hex.replace(/[\da-f]{4}/gi, n => String.fromCharCode(parseInt(n, 16)))).trim();
}
function stepIndex(text, full) {
  const records = new Map(), children = new Map(), shapes = new Map(), nested = new Set(), documents = new Map();
  const links = [];
  const pattern = /#(\d+)\s*=\s*((?:[^';]|'(?:[^']|'')*')*);/g;
  for (const [, key, value] of text.matchAll(pattern)) {
    const id = Number(key);
    const kind = /^\w*/.exec(value)[0].toUpperCase();
    if (!full && !/^(PRODUCT|PRODUCT_DEFINITION|PRODUCT_DEFINITION_FORMATION.*|PRODUCT_DEFINITION_SHAPE|NEXT_ASSEMBLY_USAGE_OCCURRENCE|SHAPE_DEFINITION_REPRESENTATION)$/.test(kind)) continue;
    const refs = Array.from(value.replace(stepStrings, "").matchAll(/#(\d+)/g), m => +m[1]);
    records.set(id, { value, kind, refs });
    if (kind === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") {
      const list = children.get(refs[0]) ?? [];
      list.push({ id, product: refs[1] });
      children.set(refs[0], list);
      nested.add(refs[1]);
    }
    if (kind === "DOCUMENT_FILE") {
      const name = value.match(stepStrings)?.map(stepName).find(s => /\.ste?p$/i.test(s));
      if (name) documents.set(id, name);
    }
    if (kind === "APPLIED_DOCUMENT_REFERENCE") links.push(refs);
  }
  for (const { kind, refs } of records.values()) {
    if (kind !== "SHAPE_DEFINITION_REPRESENTATION") continue;
    const product = records.get(refs[0])?.refs[0];
    if (records.get(product)?.kind === "PRODUCT_DEFINITION") shapes.set(product, refs[1]);
  }
  const roots = [...shapes.keys()].filter(id => !nested.has(id));
  return { records, roots, children, shapes, documents, links };
}

self.stepBranches = function (text, meshes) {
  if (!/NEXT_ASSEMBLY_USAGE_OCCURRENCE/i.test(text)) return;
  const { records, roots, children } = stepIndex(text, false);
  const leaves = [];
  function visit(product, path, ancestors) {
    if (ancestors.length > 64 || leaves.length >= meshes.length) throw new Error("Ambiguous STEP tree");
    const formation = records.get(product)?.refs[0];
    const item = records.get(records.get(formation)?.refs[0]);
    const labels = item?.value.match(stepStrings)?.map(stepName);
    const name = labels?.[1] || labels?.[0];
    const list = children.get(product);
    if (!list) { leaves.push({ name, ancestors }); return; }
    const next = [...ancestors, { id: path, name: name || "Cụm #" + product }];
    for (const usage of list) visit(usage.product, path + "/" + usage.id, next);
  }
  for (const root of roots) visit(root, String(root), []);
  if (leaves.length !== meshes.length) return;
  // Prefer the actual product name over position when OCCT changes order.
  const byName = new Map();
  for (const leaf of leaves) {
    const list = byName.get(leaf.name) ?? [];
    list.push(leaf);
    byName.set(leaf.name, list);
  }
  const mapped = meshes.map(mesh => byName.get(mesh.name)?.shift());
  if (mapped.some(leaf => !leaf)) return;
  meshes.forEach((mesh, i) => { mesh.ancestors = mapped[i].ancestors; });
};

// Resolve AP214 DOCUMENT_FILE proxies by connecting their original placement
// relations to the referenced product and shape. Never modify files on disk.
self.resolveStep = async function (bytes, read) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const decode = data => decoder.decode(data).replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//g, s => s.startsWith("/") ? " " : s);
  let text;
  try { text = decode(bytes); }
  catch {
    if (/DOCUMENT_FILE\s*\(/i.test(new TextDecoder().decode(bytes))) throw new Error("Mã hóa liên kết STEP chưa hỗ trợ.");
    return { bytes };
  }
  if (!/DOCUMENT_FILE\s*\(/i.test(text)) return { bytes, text, references: [] };
  const cache = new Map(), visiting = new Set(), output = [];
  let next = 1, total = bytes.byteLength;
  const schema = s => /FILE_SCHEMA\s*\(\s*\(\s*'(\w+)/i.exec(s)?.[1]?.toUpperCase();
  function number(value, ids) {
    return value.replace(/'(?:[^']|'')*'|#(\d+)/g, (token, id) => {
      if (!id) return token;
      if (!ids.has(+id)) throw new Error("STEP có tham chiếu thiếu " + token);
      return "#" + ids.get(+id);
    });
  }
  async function append(source, file) {
    if (!schema(source) || schema(source) !== schema(text)) throw new Error("Khác chuẩn STEP: " + file);
    const { records, roots, shapes, links, documents } = stepIndex(source, true);
    if (roots.length !== 1) throw new Error("Không xác định được cụm gốc: " + file);
    const ids = new Map(), omit = new Set(), proxies = new Map();
    for (const [id, record] of records) {
      ids.set(id, next++);
      if (["DOCUMENT_FILE", "EXTERNAL_SOURCE", "APPLIED_DOCUMENT_REFERENCE"].includes(record.kind)) omit.add(id);
    }
    for (const [doc, ...products] of links) {
      const name = documents.get(doc);
      if (!name || !products.length) throw new Error("Liên kết STEP chưa hỗ trợ: " + file);
      if (visiting.has(name) || visiting.size >= 24) throw new Error("Liên kết STEP lặp hoặc quá sâu: " + name);
      if (!cache.has(name)) {
        visiting.add(name);
        const data = await read(name);
        total += data.byteLength;
        if (total > 200 * 1024 * 1024 || cache.size >= 512) throw new Error("Cụm liên kết vượt giới hạn 200 MB hoặc 512 file.");
        cache.set(name, await append(decode(data), name));
        visiting.delete(name);
      }
      for (const product of products) {
        const rep = shapes.get(product);
        if (!rep || roots.includes(product) || proxies.has(product)) throw new Error("Liên kết không rõ vị trí: " + name);
        proxies.set(product, cache.get(name).product);
        proxies.set(rep, cache.get(name).rep);
        omit.add(product);
        omit.add(rep);
      }
    }
    if (omit.size && !proxies.size) throw new Error("Không xác định được liên kết STEP: " + file);
    // Remove metadata that depends on the old document proxies, retaining NAUO and transforms.
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, { kind, refs }] of records) {
        if (omit.has(id) || kind === "NEXT_ASSEMBLY_USAGE_OCCURRENCE" || !kind) continue;
        if (refs.some(ref => omit.has(ref))) { omit.add(id); changed = true; }
      }
    }
    for (const [id, target] of proxies) ids.set(id, target);
    for (const id of omit) if (!proxies.has(id)) ids.delete(id);
    for (const [id, { value }] of records) {
      if (!omit.has(id)) output.push("#" + ids.get(id) + "=" + number(value, ids) + ";");
    }
    return { product: ids.get(roots[0]), rep: ids.get(shapes.get(roots[0])) };
  }
  await append(text, "STEP");
  const header = /^([\s\S]*?ENDSEC\s*;\s*DATA\s*;)/i.exec(text)?.[1];
  if (!header) throw new Error("Thiếu phần DATA của STEP.");
  const joined = [header, ...output, "ENDSEC;", "END-ISO-10303-21;"].join("\n");
  return { text: joined, bytes: new TextEncoder().encode(joined), references: [...cache.keys()] };
};
