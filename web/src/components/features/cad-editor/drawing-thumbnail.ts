import { chatApi } from "@/apis/chat.api";
import { forgetCadDrawing } from "../preview/preview-file-store";
import { cadToken, legacyProposal, replayCad } from "@/lib/cad/ai-cad";
import { compileProgram } from "@/lib/cad/cad-program";
import { GeometryCache, decodeParts } from "@/lib/cad/geometry-cache";
import { ModelReader } from "@/lib/cad/load-model";
import { buildSolid, deserialize, projectSchema, solidRequest, type Project, type Solid } from "@/lib/cad/mscad";

/** The model of a listed drawing. An unapplied one has it in its chat session or only in the AI reply. */
async function drawingDoc(path: string, signal: AbortSignal): Promise<Project | undefined> {
  const history = deserialize(localStorage.getItem(path)!);
  if (history.current.parts.length) return history.current;
  const [, , first, token] = path.split(":");
  const project = token ?? first, chat = token && first ? first : null;
  const response = await fetch("/api/cad/session", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ chat, project, op: "open", history }),
  });
  if (response.status === 410) {
    forgetCadDrawing(path);
    return;
  }
  const pending = response.ok ? (await response.json()).pending : undefined;
  if (pending) return projectSchema.parse(pending.doc);
  if (!chat) return;
  const reply = (await chatApi.get(chat, signal)).messages.find(m => m.role === "assistant" && cadToken(m.content) === token);
  const command = reply && replayCad(reply.content)?.command;
  if (!command || typeof command !== "object" || !("op" in command)) return;
  return command.op === "program"
    ? compileProgram(history.current, command, data => projectSchema.parse(data)).doc
    : legacyProposal(history.current, undefined, command).doc;
}

/** One square picture of the built parts per direction, side by side on one canvas. */
async function picture(doc: Project, solids: Solid[], signal: AbortSignal, size: number, views: [number, number, number][], review = false) {
  const { ModelViewer } = await import("@/lib/cad/model-viewer");
  const { Color } = await import("three");
  signal.throwIfAborted();
  // Off screen, not hidden: the viewer takes its drawing size from the host.
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;left:-9999px;top:0;width:${size}px;height:${size}px`;
  document.body.append(host);
  const reader = new ModelReader();
  let viewer: InstanceType<typeof ModelViewer> | undefined;
  try {
    viewer = new ModelViewer(host);
    viewer.setZUp();
    viewer.setDisplayMode("CAD");
    // Edge lines paint thin lattices black, and the AI would then "correct" their colour.
    if (review) viewer.setEdges(false);
    let index = 0;
    for await (const model of decodeParts(solids, 1, new GeometryCache(), solid => reader.read(
      Object.assign(new Uint8Array(solid.step.slice(0)), { nativePacket: solid.packet.slice(0) }), "part.step", false), signal)) {
      const part = doc.parts[index++];
      const { r, g, b } = new Color(part.color);
      await viewer.append({ ...model, meshes: model.meshes.map(mesh => ({ ...mesh, color: [r, g, b] as [number, number, number] })) }, signal);
    }
    const columns = Math.ceil(Math.sqrt(views.length));
    const canvas = document.createElement("canvas"), tile = document.createElement("canvas");
    canvas.width = canvas.height = size * columns;
    tile.width = tile.height = size;
    const context = canvas.getContext("2d")!;
    if (review) { context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height); }
    for (const [i, view] of views.entries()) {
      viewer.previewOrientation(view, tile);
      context.drawImage(tile, (i % columns) * size, Math.floor(i / columns) * size);
    }
    return canvas;
  } finally {
    // Browsers allow few WebGL contexts, and one is made for every drawing.
    host.querySelector("canvas")?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    viewer?.dispose();
    reader.dispose();
    host.remove();
  }
}

export async function drawDrawing(path: string, signal: AbortSignal) {
  const doc = await drawingDoc(path, signal);
  if (!doc?.parts.length) return;
  const built = new Map<string, Solid>();
  const solids: Solid[] = [];
  for (const part of doc.parts) {
    const key = solidRequest(part, doc.sketches, doc.parts);
    const solid = built.get(key) ?? await buildSolid(part, signal, doc.sketches, doc.parts);
    built.set(key, solid);
    solids.push(solid);
  }
  const canvas = await picture(doc, solids, signal, 256, [[1, 1, 1]]);
  return { doc, thumb: canvas.toDataURL("image/webp", 0.8) };
}

/** Four views of a built drawing for the AI to check its own work: base64, no data: prefix. */
export async function reviewShot(doc: Project, solids: Solid[], signal: AbortSignal) {
  // From the front and above, the front, the right side, and from behind.
  const canvas = await picture(doc, solids, signal, 512, [[1, 0.8, 1], [0, 0, 1], [1, 0, 0], [-1, 0.8, -1]], true);
  return canvas.toDataURL("image/webp", 0.85).split(",")[1];
}
