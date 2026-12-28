import { chatApi } from "@/apis/chat.api";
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
  const { ModelViewer } = await import("@/lib/cad/model-viewer");
  const { Color } = await import("three");
  signal.throwIfAborted();
  // Off screen, not hidden: the viewer takes its drawing size from the host.
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-9999px;top:0;width:256px;height:256px";
  document.body.append(host);
  const reader = new ModelReader();
  let viewer: InstanceType<typeof ModelViewer> | undefined;
  try {
    viewer = new ModelViewer(host);
    viewer.setDisplayMode("CAD");
    let index = 0;
    for await (const model of decodeParts(solids, 1, new GeometryCache(), solid => reader.read(
      Object.assign(new Uint8Array(solid.step.slice(0)), { nativePacket: solid.packet.slice(0) }), "part.step", false), signal)) {
      const part = doc.parts[index++];
      const { r, g, b } = new Color(part.color);
      await viewer.append({ ...model, meshes: model.meshes.map(mesh => ({ ...mesh, color: [r, g, b] as [number, number, number] })) }, signal);
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    viewer.previewOrientation([1, 1, 1], canvas);
    return { doc, thumb: canvas.toDataURL("image/webp", 0.8) };
  } finally {
    // Browsers allow few WebGL contexts, and one is made for every drawing.
    host.querySelector("canvas")?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    viewer?.dispose();
    reader.dispose();
    host.remove();
  }
}
