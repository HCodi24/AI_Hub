import { configApi } from "@/apis/config.api";
import { GeometryCache, decodeParts, type ProjectStream } from "@/lib/cad/geometry-cache";
import { ModelReader, stepConcurrency, type LoadedModel } from "@/lib/cad/load-model";
import { partsFor, type StepGroup } from "@/lib/cad/assembly-parts";
import { getLocalModelBytes, isLocalModelPath, localModelDisplayName } from "@/lib/cad/local-model-cache";
import type { ModelViewer } from "@/lib/cad/model-viewer";
import { previewText as t } from "@/text/preview";
import type { LoadState } from "./model-pane-store";

export async function loadAssembly(
  folder: string,
  signal: AbortSignal,
  reader: ModelReader,
  viewer: ModelViewer,
  progress: (state: LoadState) => void,
) {
  const files = (await configApi.listDir(folder, signal))
    .filter(entry => !entry.dir && /\.ste?p$/i.test(entry.name));
  const groups: StepGroup[] = [];
  const referenced = new Set<string>();
  const prefix = folder.replace(/[\\/]$/, "") + (folder.includes("\\") ? "\\" : "/");
  let failed = 0, count = 0;
  const report = () => progress({ status: "loading", done: groups.length, total: files.length, failed });
  const read = (file: string) => configApi.readModel(prefix + file, signal, true);
  const skip = (file: string) => referenced.has(file.toLowerCase());
  signal.throwIfAborted();
  report();
  for await (const { file, model, error } of reader.loadFolder(files, read, skip, signal)) {
    const group: StepGroup = { file, parts: [], error };
    if (!skip(file) && model?.meshes.length) {
      for (const name of model.references ?? []) referenced.add(name.toLowerCase());
      group.source = model.source;
      group.meshes = model.meshes;
      group.parts = partsFor(file, model.meshes, count);
      count += group.parts.length;
      await viewer.append(model, signal, file);
    } else if (!skip(file)) failed++;
    groups.push(group);
    report();
  }
  // A master may appear after its children in directory order.
  const roots = groups.filter(group => !referenced.has(group.file.toLowerCase()));
  const removed = new Set(groups.filter(group => referenced.has(group.file.toLowerCase()))
    .flatMap(group => group.parts.map(part => part.index)));
  if (removed.size) {
    viewer.removeParts(removed);
    count = 0;
    for (const group of roots) for (const part of group.parts) part.index = count++;
  }
  return { groups: roots, count };
}

export async function loadProjectStream(
  project: ProjectStream,
  signal: AbortSignal,
  reader: ModelReader,
  viewer: ModelViewer,
  decoded: GeometryCache | undefined,
  progress: (state: LoadState) => void,
) {
  const list: StepGroup[] = [];
  let nextProgress = 0;
  let parts = 0;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const width = stepConcurrency(project.total, navigator.hardwareConcurrency || 2, memory);
  const lanes = Array.from({ length: width }, (_, i) => (i ? new ModelReader() : reader));
  const dispose = () => lanes.slice(1).forEach(lane => lane.dispose());
  signal.addEventListener("abort", dispose, { once: true });
  const { Color } = await import("three");
  const cache = decoded ?? new GeometryCache();
  try {
    for await (const batch of project.batches(signal)) {
      const stream = decodeParts(batch.map(p => p.solid), width, cache, (solid, i) => {
        const bytes = Object.assign(new Uint8Array(solid.step.slice(0)), { nativePacket: solid.packet.slice(0) });
        return lanes[i].read(bytes, "part.step", false);
      }, signal);
      let index = 0;
      for await (const model of stream) {
        const { part, solid, treePath } = batch[index++];
        const file = part.name + "-" + part.id.slice(0, 8) + ".step";
        signal.throwIfAborted();
        const rgb = new Color(part.color);
        const meshes = model.meshes.map(mesh => ({
          ...mesh,
          name: part.name,
          color: [rgb.r, rgb.g, rgb.b] as [number, number, number],
        }));
        const pathLabels = treePath ?? (part.folder ? [part.folder] : []);
        list.push({
          file,
          partName: part.name,
          source: new Uint8Array(solid.step),
          meshes,
          parts: partsFor(file, meshes, parts, pathLabels, !!part.group && !!treePath).map(p => ({ ...p, partId: part.id })),
        });
        parts += meshes.length;
        await viewer.append({ ...model, meshes }, signal, file);
        signal.throwIfAborted();
        const now = performance.now();
        if (now >= nextProgress || list.length === project.total) {
          progress({ status: "loading", done: list.length, total: project.total });
          nextProgress = now + 16;
        }
      }
    }
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", dispose);
    dispose();
  }
  return { groups: list, parts };
}

export async function loadSingleModel(
  path: string,
  signal: AbortSignal,
  reader: ModelReader,
  viewer: ModelViewer,
): Promise<{ error: string } | { groups: StepGroup[]; parts: number; unit: LoadedModel["unit"]; brep: boolean }> {
  const bytes = isLocalModelPath(path) ? getLocalModelBytes(path) : await configApi.readModel(path, signal, true);
  signal.throwIfAborted();
  if (!bytes) return { error: t.model.localExpired };
  const model = await reader.load(bytes, path);
  signal.throwIfAborted();
  const parts = model.meshes.length;
  if (!parts) return { error: t.model.empty };
  const groups: StepGroup[] = [];
  if ((parts > 1 || model.references?.length || model.meshes[0].ancestors?.length) && /\.ste?p$/i.test(path)) {
    const file = localModelDisplayName(path);
    groups.push({ file, source: model.source, meshes: model.meshes, parts: partsFor(file, model.meshes, 0) });
  }
  await viewer.append(model, signal);
  signal.throwIfAborted();
  return { groups, parts, unit: model.unit, brep: model.brep };
}
