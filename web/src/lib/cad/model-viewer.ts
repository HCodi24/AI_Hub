import * as THREE from "three";
import { frame, instances, pathPoints, type Plane, type Point } from "./sketch";
import type { Sketch } from "./mscad";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
import type { LoadedModel, ModelMesh, StepSurface } from "./load-model";

export type ViewPreset = "iso" | "top" | "front" | "right";
export type SectionAxis = "x" | "y" | "z";
export type ViewDirection = [number, number, number];
export type DisplayMode = "Original" | "CAD" | "Studio";

function modelEdges(mesh: ModelMesh, geometry: THREE.BufferGeometry) {
  const { indices, faces, positions } = mesh;
  if (!indices || !faces.length) return new THREE.EdgesGeometry(geometry, 30);

  // OCCT shares indices inside a face, but duplicates vertices across faces and seams.
  const count = positions.length / 3;
  const boundary = new Set<number>();
  const unmatched = new Map<string, [number, number]>();
  const lines: number[] = [];
  const normal = geometry.getAttribute("normal");
  const crease = Math.cos(Math.PI / 6);
  const dot = (a: number, b: number) => normal.getX(a) * normal.getX(b)
    + normal.getY(a) * normal.getY(b) + normal.getZ(a) * normal.getZ(b);
  const pointKey = (i: number) => Math.round(positions[i * 3] * 1e4) + ","
    + Math.round(positions[i * 3 + 1] * 1e4) + "," + Math.round(positions[i * 3 + 2] * 1e4);
  const line = (a: number, b: number) => lines.push(
    positions[3*a], positions[3*a+1], positions[3*a+2], positions[3*b], positions[3*b+1], positions[3*b+2]);

  for (const face of faces) {
    boundary.clear();
    for (let t = face.first; t <= face.last; t++) {
      for (let j = 0; j < 3; j++) {
        const a = indices[3*t+j], b = indices[3*t+(j+1)%3];
        const key = a < b ? a * count + b : b * count + a;
        if (!boundary.delete(key)) boundary.add(key);
      }
    }
    for (const key of boundary) {
      let a = Math.floor(key / count), b = key % count;
      const p = pointKey(a), q = pointKey(b);
      if (p === q) continue;
      if (p > q) [a, b] = [b, a];
      const id = p < q ? p + ":" + q : q + ":" + p;
      const other = unmatched.get(id);
      if (!other) {
        unmatched.set(id, [a, b]);
        continue;
      }
      unmatched.delete(id);
      // Compare the surface normals at matching endpoints, not the slopes of skinny triangles.
      if (dot(a, other[0]) <= crease || dot(b, other[1]) <= crease) line(a, b);
    }
  }
  for (const [a, b] of unmatched.values()) line(a, b);
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
}

// Each signed axis combination defines one plane of a bevelled cube.
function selectorFaces(rotation: THREE.Quaternion) {
  const inverse = rotation.clone().invert();
  const vertices: THREE.Vector3[] = [];
  const directions: ViewDirection[] = [];
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
    if (x || y || z) directions.push([x, y, z]);
    if (x && y && z) {
      const corner = new THREE.Vector3(x, y, z);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
        if (i !== j) vertices.push(corner.clone().multiplyScalar(.57)
          .setComponent(i, corner.getComponent(i)).setComponent(j, .82 * corner.getComponent(j)));
      }
    }
  }
  return directions.map(direction => {
    const normal = new THREE.Vector3(...direction);
    const depth = Math.max(...vertices.map(v => v.dot(normal)));
    const facing = normal.clone().applyQuaternion(inverse).z;
    const wing = normal.lengthSq() === 1 && facing <= .12 && facing > -.94;
    const visible = wing || facing > .12;
    const points = vertices.filter(v => Math.abs(v.dot(normal) - depth) < 1e-6)
      .map(v => {
        const p = v.clone();
        if (wing) p.multiplyScalar(.75).addScaledVector(normal, .52);
        p.applyQuaternion(inverse);
        return p.multiplyScalar(1 / (1 - p.z * .12));
      });
    const center = points.reduce((sum, v) => sum.add(v), new THREE.Vector3()).divideScalar(points.length);
    const angle = (v: THREE.Vector3) => Math.atan2(v.y - center.y, v.x - center.x);
    points.sort((a, b) => angle(a) - angle(b));
    return { direction, visible, wing, points: points.map(v => [v.x, -v.y].join(",")).join(" ") };
  });
}

