import * as THREE from "three";
import type { MissingRegion, Sketch } from "./mscad";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
import type { LoadedModel, ModelMesh } from "./load-model";
import { selectorFaces, viewRotation } from "./viewer/camera-views";
import {
  buildHighlightMesh,
  buildMeshObject,
  buildMissingRegionOutlines,
  buildSketchFace,
  buildSketchLineSegments,
  measureFaceTriangles,
  modelEdges,
} from "./viewer/geometry";
import {
  disposeObject,
  PICK,
  VIEW_DIRS,
  type DisplayMode,
  type PickedFace,
  type SectionAxis,
  type ViewDirection,
  type ViewPreset,
} from "./viewer/types";

export type { DisplayMode, PickedFace, SectionAxis, ViewDirection, ViewPreset };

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
    return buildSketchFace(this.meshes[face.mesh], face);
  }

  showMissingRegions(regions: MissingRegion[]) {
    // Bounds are in assembly coordinates. Keep them out of picking and model dimensions.
    for (const outline of buildMissingRegionOutlines(regions)) this.group.add(outline);
    this.invalidate();
  }

  showSketches(sketches: Sketch[], color = 0x1677ef) {
    const sketchOnly = this.box.isEmpty();
    for (const lines of buildSketchLineSegments(sketches, color)) {
      this.group.add(lines);
      if (sketchOnly) this.box.expandByObject(lines);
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
      const object = buildMeshObject(mesh, this.shared);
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
    this.triangles = this.meshes.reduce((n, m) => n + (m.indices?.length ?? m.positions.length / 3) / 3, 0);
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
    const measured = measureFaceTriangles(mesh, range.first, range.last);
    const surface = mesh.faces[brepIndex]?.surface;
    return {
      ...measured, surface, area: surface?.area ?? measured.area, mesh: index, part: mesh.name,
      face: brepIndex >= 0 ? brepIndex : hit.faceIndex, brep: brepIndex >= 0, point: hit.object.worldToLocal(hit.point.clone()),
    };
  }

  /** Draws the given faces on top of the model in the highlight color. */
  highlight(faces: PickedFace[]) {
    this.highlights.children.forEach(disposeObject);
    this.highlights.clear();
    this.invalidate();
    for (const face of faces) {
      this.highlights.add(buildHighlightMesh(this.meshes[face.mesh], face));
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
