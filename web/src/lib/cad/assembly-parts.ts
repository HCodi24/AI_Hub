import type { ModelMesh } from "./load-model";

export type Part = {
  id: string; index: number; name: string; label: string; branch: string;
  ancestors: { id: string; name: string }[];
  partId?: string;
  color?: string;
};
export type StepGroup = { file: string; partName?: string; error?: string; source?: Uint8Array; meshes?: ModelMesh[]; parts: Part[] };

export function partsFor(file: string, meshes: ModelMesh[], offset: number, treePath?: string[], mechanical=false): Part[] {
  return meshes.map(({ name, occurrence, names = [], ancestors, color, faces }, i) => {
    const path = (occurrence ?? "").split(":")[0].split("/");
    const levels = treePath?.map((name, depth) => ({ name, id: mechanical ? "group:"+name : JSON.stringify(treePath.slice(0, depth + 1)) }))
      ?? ancestors ?? (names.at(-1) === name ? names.slice(0, -1) : names)
      .map((name, depth) => ({ name, id: path.slice(0, depth + 2).join("/") }));
    const rgb = color ?? faces?.find(face => face.color)?.color;
    return {
      id: JSON.stringify([file, occurrence ?? "body:" + i]),
      index: offset + i, name, ancestors: levels,
      branch: levels.map(level => level.name).join(" › "),
      color: rgb ? "color(srgb-linear " + rgb.join(" ") + ")" : undefined,
      label: /^Open CASCADE STEP translator/i.test(name) ? "Chi tiết " + (i + 1) : name,
    };
  });
}

export type PartBranch = { id: string; name: string; all: Part[]; leaves: Part[]; children: Map<string, PartBranch> };

export function partTree(parts: Part[]) {
  const root: PartBranch = { id: "", name: "", all: parts, leaves: [], children: new Map() };
  for (const part of parts) {
    let node = root;
    for (const { id, name } of part.ancestors) {
      let child = node.children.get(id);
      if (!child) {
        child = { id, name, all: [], leaves: [], children: new Map() };
        node.children.set(id, child);
      }
      child.all.push(part);
      node = child;
    }
    node.leaves.push(part);
  }
  return root;
}

function normalize(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/[_-]+/g, " ");
}

export function filterGroups(groups: StepGroup[], query: string) {
  const search = normalize(query.trim());
  return groups.flatMap(group => {
    if (!search || normalize(group.file).includes(search)) return [{ group, matches: group.parts }];
    const matches = group.parts.filter(part => normalize(part.label + " " + part.name + " " + part.branch).includes(search));
    return matches.length ? [{ group, matches }] : [];
  });
}

export function isVisible(part: Part, hidden: Set<string>, solo?: Part) {
  return solo ? part.id === solo.id : !hidden.has(part.id);
}

export function changeVisibility(hidden: Set<string>, parts: Part[], visible: boolean) {
  const next = new Set(hidden);
  for (const part of parts) {
    if (visible) next.delete(part.id);
    else next.add(part.id);
  }
  return next;
}
