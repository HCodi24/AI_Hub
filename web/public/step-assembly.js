// STEP Part 21 product relationships. OCCT sometimes flattens several product
// levels into one mesh list, so recover the missing levels before display.
const stepStrings = /'(?:[^']|'')*'/g;

// OCCT's STEP writer places a solid's geometry immediately after its definition.
// Keep the product tree and transforms in every pass, partition only those blocks.
self.readStepBatches = function (text, read, limit = 27 * 1024 * 1024) {
  if (!text || text.length <= 2 * limit || !text.slice(0, 2048).includes("Open CASCADE STEP processor")) return;
  // Reused products can have more occurrences than solid definitions.
  const usages = new Set();
  for (const m of text.matchAll(/= NEXT_ASSEMBLY_USAGE_OCCURRENCE\([^;]*?#\d+,\s*#(\d+)/g)) {
    if (usages.has(m[1])) return;
    usages.add(m[1]);
  }
  const reps = [], solids = [];
  const pattern = /^#(\d+) = (?:ADVANCED_BREP_)?SHAPE_REPRESENTATION\('',\(\s*(#\d+),([^;]+?)\)\s*,\s*(#\d+)\s*\);/gm;
  for (const m of text.matchAll(pattern)) {
    const ids = m[3].match(/#\d+/g);
    if (!ids || !text.startsWith(ids[0] + " = MANIFOLD_SOLID_BREP", text.indexOf("\n", m.index + m[0].length) + 1)) continue;
    const end = text.indexOf("\n" + m[4] + " = ", m.index);
    if (end < 0 || m.index < (reps.at(-1)?.end ?? 0)) return;
    const parts = [];
    let cursor = m.index;
    for (const id of ids) {
      cursor = text.indexOf("\n" + id + " = MANIFOLD_SOLID_BREP", cursor);
      if (cursor < 0 || cursor >= end) return;
      parts.push({ id, start: cursor, end });
    }
    parts.forEach((p, i) => { p.end = parts[i + 1]?.start ?? end; });
    solids.push(...parts);
    reps.push({ start: m.index, end, parts, id: m[1], axis: m[2], context: m[4], advanced: m[0].includes("ADVANCED_BREP_") });
  }
  if (!solids.length || solids.length !== text.match(/= MANIFOLD_SOLID_BREP\(/g)?.length) return;
  let batch = 0, size = 0;
  for (const p of solids) {
    if (size && size + p.end - p.start > limit) { batch++; size = 0; }
    p.batch = batch;
    size += p.end - p.start;
  }
  if (!batch) return;
  const root = { name: "", meshes: [], children: [] }, meshes = [];
  for (let i = 0; i <= batch; i++) {
    const chunks = [], omitted = new Set();
    let cursor = 0;
    for (const rep of reps) {
      chunks.push(text.slice(cursor, rep.start));
      const keep = rep.parts.filter(p => p.batch === i);
      const kind = keep.length && rep.advanced ? "ADVANCED_BREP_SHAPE_REPRESENTATION" : "SHAPE_REPRESENTATION";
      chunks.push("#" + rep.id + " = " + kind + "('',(" + [rep.axis, ...keep.map(p => p.id)].join(",") + ")," + rep.context + ");");
      for (const p of rep.parts) {
        if (p.batch === i) chunks.push(text.slice(p.start, p.end));
        else omitted.add(p.id);
      }
      cursor = rep.end;
    }
    const removed = new Set();
    const tail = text.slice(cursor).replace(/(#\d+) = STYLED_ITEM\([^;]*?,\s*(#\d+)\s*\);/g, (row, id, target) => {
      if (!omitted.has(target)) return row;
      removed.add(id);
      return "";
    }).replace(/(#\d+ = MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION\('',\()([^;]+?)(\)\s*,\s*#\d+\s*\);)/g,
      (_, head, list, end) => {
        const ids = list.match(/#\d+/g).filter(id => !removed.has(id));
        return ids.length ? head + ids.join(",") + end : "";
      });
    chunks.push(tail);
    const result = read(new TextEncoder().encode(chunks.join("")));
    if (!result.success || result.meshes.length !== solids.filter(p => p.batch === i).length ||
        result.meshes.some(m => !m.attributes.position.array.length || !m.index.array.length)) return;
    function merge(to, from) {
      to.name = from.name;
      for (const index of from.meshes) to.meshes.push(meshes.push(result.meshes[index]) - 1);
      const used = new Set();
      for (const child of from.children) {
        let next = to.children.find(n => n.name === child.name && !used.has(n));
        if (!next) to.children.push(next = { name: child.name, meshes: [], children: [] });
        used.add(next);
        merge(next, child);
      }
    }
    merge(root, result.root);
  }
  if (meshes.length === solids.length) return { root, meshes, success: true };
};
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
    if (full === "styles" && !/^(PRODUCT|PRODUCT_DEFINITION.*|SHAPE_DEFINITION_REPRESENTATION|.*SHAPE_REPRESENTATION|NEXT_ASSEMBLY_USAGE_OCCURRENCE|MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|SHELL_BASED_SURFACE_MODEL|STYLED_ITEM|OVER_RIDING_STYLED_ITEM|PRESENTATION_STYLE_.*|SURFACE_STYLE_.*|SURFACE_SIDE_STYLE|FILL_AREA_STYLE.*|COLOUR_RGB|DRAUGHTING_PRE_DEFINED_COLOUR)$/.test(kind)) continue;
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

// Both OCCT readers expose linear RGB but omit STEP surface transparency.
self.stepAppearance = function (text, meshes) {
  if (!/STYLED_ITEM\s*\(/i.test(text) ||
      (!/SURFACE_STYLE_TRANSPARENT/i.test(text) && meshes.every(m => m.color && m.faces.every(f => f.color)))) return;
  const { records, shapes, roots, children } = stepIndex(text, "styles");
  const byProduct = new Map();
  const styles = new Map(), products = new Map();
  const linear = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  const palette = new Map(Object.entries({
    black: [0,0,0], white: [1,1,1], red: [1,0,0], green: [0,1,0], blue: [0,0,1],
    yellow: [1,1,0], magenta: [1,0,1], cyan: [0,1,1],
  }));
  for (const { kind, refs } of records.values()) {
    // Overrides end with the styled face followed by the inherited style.
    const target = kind === "OVER_RIDING_STYLED_ITEM" ? -2 : -1;
    if ((kind !== "STYLED_ITEM" && target === -1) || refs.length <= -target) continue;
    const todo = refs.slice(0, target), seen = new Set(), style = {};
    while (todo.length && seen.size < 128) {
      const id = todo.pop(), r = records.get(id);
      if (!r || seen.has(id)) continue;
      seen.add(id);
      if (r.kind === "COLOUR_RGB") {
        const rgb = r.value.replace(stepStrings, "").split(",").slice(1).map(s => Number(s.replace(")", "")));
        if (rgb.length === 3 && rgb.every(v => v >= 0 && v <= 1)) style.color = rgb.map(v => Math.fround(linear(v)));
      } else if (r.kind === "DRAUGHTING_PRE_DEFINED_COLOUR") {
        style.color = palette.get(r.value.match(stepStrings)?.map(stepName)[0]?.toLowerCase());
      } else if (r.kind === "SURFACE_STYLE_TRANSPARENT") {
        const t = Number(r.value.slice(r.value.indexOf("(") + 1, r.value.lastIndexOf(")")));
        if (t >= 0 && t <= 1) style.opacity = 1 - t;
      } else if (/^(PRESENTATION_STYLE_|SURFACE_SIDE_STYLE|SURFACE_STYLE_(USAGE|FILL_AREA|RENDERING)|FILL_AREA_STYLE)/.test(r.kind)) {
        for (const ref of r.refs) todo.push(ref);
      }
    }
    if (style.color || style.opacity != null) styles.set(refs.at(target), style);
  }
  for (const [product, rep] of shapes) {
    const formation = records.get(product)?.refs[0];
    const names = records.get(records.get(formation)?.refs[0])?.value.match(stepStrings)?.map(stepName);
    const name = names?.[1] || names?.[0];
    const solids = records.get(rep)?.refs.filter(id => /^(MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|SHELL_BASED_SURFACE_MODEL)$/.test(records.get(id)?.kind)) ?? [];
    const solid = solids.length === 1 ? solids[0] : undefined;
    byProduct.set(product, { name, solids });
    const style = styles.get(solid) ?? styles.get(records.get(solid)?.refs[0]) ?? styles.get(rep);
    if (name) products.set(name, products.has(name) ? null : style);
  }
  // OCCT omits sub-solid names for multi-solid products. Use occurrence order
  // only when every named neighbour and the total count agree with the tree.
  const order = [];
  let visits = 0;
  function collect(product, depth) {
    if (depth > 128 || order.length > meshes.length || ++visits > shapes.size + meshes.length * 2) return;
    const entry = byProduct.get(product);
    if (!entry) return;
    for (const id of entry.solids) order.push({ name: entry.name, id });
    for (const child of children.get(product) ?? []) collect(child.product, depth + 1);
  }
  for (const root of roots) collect(root, 0);
  const aligned = order.length === meshes.length && order.every((item, i) =>
    meshes[i].name === item.name || meshes[i].name === "Part " + (i + 1));
  for (const [i, mesh] of meshes.entries()) {
    const style = (aligned ? styles.get(order[i].id) : null) ?? products.get(mesh.name) ??
      mesh.ancestors?.slice().reverse().map(a => products.get(a.name)).find(Boolean);
    mesh.color ??= style?.color ?? null;
    if (style?.opacity != null) mesh.opacity = style.opacity;
    for (const face of mesh.faces) {
      const tint = styles.get(face.surface?.id);
      if (!tint) continue;
      if (tint.color) face.color ??= tint.color;
      if (tint.opacity != null) face.opacity = tint.opacity;
    }
  }
};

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
