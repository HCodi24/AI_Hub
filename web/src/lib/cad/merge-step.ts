import type { ModelMesh, ModelReader } from "./load-model";
import type { StepGroup } from "./assembly-parts";

// Ignore only flat internal edges. Keep directed boundaries and creases even
// when optional STEP surface metadata is unavailable (assemblies > 24 MiB).
function sameTriangulation(a: ModelMesh, b: ModelMesh) {
  const left = a.indices, right = b.indices;
  if (!left || !right) return left === right;
  if (left.every((v, i) => v === right[i])) return true;
  function boundary(indices: Uint32Array, start: number, end: number) {
    const edges = new Map<string, number[]>();
    const p = a.positions;
    for (let i = start; i < end; i += 3) {
      const u = indices[i] * 3, v = indices[i + 1] * 3, w = indices[i + 2] * 3;
      const ax = p[v] - p[u], ay = p[v+1] - p[u+1], az = p[v+2] - p[u+2];
      const bx = p[w] - p[u], by = p[w+1] - p[u+1], bz = p[w+2] - p[u+2];
      const nx = ay*bz - az*by, ny = az*bx - ax*bz, nz = ax*by - ay*bx;
      const length = Math.hypot(nx, ny, nz);
      if (!length) return null;
      const normal = [nx / length, ny / length, nz / length];
      for (let k = 0; k < 3; k++) {
        const x = indices[i + k], y = indices[i + (k + 1) % 3];
        const key = x + ":" + y, reverse = y + ":" + x;
        if (edges.has(key)) return null;
        const adjacent = edges.get(reverse);
        if (adjacent && adjacent.every((n, j) => Math.abs(n - normal[j]) <= 1e-7)) edges.delete(reverse);
        else edges.set(key, normal);
      }
    }
    return edges;
  }
  let cursor = 0;
  for (const [i, face] of a.faces.entries()) {
    const other = b.faces[i];
    const end = (face.last + 1) * 3;
    if (face.first * 3 !== cursor || face.first !== other.first || face.last !== other.last) return false;
    if (left.subarray(cursor, end).some((v, j) => v !== right[cursor + j])) {
      if (face.surface && other.surface && (face.surface.diameter !== other.surface.diameter
        || face.surface.area !== other.surface.area)) return false;
      const x = boundary(left, cursor, end), y = boundary(right, cursor, end);
      if (!x?.size || !y || x.size !== y.size) return false;
      for (const [edge, normal] of x) {
        const otherNormal = y.get(edge);
        if (!otherNormal || normal.some((n, j) => Math.abs(n - otherNormal[j]) > 1e-7)) return false;
      }
    }
    cursor = end;
  }
  return cursor === left.length;
}

class TessellationMismatch extends Error {}

// OCCT may reorder the files when grouping. Match occurrences one-to-one,
// including world-space coordinates, triangle winding and colour.
export function verifyStep(expected: ModelMesh[], actual: ModelMesh[], sources?: string[]) {
  if (!expected.length || expected.length !== actual.length) throw new Error("Số chi tiết sau khi xuất không khớp.");
  const remaining = new Set(actual);
  const reasons = ["tên", "số đỉnh hoặc tam giác", "số mặt", "màu chi tiết", "màu mặt", "tọa độ đỉnh", "lưới tam giác"];
  for (const [index, input] of expected.entries()) {
    let stage = 0;
    let found = false;
    for (const output of remaining) {
      if (input.name !== output.name && !(/^Part \d+$/.test(input.name) && /^Part \d+$/.test(output.name))) continue;
      stage = Math.max(stage, 1);
      if (input.positions.length !== output.positions.length || input.indices?.length !== output.indices?.length) continue;
      stage = Math.max(stage, 2);
      if (input.faces.length !== output.faces.length) continue;
      stage = Math.max(stage, 3);
      if (String(input.color) !== String(output.color)) continue;
      stage = Math.max(stage, 4);
      if (input.faces.some((face, i) => String(face.color ?? input.color) !== String(output.faces[i].color ?? output.color))) continue;
      stage = Math.max(stage, 5);
      if (!input.positions.every((v, i) => v === output.positions[i])) continue;
      stage = 6;
      if (!sameTriangulation(input, output)) continue;
      remaining.delete(output);
      found = true;
      break;
    }
    if (!found) {
      const message = (sources?.[index] ?? input.name) + " — " + reasons[stage] + " không khớp sau khi xuất.";
      if (stage === 1 || stage >= 5) throw new TessellationMismatch(message);
      throw new Error(message);
    }
  }
}

