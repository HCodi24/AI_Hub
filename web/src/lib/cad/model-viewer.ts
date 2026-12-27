import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { LoadedModel, ModelMesh, StepSurface } from "./load-model";

export type ViewPreset = "iso" | "top" | "front" | "right";
export type SectionAxis = "x" | "y" | "z";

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
  top: [0, 1, 0.001],
  front: [0, 0, 1],
  right: [1, 0, 0],
};

function disposeObject(node: THREE.Object3D) {
  if (node instanceof THREE.Mesh || node instanceof THREE.LineSegments || node instanceof THREE.Line) {
    node.geometry.dispose();
    (Array.isArray(node.material) ? node.material : [node.material]).forEach(material => material.dispose());
  }
}

/** A three.js scene with orbit controls, face picking, measurement line and fit-to-view for one loaded model. */
export class ModelViewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1e7);
  private controls: OrbitControls;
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
  private loading = false;
  private edgeCursor = 0;
  private moving = false;
  private keepSharp = false;
  private readonly pixelRatio = Math.min(window.devicePixelRatio, 2);
  readonly box = new THREE.Box3();

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(this.pixelRatio);
    host.appendChild(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.addEventListener("change", this.invalidate);
    this.controls.addEventListener("start", () => {
      this.userMoved = true;
      this.moving = true;
      this.invalidate();
    });
    this.controls.addEventListener("end", () => { this.moving = false; this.invalidate(); });
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(1, 2, 3);
    this.camera.add(sun);
    this.scene.add(this.camera, this.group, this.highlights, this.measureOverlay);
    this.resize = new ResizeObserver(() => this.fitCanvas());
    this.resize.observe(host);
    this.fitCanvas();
  }

  setKeepSharp(enabled: boolean) {
    this.keepSharp = enabled;
    this.invalidate();
  }

  setLoading(loading: boolean) {
    this.loading = loading;
    this.edgeCursor = 0;
    this.invalidate();
  }

  private invalidate = () => {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.host.clientWidth || !this.host.clientHeight) return;
      // OrbitControls emits change again while damping is still active.
      this.controls.update();
      const draft = this.loading || this.moving;
      const reduceResolution = this.loading || (this.moving && !this.keepSharp);
      const ratio = reduceResolution ? Math.min(1, this.pixelRatio) : this.pixelRatio;
      if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio);
      if (!draft && this.edgesVisible && this.edgeCursor < this.objects.length) {
        const deadline = performance.now() + 5;
        do {
          this.updateEdge(this.edgeCursor++);
        } while (this.edgeCursor < this.objects.length && performance.now() < deadline);
        if (this.edgeCursor < this.objects.length) this.invalidate();
      }
      this.renderer.render(this.scene, this.camera);
    });
  };

  async append(model: LoadedModel, signal: AbortSignal, file?: string) {
    let started = performance.now();
    for (const mesh of model.meshes) {
      const i = this.meshes.length;
      this.meshes.push(file ? { ...mesh, name: file + " / " + mesh.name } : mesh);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
      if (mesh.indices) geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      if (mesh.normals) geometry.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
      else geometry.computeVertexNormals();
      const color = mesh.color ? new THREE.Color(...mesh.color) : BASE;
      // OCCT allocates a separate vertex range per face, even along shared edges.
      const vertexColors = mesh.faces.some(face => face.color != null);
      if (vertexColors) {
        const colors = new Float32Array(mesh.positions.length);
        for (let k = 0; k < colors.length; k += 3) color.toArray(colors, k);
        for (const face of mesh.faces) {
          if (!face.color) continue;
          for (let k = face.first * 3; k < (face.last + 1) * 3; k++) {
            colors.set(face.color, 3 * this.vertex(mesh, k));
          }
        }
        geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      }
      const object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        color: vertexColors ? 0xffffff : color, vertexColors, metalness: 0.1, roughness: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      }));
      object.userData.index = i;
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

  private positionCamera(preset: ViewPreset | null, bounds = this.box) {
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, 1e-3);
    const halfAngle = Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * Math.min(1, this.camera.aspect));
    const distance = radius / Math.sin(halfAngle);
    const direction = preset ? new THREE.Vector3(...VIEW_DIRS[preset]) : this.camera.position.clone().sub(this.controls.target);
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
      edge = new THREE.LineSegments(new THREE.EdgesGeometry(object.geometry, 30),
        new THREE.LineBasicMaterial({ color: 0x1f2933, transparent: true, opacity: 0.55 }));
      this.edges[index] = edge;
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

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.controls.removeEventListener("change", this.invalidate);
    this.controls.dispose();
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
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }
}