function viewRotation([x, y, z]: ViewDirection) {
  const up = x === 0 && z === 0 ? new THREE.Vector3(0, 0, -y) : new THREE.Vector3(0, 1, 0);
  return new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().lookAt(new THREE.Vector3(x, y, z), new THREE.Vector3(), up));
}

export type PickedFace = {
  mesh: number;
  part: string;
  /** B-rep face index, or the triangle index for plain mesh formats. */
  face: number;
  brep: boolean;
  point: THREE.Vector3;
  area: number;
  surface?: StepSurface;
  /** Set when every triangle of the face points the same way. */
  normal: THREE.Vector3 | null;
  size: THREE.Vector3;
};

const BASE = new THREE.Color("#9aa7b4");
const PICK = new THREE.Color("#f0962b");
const VIEW_DIRS: Record<ViewPreset, [number, number, number]> = {
  iso: [1, 0.8, 1.2],
  top: [0, 1, 0],
  front: [0, 0, 1],
  right: [1, 0, 0],
};

function disposeObject(node: THREE.Object3D) {
  if (node instanceof THREE.Mesh || node instanceof THREE.LineSegments || node instanceof THREE.Line) {
    node.geometry.dispose();
    (Array.isArray(node.material) ? node.material : [node.material]).forEach(material => material.dispose());
  }
}

