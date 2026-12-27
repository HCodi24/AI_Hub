/** Turns the bytes of a STEP/IGES/STL/GLB/OBJ file into plain triangle meshes the 3D viewer draws. */

export type StepSurface = {
  id: number;
  area?: number;
  diameter?: number;
  plane?: { origin: number[]; normal: number[] };
};
export type ModelFace = { first: number; last: number; surface?: StepSurface; color?: [number, number, number] | null };

export function stepPlaneGap(a?: StepSurface, b?: StepSurface) {
  if (!a?.plane || !b?.plane) return null;
  const { normal, origin } = a.plane;
  const other = b.plane;
  const alignment = normal.reduce((sum, n, i) => sum + n * other.normal[i], 0);
  if (Math.abs(alignment) < 1 - 1e-12) return null;
  return Math.abs(normal.reduce((sum, n, i) => sum + n * (origin[i] - other.origin[i]), 0));
}
export type ModelMesh = {
  occurrence?: string;
  names?: string[];
  ancestors?: { id: string; name: string }[];
  name: string;
  positions: Float32Array;
  normals: Float32Array | null;
  indices: Uint32Array | null;
  color: [number, number, number] | null;
  /** B-rep faces as triangle ranges; empty for plain mesh formats. */
  faces: ModelFace[];
};
export type LoadedModel = { meshes: ModelMesh[]; brep: boolean; unit: "mm" | null };

export const MODEL_FILE = /\.(step|stp|iges|igs|stl|glb|obj)$/i;

type ParsedModel = LoadedModel & { source?: Uint8Array<ArrayBuffer>; roots?: string[]; references?: string[] };
export class StepReferenceError extends Error {}
export type ModelCache = Map<string, ParsedModel>;

// Keep only small, unchanged inputs between reloads of the same pane.
// Cached meshes share their buffers with Three.js. Never transfer a cached buffer.
const CACHE_BUDGET = 32 * 1024 * 1024;
function matches(source: Uint8Array | undefined, bytes: Uint8Array) {
  if (!source || source.length !== bytes.length) return false;
  for (let i = 0; i < source.length; i++) if (source[i] !== bytes[i]) return false;
  return true;
}

// One worker per load, reused sequentially for every file of an assembly.
// The worker returns ownership of the source buffer for lossless STEP export.
export class ModelReader {
  readonly cache: ModelCache = new Map();
  private remaining = CACHE_BUDGET;
  constructor(private previous?: ModelCache, private readSibling?: (name: string) => Promise<Uint8Array>) {}

  async load(bytes: Uint8Array, path: string): Promise<ParsedModel> {
    const cached = this.previous?.get(path);
    this.previous?.delete(path);
    const model = cached && matches(cached.source, bytes) ? cached : await this.read(bytes, path);
    if (model.source && model.meshes.length && !model.references?.length) {
      const size = model.meshes.reduce((sum, mesh) => sum + mesh.positions.byteLength
        + (mesh.normals?.byteLength ?? 0) + (mesh.indices?.byteLength ?? 0)
        + mesh.faces.length * 256, model.source.byteLength);
      if (size <= this.remaining) {
        this.cache.set(path, model);
        this.remaining -= size;
      }
    }
    return model;
  }

  private worker?: Worker;
  private reject?: (error: Error) => void;

  dispose = () => {
    this.previous = undefined;
    this.worker?.terminate();
    this.worker = undefined;
    this.reject?.(new DOMException("Cancelled", "AbortError"));
    this.reject = undefined;
  };

  async read(bytes: Uint8Array, path: string): Promise<ParsedModel> {
    const ext = MODEL_FILE.exec(path)?.[1].toLowerCase() ?? "";
    if (!["step", "stp", "iges", "igs"].includes(ext)) return loadMesh(bytes, ext);
    if (this.reject) throw new Error("Reader busy");
    const worker = this.worker ??= new Worker("/app/occt-worker.js");
    try {
      return await new Promise<ParsedModel>((resolve, reject) => {
        this.reject = reject;
        worker.onerror = worker.onmessageerror = () => {
          worker.terminate();
          this.worker = undefined;
          reject(new Error("OCCT worker failed"));
        };
        worker.onmessage = async ({ data }) => {
          if (data.reference) {
            const name = data.reference;
            if (!this.readSibling || !/^[^\\/:*?"<>|\p{Cc}]+\.ste?p$/iu.test(name)) {
              worker.postMessage({ error: "Hãy mở file gốc trên đĩa, với các STEP liên kết cùng thư mục: " + name });
              return;
            }
            try {
              const linked = await this.readSibling(name);
              if (this.worker === worker) worker.postMessage({ bytes: linked }, [linked.buffer]);
            } catch {
              if (this.worker === worker) worker.postMessage({ error: "Không đọc được STEP liên kết: " + name });
            }
            return;
          }
          if (data.error) reject(new StepReferenceError(data.error));
          else if (!data.meshes) reject(new Error("Invalid CAD file"));
          else resolve({ meshes: data.meshes, source: data.source, roots: data.roots, references: data.references, brep: true, unit: "mm" });
        };
        worker.postMessage({ bytes, iges: ext === "iges" || ext === "igs" }, [bytes.buffer]);
      });
    } finally {
      this.reject = undefined;
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
    }
  }
}

async function loadMesh(bytes: Uint8Array, ext: string): Promise<LoadedModel> {
  const THREE = await import("three");
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let root: import("three").Object3D;
  if (ext === "stl") {
    const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
    root = new THREE.Mesh(new STLLoader().parse(buffer));
  } else if (ext === "obj") {
    const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
    root = new OBJLoader().parse(new TextDecoder().decode(bytes));
  } else {
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    root = (await new GLTFLoader().parseAsync(buffer, "")).scene;
  }
  root.updateMatrixWorld(true);
  const meshes: ModelMesh[] = [];
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    const geometry = (node.geometry as import("three").BufferGeometry).clone().applyMatrix4(node.matrixWorld);
    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const index = geometry.getIndex();
    const material = Array.isArray(node.material) ? node.material[0] : node.material;
    const color = material && "color" in material && material.color instanceof THREE.Color ? material.color : null;
    meshes.push({
      name: node.name || `Mesh ${meshes.length + 1}`,
      positions: new Float32Array(position.array),
      normals: normal ? new Float32Array(normal.array) : null,
      indices: index ? new Uint32Array(index.array) : null,
      color: color && ext !== "stl" ? [color.r, color.g, color.b] : null,
      faces: [],
    });
  });
  return { meshes, brep: false, unit: null };
}
