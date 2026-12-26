/** Turns the bytes of a STEP/IGES/STL/GLB/OBJ file into plain triangle meshes the 3D viewer draws. */

export type ModelFace = { first: number; last: number };
export type ModelMesh = {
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
const OCCT_BASE = "/app/vendor/occt/";

type OcctMesh = {
  name?: string;
  color?: [number, number, number];
  brep_faces?: { first: number; last: number }[];
  attributes: { position: { array: number[] }; normal?: { array: number[] } };
  index?: { array: number[] };
};
type OcctResult = { success: boolean; meshes: OcctMesh[] };
type Occt = {
  ReadStepFile: (data: Uint8Array, params: object | null) => OcctResult;
  ReadIgesFile: (data: Uint8Array, params: object | null) => OcctResult;
};
type OcctFactory = (options: { locateFile: (name: string) => string }) => Promise<Occt>;

let occtPromise: Promise<Occt> | null = null;

/** occt-import-js is an Emscripten build: its script and WASM are copied to public/vendor/occt and loaded on first use. */
function loadOcct(): Promise<Occt> {
  occtPromise ??= new Promise<OcctFactory>((resolve, reject) => {
    const existing = (window as unknown as { occtimportjs?: OcctFactory }).occtimportjs;
    if (existing) return resolve(existing);
    const script = document.createElement("script");
    script.src = `${OCCT_BASE}occt-import-js.js`;
    script.async = true;
    script.onload = () => {
      const factory = (window as unknown as { occtimportjs?: OcctFactory }).occtimportjs;
      if (factory) resolve(factory); else reject(new Error("occt-import-js did not load"));
    };
    script.onerror = () => reject(new Error("occt-import-js did not load"));
    document.head.appendChild(script);
  }).then(factory => factory({ locateFile: name => `${OCCT_BASE}${name}` }))
    .catch(error => { occtPromise = null; throw error; });
  return occtPromise;
}

async function loadBrep(bytes: Uint8Array, iges: boolean): Promise<LoadedModel> {
  const occt = await loadOcct();
  const params = { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001, angularDeflection: 0.5 };
  const result = iges ? occt.ReadIgesFile(bytes, params) : occt.ReadStepFile(bytes, params);
  if (!result.success) throw new Error("occt failed to read the file");
  const meshes = result.meshes.map((mesh, i): ModelMesh => ({
    name: mesh.name || `Part ${i + 1}`,
    positions: new Float32Array(mesh.attributes.position.array),
    normals: mesh.attributes.normal ? new Float32Array(mesh.attributes.normal.array) : null,
    indices: mesh.index ? new Uint32Array(mesh.index.array) : null,
    color: mesh.color ?? null,
    faces: mesh.brep_faces ?? [],
  }));
  return { meshes, brep: true, unit: "mm" };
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

export async function loadModel(bytes: Uint8Array, path: string): Promise<LoadedModel> {
  const ext = MODEL_FILE.exec(path)?.[1].toLowerCase() ?? "";
  if (ext === "step" || ext === "stp") return loadBrep(bytes, false);
  if (ext === "iges" || ext === "igs") return loadBrep(bytes, true);
  return loadMesh(bytes, ext);
}