/** A three.js scene with trackball controls, face picking, measurement line and fit-to-view for one loaded model. */
export class ModelViewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private mode: DisplayMode = "Original";
  // View directions are named for a Y-up world. A CAD drawing has Z up: the basis turns the cameras, never the geometry.
  private basis = new THREE.Quaternion();
  private sky = new THREE.HemisphereLight(0xffffff, 0xffffff, 2.35);
  private sun = new THREE.DirectionalLight(0xffffff, 0.9);
  private key = new THREE.DirectionalLight(0xfff5e7, 2.1);
  private floor = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.ShadowMaterial({ opacity: .24, depthWrite: false }));
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1e7);
  private controls: TrackballControls;
  private group = new THREE.Group();
  private highlights = new THREE.Group();
  private measureOverlay = new THREE.Group();
  private edges: (THREE.LineSegments | undefined)[] = [];
  private edgesVisible = false;
  private userMoved = false;
  private section: THREE.Plane | null = null;
  private explodedBounds: THREE.Box3 | null = null;
  private selectedPart: number | null = null;
  private disposed = false;
  private objects: THREE.Mesh[] = [];
  private meshes: ModelMesh[] = [];
  private resize: ResizeObserver;
  private frame = 0;
  private turn?: (time: number) => void;
  private loading = false;
  private edgeCursor = 0;
  private moving = false;
  private triangles = 0;
  private shared = new WeakMap<Float32Array, THREE.BufferGeometry>();
  private keepSharp = false;
  private readonly pixelRatio = Math.min(window.devicePixelRatio, 2);
  readonly box = new THREE.Box3();

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(this.pixelRatio);
    host.appendChild(this.renderer.domElement);
    this.controls = new TrackballControls(this.camera, this.renderer.domElement);
    this.controls.staticMoving = true;
    this.controls.rotateSpeed = 2;
    this.controls.keys = ["", "", ""]; // Typing A/S/D in chat must not change mouse actions.
    const doc = this.renderer.domElement.ownerDocument;
    this.controls.addEventListener("start", () => {
      this.turn = undefined;
      if (!this.box.isEmpty()) this.userMoved = true;
      this.moving = true;
      // Trackball records pointer deltas and applies them only on update().
      doc.addEventListener("pointermove", this.invalidate);
      this.invalidate();
    });
    this.controls.addEventListener("end", () => {
      this.moving = false;
      doc.removeEventListener("pointermove", this.invalidate);
      this.invalidate();
    });
    this.sun.position.set(1, 2, 3);
    this.camera.add(this.sun);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(1024, 1024);
    this.key.shadow.autoUpdate = false;
    this.key.visible = this.floor.visible = false;
    this.scene.add(this.sky, this.key, this.key.target, this.floor);
    this.scene.add(this.camera, this.group, this.highlights, this.measureOverlay);
    this.resize = new ResizeObserver(() => this.fitCanvas());
    this.resize.observe(host);
    this.fitCanvas();
  }

  setDisplayMode(mode: DisplayMode) {
    this.mode = mode;
    const studio = mode === "Studio";
    this.renderer.shadowMap.enabled = studio;
    this.sky.intensity = mode === "Original" ? 2.35 : 1.65;
    this.sky.groundColor.setHex(mode === "Original" ? 0xffffff : 0x8794ab);
    this.sun.intensity = mode === "CAD" ? 1.7 : .9;
    for (const object of this.objects) this.stylePart(object);
    for (const edge of this.edges) if (edge) this.styleEdge(edge);
    this.updateShadow();
    this.invalidate();
  }

  private stylePart(object: THREE.Mesh) {
    const material = object.material as THREE.MeshStandardMaterial;
    object.castShadow = this.mode === "Studio" && !material.transparent;
    material.roughness = this.mode === "Studio" ? .34 : .85;
    material.metalness = this.mode === "Studio" ? .16 : 0;
  }

  private styleEdge(edge: THREE.LineSegments) {
    const material = edge.material as THREE.LineBasicMaterial;
    material.opacity = this.mode === "CAD" ? .94 : this.mode === "Studio" ? .32 : .55;
    material.color.setHex(this.mode === "CAD" ? 0x080b10 : 0x1f2933);
  }

  /** Call before loading a drawing: Z up, front facing -Y. */
  setZUp() {
    this.basis.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    this.sky.position.set(0, 0, 1);
    this.floor.rotation.x = 0;
  }

  private turned(x: number, y: number, z: number) {
    return new THREE.Vector3(x, y, z).applyQuaternion(this.basis);
  }

  private viewQuaternion(direction: ViewDirection) {
    return this.basis.clone().multiply(viewRotation(direction));
  }

  private updateShadow() {
    const bounds = this.explodedBounds ?? this.box;
    this.key.visible = this.floor.visible = this.mode === "Studio" && !bounds.isEmpty() && !this.loading;
    if (!this.key.visible) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = Math.max(.001, bounds.getSize(new THREE.Vector3()).length());
    const up = this.turned(0, 1, 0);
    const height = Math.abs(bounds.getSize(new THREE.Vector3()).dot(up));
    this.floor.position.copy(center).addScaledVector(up, -(height / 2 + size * .002));
    this.floor.scale.setScalar(size * 4);
    this.key.target.position.copy(center);
    this.key.position.copy(this.turned(-1, 3, 1)).multiplyScalar(size).add(center);
    const shadow = this.key.shadow;
    Object.assign(shadow.camera, { left: -size, right: size, top: size, bottom: -size, near: size * .1, far: size * 6 });
    shadow.camera.updateProjectionMatrix();
    shadow.bias = -.0002;
    shadow.needsUpdate = true;
  }

  setKeepSharp(enabled: boolean) {
    this.keepSharp = enabled;
    this.invalidate();
  }

  sketchFace(face: PickedFace) {
    const mesh = this.meshes[face.mesh], range = mesh.faces[face.face];
    if (!face.brep || !face.normal || !range) return;
    const plane: Plane = { label: ("Mặt " + (face.face+1) + " · " + face.part).slice(0,160),
      normal: face.normal.toArray(), origin: face.point.toArray() };
    const {local} = frame(plane);
    const edges = new Map<string,[Point,Point]>();
    const at = (i:number) => local(new THREE.Vector3().fromArray(mesh.positions,i*3).toArray());
    for (let i=range.first;i<=range.last;i++) for (let j=0;j<3;j++) {
      const a=this.vertex(mesh,i*3+j), b=this.vertex(mesh,i*3+(j+1)%3);
      const key=a<b ? a+":"+b : b+":"+a;
      if (!edges.delete(key)) edges.set(key,[at(a),at(b)]);
    }
    return {plane,outline:Array.from(edges.values()).slice(0,2048)};
  }

  showMissingRegions(regions:import("./mscad").MissingRegion[]) {
    // Bounds are in assembly coordinates. Keep them out of picking and model dimensions.
    for(const edge of [true,false]){
      const lines:number[]=[];
      for(const region of regions){
        if(region.edge!==edge)continue;
        const corners=region.corners;
        for(let k=0;k<4;k++)lines.push(...corners[k],...corners[(k+1)%4]);
      }
      if(!lines.length)continue;
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute("position",new THREE.Float32BufferAttribute(lines,3));
      const outline=new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({
        color:edge?0xff2038:0xff9400,depthTest:false,depthWrite:false,
      }));
      outline.renderOrder=910;
      this.group.add(outline);
    }
    this.invalidate();
  }

  showSketches(sketches: Sketch[],color=0x1677ef) {
    const sketchOnly = this.box.isEmpty();
    for (const sketch of sketches) {
      const {world} = frame(sketch.plane);
      for (const construction of [false,true]) {
        const coords:number[]=[];
        for (const s of sketch.strokes.flatMap(instances)) {
          if (s.construction !== construction) continue;
          const points=pathPoints(s).map(world);
          for (let i=1;i<points.length;i++) coords.push(...points[i-1],...points[i]);
        }
        if (!coords.length) continue;
        const geometry=new THREE.BufferGeometry();
        geometry.setAttribute("position",new THREE.Float32BufferAttribute(coords,3));
        const lines=new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({
          color:construction ? 0xda8112 : color,depthTest:false,depthWrite:false,
        }));
        lines.renderOrder=900;
        this.group.add(lines);
        if (sketchOnly) this.box.expandByObject(lines);
      }
    }
    if (sketchOnly && !this.box.isEmpty()) this.positionCamera("iso");
  }

  setLoading(loading: boolean) {
    this.loading = loading;
    this.updateShadow();
    this.edgeCursor = 0;
    this.invalidate();
  }

  private invalidate = () => {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(time => {
      this.frame = 0;
      if (!this.host.clientWidth || !this.host.clientHeight) return;
      this.turn?.(time);
      this.controls.update();
      const draft = this.loading || this.moving;
      const reduceResolution = this.loading || (this.moving && !this.keepSharp);
      const coarse = this.moving && !this.keepSharp && (this.objects.length >= 200 || this.triangles >= 300000);
      const ratio = reduceResolution ? Math.min(coarse ? .75 : 1, this.pixelRatio) : this.pixelRatio;
      if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio);
      if (!draft && this.edgesVisible && this.edgeCursor < this.objects.length) {
        const deadline = performance.now() + 5;
        do {
          this.updateEdge(this.edgeCursor++);
        } while (this.edgeCursor < this.objects.length && performance.now() < deadline);
        if (this.edgeCursor < this.objects.length) this.invalidate();
      }
      if (!coarse) {
        this.renderer.render(this.scene, this.camera);
        return;
      }
      // Skip outlines and sub-pixel parts for this frame only. Keep picking and visibility intact.
      const hidden: THREE.Object3D[] = [];
      const center = new THREE.Vector3();
      const factor = this.host.clientHeight / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
      for (const edge of this.edges) if (edge?.visible) hidden.push(edge);
      for (const object of this.objects) {
        const sphere = object.geometry.boundingSphere;
        if (!object.visible || !sphere) continue;
        center.copy(sphere.center).add(object.position).sub(this.camera.position);
        if (sphere.radius * factor < 2 * center.length()) hidden.push(object);
      }
      try {
        for (const node of hidden) node.visible = false;
        this.renderer.render(this.scene, this.camera);
      } finally {
        for (const node of hidden) node.visible = true;
      }
    });
  };

  async append(model: LoadedModel, signal: AbortSignal, file?: string) {
    let started = performance.now();
    for (const mesh of model.meshes) {
      const i = this.meshes.length;
      this.meshes.push(file ? { ...mesh, name: file + " / " + mesh.name } : mesh);
      this.triangles += (mesh.indices?.length ?? mesh.positions.length / 3) / 3;
      const color = mesh.color ? new THREE.Color(...mesh.color) : BASE;
      // OCCT allocates a separate vertex range per face, even along shared edges.
      const faceAlpha = mesh.faces.some(face => face.opacity != null);
      const stride = faceAlpha ? 4 : 3;
      const vertexColors = faceAlpha || mesh.faces.some(face => face.color != null);
      let geometry = vertexColors ? undefined : this.shared.get(mesh.positions);
      if (!geometry || geometry.index?.array !== (mesh.indices ?? undefined) ||
          (mesh.normals && geometry.getAttribute("normal").array !== mesh.normals)) {
        geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
        if (mesh.indices) geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
        if (mesh.normals) geometry.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
        else geometry.computeVertexNormals();
        if (!vertexColors) this.shared.set(mesh.positions, geometry);
      }
      if (vertexColors) {
        const colors = new Float32Array(mesh.positions.length / 3 * stride);
        for (let k = 0; k < colors.length; k += stride) {
          color.toArray(colors, k);
          if (faceAlpha) colors[k + 3] = mesh.opacity ?? 1;
        }
        for (const face of mesh.faces) {
          if (!face.color && face.opacity == null) continue;
          for (let k = face.first * 3; k < (face.last + 1) * 3; k++) {
            const offset = stride * this.vertex(mesh, k);
            if (face.color) colors.set(face.color, offset);
            if (face.opacity != null) colors[offset + 3] = face.opacity;
          }
        }
        geometry.setAttribute("color", new THREE.BufferAttribute(colors, stride));
      }
      const transparent = (mesh.opacity ?? 1) < 1 || mesh.faces.some(f => (f.opacity ?? 1) < 1);
      const object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        transparent, opacity: faceAlpha ? 1 : mesh.opacity ?? 1, depthWrite: !transparent,
        color: vertexColors ? 0xffffff : color, vertexColors, metalness: 0.1, roughness: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      }));
      object.userData.index = i;
      this.stylePart(object);
      this.objects.push(object);
      this.group.add(object);
      this.box.expandByObject(object);
      if (this.edgesVisible && !this.loading) this.updateEdge(i);
      if (performance.now() - started > 12) {
        if (!this.userMoved) this.positionCamera("iso");
        this.invalidate();
        await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        started = performance.now();
      }
    }
    this.updateShadow();
    if (!this.userMoved) this.positionCamera("iso");
    this.invalidate();
  }

  // Called only during initial folder loading, before picking is enabled.
  removeParts(removed: Set<number>) {
    const keep = (_: unknown, i: number) => !removed.has(i);
    for (const i of removed) {
      for (const node of [this.objects[i], this.edges[i]]) {
        if (!node) continue;
        node.removeFromParent();
        disposeObject(node);
      }
    }
    this.edges = this.objects.map((_, i) => this.edges[i]).filter(keep);
    this.meshes = this.meshes.filter(keep);
    this.triangles = this.meshes.reduce((n,m)=>n+(m.indices?.length??m.positions.length/3)/3,0);
    this.objects = this.objects.filter(keep);
    this.box.makeEmpty();
    this.objects.forEach((object, i) => {
      object.userData.index = i;
      this.box.expandByObject(object);
    });
    if (!this.userMoved && !this.box.isEmpty()) this.positionCamera("iso");
    this.invalidate();
  }

  setView(preset: ViewPreset) {
    if (this.box.isEmpty()) return;
    this.userMoved = true;
    this.positionCamera(preset, this.explodedBounds ?? this.box);
  }

  setSection(axis: SectionAxis | null, percent: number, reverse: boolean) {
    this.section = null;
    if (axis) {
      const normal = new THREE.Vector3();
      normal[axis] = reverse ? -1 : 1;
      const coordinate = THREE.MathUtils.lerp(this.box.min[axis], this.box.max[axis], percent / 100);
      this.section = new THREE.Plane(normal, -normal[axis] * coordinate);
    }
    this.renderer.clippingPlanes = this.section ? [this.section] : [];
    this.key.shadow.needsUpdate = true;
    this.invalidate();
  }

  // Always derive offsets from original local bounds, never the previous slider position.
  setExplosion(percent: number, groups: number[][]) {
    if (!percent && !this.explodedBounds) return;
    const center = this.box.getCenter(new THREE.Vector3());
    const distance = this.box.getSize(new THREE.Vector3()).length() * percent / 200;
    const bounds = new THREE.Box3();
    groups.forEach((indices, i) => {
      const groupBox = new THREE.Box3();
      for (const index of indices) {
        const geometry = this.objects[index].geometry;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        groupBox.union(geometry.boundingBox!);
      }
      const offset = groupBox.getCenter(new THREE.Vector3()).sub(center);
      // Concentric parts also need distinct directions.
      const angle = i * 2.399963;
      const radial = new THREE.Vector3(Math.cos(angle), (i % 3) - 1, Math.sin(angle)).normalize();
      offset.normalize().addScaledVector(radial, offset.lengthSq() ? 0.22 : 1).normalize().multiplyScalar(distance);
      if (!percent) offset.set(0, 0, 0);
      for (const index of indices) {
        this.objects[index].position.copy(offset);
        this.edges[index]?.position.copy(offset);
      }
      bounds.union(groupBox.translate(offset));
    });
    this.group.updateMatrixWorld(true);
    this.explodedBounds = percent ? bounds : null;
    this.updateShadow();
    this.invalidate();
  }

  selectPart(index: number | null) {
    if (this.selectedPart === index) return;
    if (this.selectedPart !== null) {
      (this.objects[this.selectedPart].material as THREE.MeshStandardMaterial).emissive.setHex(0);
    }
    this.selectedPart = index;
    if (index !== null) {
      (this.objects[index].material as THREE.MeshStandardMaterial).emissive.setHex(0x174b8e);
    }
    this.invalidate();
  }

  zoomToPart(index: number) {
    const object = this.objects[index];
    if (!object?.visible) return;
    this.userMoved = true;
    this.positionCamera(null, new THREE.Box3().setFromObject(object));
  }

  private fitDistance(bounds: THREE.Box3, aspect = this.camera.aspect) {
    const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, 1e-3);
    const halfAngle = Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * Math.min(1, aspect));
    return radius / Math.sin(halfAngle);
  }

  previewOrientation(direction: ViewDirection, canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx || this.disposed) return;
    const bounds = this.explodedBounds ?? this.box;
    const camera = new THREE.PerspectiveCamera(this.camera.fov, 1);
    const distance = this.fitDistance(bounds, 1);
    camera.quaternion.copy(this.viewQuaternion(direction));
    camera.position.set(0, 0, distance).applyQuaternion(camera.quaternion).add(bounds.getCenter(new THREE.Vector3()));
    camera.near = distance / 1000;
    camera.far = distance * 100;
    camera.updateProjectionMatrix();
    // Copy one small viewport before repainting the main view in the same frame.
    const r = this.renderer, source = r.domElement;
    const viewport = r.getViewport(new THREE.Vector4());
    const size = Math.min(canvas.width, source.width, source.height);
    const side = size / r.getPixelRatio();
    try {
      r.setViewport(0, 0, side, side);
      r.render(this.scene, camera);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(source, 0, source.height - size, size, size, 0, 0, canvas.width, canvas.height);
    } finally {
      r.setViewport(viewport);
      r.render(this.scene, this.camera);
    }
  }

  beginOrientation() {
    const bounds = this.explodedBounds ?? this.box;
    if (bounds.isEmpty() || this.moving) return;
    this.turn = undefined;
    const { camera, controls } = this;
    const position = camera.position.clone(), target = controls.target.clone(), up = camera.up.clone();
    const start = camera.quaternion.clone();
    const distance = this.fitDistance(bounds) * 2.7;
    bounds.getCenter(controls.target);
    camera.position.set(0, 0, distance).applyQuaternion(start).add(controls.target);
    const far = camera.far, near = camera.near;
    camera.far = distance * 100;
    camera.near = distance / 1000;
    camera.updateProjectionMatrix();
    this.invalidate();
    return { faces: selectorFaces(this.basis.clone().invert().multiply(start)), finish: (direction?: ViewDirection) => {
      if (this.disposed) return;
      if (!direction) {
        camera.position.copy(position);
        controls.target.copy(target);
        camera.up.copy(up);
        camera.far = far;
        camera.near = near;
        camera.updateProjectionMatrix();
      } else {
        this.userMoved = true;
        const end = this.viewQuaternion(direction);
        const fit = this.fitDistance(bounds);
        const started = performance.now();
        const instant = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        this.turn = time => {
          const t = instant ? 1 : THREE.MathUtils.smoothstep(time - started, 0, 300);
          const q = camera.quaternion.slerpQuaternions(start, end, t);
          camera.up.set(0, 1, 0).applyQuaternion(q);
          camera.position.set(0, 0, THREE.MathUtils.lerp(distance, fit, t)).applyQuaternion(q).add(controls.target);
          if (t < 1) this.invalidate();
          else this.turn = undefined;
        };
      }
      controls.update();
      this.invalidate();
    } };
  }

  private positionCamera(preset: ViewPreset | null, bounds = this.box) {
    if (bounds.isEmpty()) return;
    this.turn = undefined;
    const center = bounds.getCenter(new THREE.Vector3());
    const distance = this.fitDistance(bounds);
    const direction = preset ? this.turned(...VIEW_DIRS[preset]) : this.camera.position.clone().sub(this.controls.target);
    if (preset === "top") this.camera.up.copy(this.turned(0, 0, -1));
    else if (preset) this.camera.up.copy(this.turned(0, 1, 0));
    this.camera.position.copy(center).addScaledVector(direction.normalize(), distance);
    this.camera.near = distance / 1000;
    this.camera.far = distance * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
    this.invalidate();
  }

  private updateEdge(index: number) {
    const object = this.objects[index];
    const visible = this.edgesVisible && object.visible;
    let edge = this.edges[index];
    if (!edge && visible && !this.loading) {
      edge = new THREE.LineSegments(modelEdges(this.meshes[index], object.geometry),
        new THREE.LineBasicMaterial({ color: 0x1f2933, transparent: true, opacity: 0.55 }));
      this.edges[index] = edge;
      this.styleEdge(edge);
      edge.position.copy(object.position);
      this.group.add(edge);
    }
    if (edge) edge.visible = visible;
  }

  setEdges(visible: boolean) {
    this.edgesVisible = visible;
    this.edgeCursor = 0;
    this.edges.forEach((edge, i) => { if (edge) edge.visible = visible && this.objects[i].visible; });
    this.invalidate();
  }

  setPartVisible(index: number, visible: boolean) {
    if (this.objects[index].visible === visible) return;
    this.objects[index].visible = visible;
    this.key.shadow.needsUpdate = true;
    this.updateEdge(index);
    this.invalidate();
  }

  /** The face under a pointer position in the canvas, or null over empty space. */
  pick(clientX: number, clientY: number): PickedFace | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(pointer, this.camera);
    const hit = ray.intersectObjects(this.objects.filter(object => object.visible), false)
      .find(candidate => !this.section || this.section.distanceToPoint(candidate.point) >= 0);
    if (!hit || hit.faceIndex == null) return null;
    const index = hit.object.userData.index as number;
    const mesh = this.meshes[index];
    const brepIndex = mesh.faces.findIndex(face => hit.faceIndex! >= face.first && hit.faceIndex! <= face.last);
    const range = brepIndex >= 0 ? mesh.faces[brepIndex] : { first: hit.faceIndex, last: hit.faceIndex };
    const measured = this.measure(mesh, range.first, range.last);
    const surface = mesh.faces[brepIndex]?.surface;
    return { ...measured, surface, area: surface?.area ?? measured.area, mesh: index, part: mesh.name,
      face: brepIndex >= 0 ? brepIndex : hit.faceIndex, brep: brepIndex >= 0, point: hit.point.clone() };
  }

  /** Draws the given faces on top of the model in the highlight color. */
  highlight(faces: PickedFace[]) {
    this.highlights.children.forEach(disposeObject);
    this.highlights.clear();
    this.invalidate();
    for (const face of faces) {
      const mesh = this.meshes[face.mesh];
      const range = face.brep ? mesh.faces[face.face] : { first: face.face, last: face.face };
      const positions: number[] = [];
      for (let t = range.first; t <= range.last; t++) for (let k = 0; k < 3; k++) {
        const v = this.vertex(mesh, t * 3 + k);
        positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      this.highlights.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color: PICK, transparent: true, opacity: 0.72, side: THREE.DoubleSide,
        depthTest: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      })));
    }
  }

  /** Draws a line and endpoint dots between two picked points on top of the model. */
  setMeasureLine(a: THREE.Vector3 | null, b: THREE.Vector3 | null) {
    this.measureOverlay.children.forEach(disposeObject);
    this.measureOverlay.clear();
    this.invalidate();
    if (!a || !b) return;
    const lineGeo = new THREE.BufferGeometry().setFromPoints([a, b]);
    const lineMat = new THREE.LineBasicMaterial({ color: PICK, depthTest: false });
    const line = new THREE.Line(lineGeo, lineMat);
    line.renderOrder = 999;
    this.measureOverlay.add(line);
    const radius = Math.max(this.box.getSize(new THREE.Vector3()).length() * 0.008, 0.2);
    for (const pt of [a, b]) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 12), new THREE.MeshBasicMaterial({ color: PICK, depthTest: false }));
      dot.position.copy(pt);
      dot.renderOrder = 1000;
      this.measureOverlay.add(dot);
    }
  }

  /** Replace geometry in the current workspace without replacing its canvas or orbit controls. */
  resetProject() {
    this.turn = undefined;
    this.selectedPart = this.explodedBounds = null;
    this.setSection(null, 0, false);
    this.highlight([]);
    this.setMeasureLine(null, null);
    this.group.traverse(disposeObject);
    this.group.clear();
    this.shared = new WeakMap();
    this.triangles = this.edgeCursor = 0;
    this.meshes.length = this.objects.length = this.edges.length = 0;
    this.box.makeEmpty();
    this.updateShadow();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.renderer.domElement.ownerDocument.removeEventListener("pointermove", this.invalidate);
    this.controls.dispose();
    this.key.shadow.dispose();
    this.scene.traverse(disposeObject);
    this.group.clear();
    this.objects.length = this.meshes.length = this.edges.length = 0;
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private vertex(mesh: ModelMesh, corner: number) { return mesh.indices ? mesh.indices[corner] : corner; }

  private measure(mesh: ModelMesh, first: number, last: number) {
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), cross = new THREE.Vector3();
    const box = new THREE.Box3();
    let area = 0, normal: THREE.Vector3 | null = null, planar = true;
    const at = (target: THREE.Vector3, corner: number) => target.fromArray(mesh.positions, this.vertex(mesh, corner) * 3);
    for (let t = first; t <= last; t++) {
      at(a, t * 3); at(b, t * 3 + 1); at(c, t * 3 + 2);
      box.expandByPoint(a).expandByPoint(b).expandByPoint(c);
      cross.subVectors(b, a).cross(c.clone().sub(a));
      const twice = cross.length();
      area += twice / 2;
      if (twice < 1e-12) continue;
      cross.divideScalar(twice);
      if (!normal) normal = cross.clone();
      else if (normal.dot(cross) < 0.9999) planar = false;
    }
    return { area, normal: planar ? normal : null, size: box.getSize(new THREE.Vector3()) };
  }

  private fitCanvas() {
    const width = this.host.clientWidth, height = this.host.clientHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height);
    this.controls.handleResize();
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }
}