// Keep the original B-reps, placements and assembly links. Each DATA section
// gets its own ID range so references never cross between source files.
export type AssemblyOptions = {
  name: string;
  files: { name: string; group?: string; visible?: boolean[] }[];
};

export function stepExportName(value: string) {
  const title = value.trim().replace(/(?:\.(?:mscad|ste?p))+$/i, "").trim()
    .replace(/[<>:"/\\|?*\p{Cc}]+/gu, "-").slice(0, 150).replace(/[. ]+$/, "");
  return title || "Bản vẽ";
}

// Native and WASM OCCT can tessellate the same B-rep differently. A large
// assembly or a busy native reader can fall back to WASM even on desktop.
export async function verifyStepSources(reader: ModelReader, groups: StepGroup[],
  files: AssemblyOptions["files"], actual: ModelMesh[], exported?: Uint8Array) {
  try {
    await compareSources(reader, groups, files, actual, false);
  } catch (error) {
    if (!(error instanceof TessellationMismatch) || !exported) throw error;
    // Re-read the exact bytes to be saved. Worker transfers must not detach them.
    const fixed = await reader.read(exported.slice(), "assembly.step", "verify");
    await compareSources(reader, groups, files, fixed.meshes, true);
  }
}

async function compareSources(reader: ModelReader, groups: StepGroup[],
  files: AssemblyOptions["files"], actual: ModelMesh[], fixed: boolean) {
  const expected: ModelMesh[] = [];
  const sources: string[] = [];
  for (const [i, group] of groups.entries()) {
    const mask = files[i].visible?.includes(false) ? files[i].visible : undefined;
    let meshes = group.meshes;
    if (!meshes?.length || !group.source) throw new Error("Thiếu dữ liệu " + group.file);
    // MSCAD preview meshes carry display names and colours, and may combine several solids.
    // Check the actual STEP sources with the same tolerance as the exported assembly.
    const projectPart = group.partName !== undefined;
    if (fixed || projectPart || (meshes[0].native && !actual[0]?.native)) {
      const original = meshes;
      meshes = (await reader.read(group.source.slice(), group.file, fixed || projectPart ? "verify" : false)).meshes;
      if (((!projectPart || mask) && meshes.length !== original.length) || (mask && meshes.some((mesh, j) =>
        mesh.occurrence !== original[j].occurrence || mesh.name !== original[j].name))) {
        throw new Error("Không khớp danh sách chi tiết của " + group.file);
      }
    }
    meshes.forEach((mesh, j) => {
      if (mask && !mask[j]) return;
      expected.push(mesh);
      sources.push(group.file + " · chi tiết " + (j + 1));
    });
  }
  verifyStep(expected, actual, sources);
}

export function mergeStep(files: Uint8Array[], assembly?: AssemblyOptions): Uint8Array<ArrayBuffer> {
  if (!files.length) throw new Error("Không có file STEP để xuất.");
  if (assembly && (files.length !== assembly.files.length || !assembly.name.trim())) throw new Error("Thiếu tên hoặc dữ liệu cụm STEP.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let schema = "";
  let offset = 0;
  const roots: Root[][] = [];
  const sections = files.map((bytes, index) => {
    const source = decoder.decode(bytes);
    // Ignore comments and quoted strings when locating section boundaries.
    const tokens = /'(?:[^']|'')*'|\/\*[\s\S]*?\*\/|[A-Z_][A-Z_0-9]*\s*;|#\d+|['"]/gi;
    let start = -1;
    let end = -1;
    let max = 0;
    const ids = new Set<number>();
    const refs = new Set<number>();
    const invalid = () => new Error("File STEP thứ " + (index + 1) + " có cấu trúc chưa hỗ trợ.");
    const changes: string[] = [];
    let cursor = 0;
    for (const match of source.matchAll(tokens)) {
      const token = match[0];
      const at = match.index;
      if (token === "'" || token === '"') throw invalid();
      if (token.startsWith("'") || token.startsWith("/")) continue;
      if (token.startsWith("#")) {
        if (start < 0 || end >= 0) throw invalid();
        const id = Number(token.slice(1));
        if (!Number.isSafeInteger(id) || id + offset > 2147483647) throw invalid();
        const after = at + token.length;
        if (/^\s*=/.test(source.slice(after, after + 128))) {
          if (ids.has(id)) throw invalid();
          ids.add(id);
        } else refs.add(id);
        max = Math.max(max, id);
        changes.push(source.slice(cursor, at), "#" + (id + offset));
        cursor = after;
      } else if (/^DATA\s*;$/i.test(token)) {
        if (start >= 0) throw invalid();
        const header = source.slice(0, at).replace(/\/\*[\s\S]*?\*\//g, "");
        const type = /FILE_SCHEMA\s*\(\s*\(\s*'([A-Z0-9_]+)(?:\s*\{[\d\s]+\})?'\s*\)\s*\)\s*;\s*ENDSEC\s*;\s*$/i.exec(header)?.[1].toUpperCase();
        if (!type) throw invalid();
        if (schema && schema !== type) throw new Error("Các file STEP khác chuẩn FILE_SCHEMA. Hãy xuất cùng một chuẩn trước khi gộp.");
        schema = type;
        start = cursor = at + token.length;
      } else if (start >= 0 && /^ENDSEC\s*;$/i.test(token)) {
        if (end >= 0) throw invalid();
        end = at;
      }
    }
    if (end < 0 || !ids.size || !/^\s*END-ISO-10303-21;\s*$/i.test(source.slice(end).replace(/^ENDSEC\s*;/i, ""))) throw invalid();
    for (const ref of refs) if (!ids.has(ref)) throw invalid();
    offset += max + 1;
    changes.push(source.slice(cursor, end));
    const section = changes.join("");
    if (!assembly) {
      if (/#\d+\s*=\s*(?:EXTERNAL_SOURCE|EXTERNALLY_DEFINED_REPRESENTATION|DOCUMENT_FILE|APPLIED_DOCUMENT_REFERENCE)\s*\(/i.test(section)) {
        throw new Error("File STEP thứ " + (index + 1) + " chứa tham chiếu ngoài chưa được giải quyết.");
      }
      return section;
    }
    const file = assembly.files[index];
    const parsed = readProducts(section, file.name, file.visible);
    roots.push(parsed.roots);
    return parsed.section;
  });
  if (assembly) {
    if (!/^(AUTOMOTIVE_DESIGN|CONFIG_CONTROL_DESIGN|AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF)$/.test(schema)) {
      throw new Error("Chưa hỗ trợ tạo Assembly cho chuẩn " + schema);
    }
    sections.push(writeAssembly(assembly, roots, offset));
  }
  const header = [
    "ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION(('MutiS'),'2;1');",
    "FILE_NAME(" + literal((assembly?.name ?? "Assembly") + ".step") + ",'" + new Date().toISOString().slice(0, 19) + "',('MutiS'),('MutiS'),'MutiS','MutiS','');",
    "FILE_SCHEMA(('" + schema + "'));", "ENDSEC;", "DATA;",
  ];
  return new TextEncoder().encode([...header, ...sections, "ENDSEC;", "END-ISO-10303-21;", ""].join("\n"));
}

type Root = { product: number; representation: number; context: number; application: number };
type Entity = { text: string; kind: string; refs: number[] };

// Index Part 21 records without interpreting quoted names as references or delimiters.
function readProducts(section: string, file: string, visible?: boolean[]) {
  const records = new Map<number, Entity>();
  const partial = visible?.some(value => !value);
  const unsupported = () => new Error(file + " — không xác định được cây STEP hoặc ánh xạ chi tiết. Hãy thử gộp nguyên bản.");
  let start = 0;
  const tokens = /'(?:[^']|'')*'|\/\*[\s\S]*?\*\/|;/g;
  for (const match of section.matchAll(tokens)) {
    if (match[0] !== ";") continue;
    const text = section.slice(start, match.index + 1).trim();
    start = match.index + 1;
    const shape = text.replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//g, " ");
    const header = /^#(\d+)\s*=\s*(\w*)\s*\(/.exec(shape);
    if (!header) throw unsupported();
    const kind = header[2].toUpperCase();
    if (!partial && kind && !/^(PRODUCT_DEFINITION|PRODUCT_DEFINITION_SHAPE|PRODUCT_DEFINITION_CONTEXT|APPLICATION_CONTEXT|SHAPE_DEFINITION_REPRESENTATION|NEXT_ASSEMBLY_USAGE_OCCURRENCE|.*SHAPE_REPRESENTATION|EXTERNAL_SOURCE|EXTERNALLY_DEFINED_REPRESENTATION|DOCUMENT_FILE|APPLIED_DOCUMENT_REFERENCE)$/.test(kind)) continue;
    if (/^(EXTERNAL_SOURCE|EXTERNALLY_DEFINED_REPRESENTATION|DOCUMENT_FILE|APPLIED_DOCUMENT_REFERENCE)$/.test(kind)) {
      throw new Error(file + " — cần giải quyết tham chiếu ngoài trước khi xuất.");
    }
    const refs = Array.from(shape.slice(header[0].length).matchAll(/#(\d+)/g), ref => Number(ref[1]));
    records.set(+header[1], { text, kind, refs });
  }
  const get = (id: number) => {
    const record = records.get(id);
    if (!record) throw unsupported();
    return record;
  };
  const definitions = new Map<number, number>();
  const children = new Map<number, number[]>();
  const nested = new Set<number>();
  const links = new Map<number, number>();
  for (const [id, { kind, refs }] of records) {
    if (kind === "SHAPE_DEFINITION_REPRESENTATION") {
      const product = get(refs[0]).refs[0];
      if (get(product).kind !== "PRODUCT_DEFINITION") continue;
      if (definitions.has(product)) throw unsupported();
      definitions.set(product, id);
    } else if (kind === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") {
      const [parent, child] = refs;
      const list = children.get(parent) ?? [];
      list.push(id);
      children.set(parent, list);
      nested.add(child);
    } else if (kind === "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION") {
      links.set(get(refs[1]).refs[0], id);
    }
  }
  const roots = Array.from(definitions.keys()).filter(id => !nested.has(id)).map(product => {
    const representation = get(definitions.get(product)!).refs[1];
    const context = get(representation).refs.at(-1)!;
    const application = get(get(product).refs[1]).refs[0];
    if (get(application).kind !== "APPLICATION_CONTEXT" || !get(context).text.includes("GEOMETRIC_REPRESENTATION_CONTEXT")) throw unsupported();
    return { product, representation, context, application };
  });
  if (!roots.length || visible?.length === 0) throw unsupported();
  if (!visible || !partial) return { roots, section };

  // A flat multi-body file may have one definition with several B-reps
  // instead of one occurrence per body. Rebuild its item set before walking
  // dependencies. Never infer body membership from tessellated triangles.
  if (roots.length === 1 && !children.size && visible.length > 1) {
    const mask = visible;
    const { representation, context } = roots[0];
    const rep = get(representation);
    if (rep.kind !== "ADVANCED_BREP_SHAPE_REPRESENTATION") throw unsupported();
    const items = rep.refs.slice(0, -1);
    let body = 0;
    const selected = items.filter(id => {
      const kind = get(id).kind;
      if (kind === "AXIS2_PLACEMENT_3D") return true;
      if (kind !== "MANIFOLD_SOLID_BREP" && kind !== "BREP_WITH_VOIDS") throw unsupported();
      return mask[body++];
    });
    if (body !== visible.length || !visible.some(Boolean)) throw unsupported();
    const name = /ADVANCED_BREP_SHAPE_REPRESENTATION\s*\(\s*('(?:[^']|'')*')\s*,/i.exec(rep.text)?.[1];
    if (!name) throw unsupported();
    rep.refs = [...selected, context];
    rep.text = "#" + representation + "=" + rep.kind + "(" + name + ",(#" + selected.join(",#") + "),#" + context + ");";
    visible = [true];
  }

  // Only keep dependency graphs of selected product occurrences. Shared
  // subassemblies with different masks require cloning and are rejected.
  const keep = new Set<number>();
  function include(id: number) {
    if (keep.has(id)) return;
    keep.add(id);
    get(id).refs.forEach(include);
  }
  const visited = new Set<number>();
  let leaf = 0;
  function visit(product: number): boolean {
    const list = children.get(product);
    if (list && visited.has(product)) throw unsupported();
    visited.add(product);
    let selected = false;
    if (!list) selected = visible![leaf++];
    else for (const usage of list) {
      if (!visit(get(usage).refs[1])) continue;
      selected = true;
      include(links.get(usage)!);
    }
    if (selected) include(definitions.get(product)!);
    return selected;
  }
  const selected = roots.filter(root => visit(root.product));
  if (!selected.length || leaf !== visible.length) throw unsupported();
  for (const [id, { kind, refs }] of records) {
    if (kind === "APPLICATION_PROTOCOL_DEFINITION" ||
        (kind === "PRODUCT_RELATED_PRODUCT_CATEGORY" && refs.every(ref => keep.has(ref)))) include(id);
    if (kind === "MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION") {
      const styles = refs.slice(0, -1).filter(ref => keep.has(get(ref).refs.at(-1)!));
      if (!styles.length) continue;
      if (styles.length !== refs.length - 1) {
        const context = refs.at(-1)!;
        records.set(id, { kind, refs: [...styles, context], text: "#" + id + "=" + kind + "('',(" + styles.map(ref => "#" + ref).join(",") + "),#" + context + ");" });
      }
      include(id);
    }
  }
  return { roots: selected, section: Array.from(records, ([id, record]) => keep.has(id) ? record.text : "").filter(Boolean).join("\n") };
}

function literal(value: string) {
  return "'" + value.replace(/'/g, "''").replace(/[^\x20-\x7e]|\\/g, c =>
    "\\X2\\" + c.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase() + "\\X0\\") + "'";
}

function writeAssembly(options: AssemblyOptions, roots: Root[][], next: number) {
  const lines: string[] = [];
  const add = (value: string) => {
    if (next >= 2147483647) throw new Error("Quá nhiều thực thể STEP.");
    lines.push("#" + next + "=" + value + ";");
    return next++;
  };
  const { application, context } = roots[0][0];
  const origin = add("CARTESIAN_POINT('',(0.,0.,0.))");
  const z = add("DIRECTION('',(0.,0.,1.))");
  const x = add("DIRECTION('',(1.,0.,0.))");
  const axis = () => add("AXIS2_PLACEMENT_3D('',#" + origin + ",#" + z + ",#" + x + ")");
  const productContext = add("PRODUCT_CONTEXT('',#" + application + ",'mechanical')");
  const definitionContext = add("PRODUCT_DEFINITION_CONTEXT('part definition',#" + application + ",'design')");
  function parent(name: string, items: Root[]): Root {
    const label = literal(name);
    const item = add("PRODUCT(" + label + "," + label + ",'',(#" + productContext + "))");
    add("PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#" + item + "))");
    const formation = add("PRODUCT_DEFINITION_FORMATION('','',#" + item + ")");
    const product = add("PRODUCT_DEFINITION('design','',#" + formation + ",#" + definitionContext + ")");
    const shape = add("PRODUCT_DEFINITION_SHAPE('','',#" + product + ")");
    const base = axis();
    const placements = items.map(axis);
    const representation = add("SHAPE_REPRESENTATION('',(#" + [base, ...placements].join(",#") + "),#" + context + ")");
    add("SHAPE_DEFINITION_REPRESENTATION(#" + shape + ",#" + representation + ")");
    items.forEach((child, i) => {
      const usage = add("NEXT_ASSEMBLY_USAGE_OCCURRENCE('" + next + "','','',#" + product + ",#" + child.product + ",$)");
      const link = add("PRODUCT_DEFINITION_SHAPE('Placement','',#" + usage + ")");
      const transform = add("ITEM_DEFINED_TRANSFORMATION('','',#" + base + ",#" + placements[i] + ")");
      const relation = add("(REPRESENTATION_RELATIONSHIP('','',#" + child.representation + ",#" + representation + ") REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#" + transform + ") SHAPE_REPRESENTATION_RELATIONSHIP())");
      add("CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#" + relation + ",#" + link + ")");
    });
    return { product, representation, context, application };
  }
  const groups = new Map<string, Root[]>();
  options.files.forEach((file, i) => {
    const key = file.group?.trim() ?? "";
    const list = groups.get(key) ?? [];
    list.push(parent(file.name, roots[i]));
    groups.set(key, list);
  });
  parent(options.name, Array.from(groups).flatMap(([key, items]) => key ? [parent(key, items)] : items));
  return lines.join("\n");
}
