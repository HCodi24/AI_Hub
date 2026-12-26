import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { LoadedModel, ModelMesh } from "./load-model";

export type ViewPreset = "iso" | "top" | "front" | "right";

export type PickedFace = {
  mesh: number;
  part: string;
  /** B-rep face index, or the triangle index for plain mesh formats. */
  face: number;
  brep: boolean;
  point: THREE.Vector3;
  area: number;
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
  private edges: THREE.LineSegments[] = [];
  private objects: THREE.Mesh[] = [];
  private meshes: ModelMesh[] = [];
  private resize: ResizeObserver;
  private frame = 0;
  readonly box = new THREE.Box3();

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    host.appendChild(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(1, 2, 3);
    this.camera.add(sun);
    this.scene.add(this.camera, this.group, this.highlights, this.measureOverlay);
    this.resize = new ResizeObserver(() => this.fitCanvas());
    this.resize.observe(host);
    this.fitCanvas();
    const loop = () => { this.controls.update(); this.renderer.render(this.scene, this.camera); this.frame = requestAnimationFrame(loop); };
    loop();
  }

  show(model: LoadedModel) {
    this.meshes = model.meshes;
    model.meshes.forEach((mesh, i) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
      if (mesh.indices) geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      if (mesh.normals) geometry.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
      else geometry.computeVertexNormals();
      const color = mesh.color ? new THREE.Color(...mesh.color) : BASE;
      const object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        color, metalness: 0.1, roughness: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      }));
      object.userData.index = i;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({ color: 0x1f2933, transparent: true, opacity: 0.55 }));
      this.objects.push(object);
      this.edges.push(edges);
      this.group.add(object, edges);
    });
    this.box.setFromObject(this.group);
    this.setView("iso");
  }

  fit() { this.setView("iso"); }

  setView(preset: ViewPreset) {
    if (this.box.isEmpty()) return;
    const center = this.box.getCenter(new THREE.Vector3());
    const radius = Math.max(this.box.getSize(new THREE.Vector3()).length() / 2, 1e-3);
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const [dx, dy, dz] = VIEW_DIRS[preset];
    this.camera.position.copy(center).add(new THREE.Vector3(dx, dy, dz).normalize().multiplyScalar(distance));
    this.camera.near = distance / 1000;
    this.camera.far = distance * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
  }

  setEdges(visible: boolean) { this.edges.forEach(edge => { edge.visible = visible; }); }

  /** The face under a pointer position in the canvas, or null over empty space. */
  pick(clientX: number, clientY: number): PickedFace | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(pointer, this.camera);
    const hit = ray.intersectObjects(this.objects, false)[0];
    if (!hit || hit.faceIndex == null) return null;
    const index = hit.object.userData.index as number;
    const mesh = this.meshes[index];
    const brepIndex = mesh.faces.findIndex(face => hit.faceIndex! >= face.first && hit.faceIndex! <= face.last);
    const range = brepIndex >= 0 ? mesh.faces[brepIndex] : { first: hit.faceIndex, last: hit.faceIndex };
    return { ...this.measure(mesh, range.first, range.last), mesh: index, part: mesh.name, face: brepIndex >= 0 ? brepIndex : hit.faceIndex, brep: brepIndex >= 0, point: hit.point.clone() };
  }

  /** Draws the given faces on top of the model in the highlight color. */
  highlight(faces: PickedFace[]) {
    this.highlights.children.forEach(disposeObject);
    this.highlights.clear();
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
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.controls.dispose();
    this.scene.traverse(disposeObject);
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
    const width = Math.max(this.host.clientWidth, 1), height = Math.max(this.host.clientHeight, 1);
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }
}
