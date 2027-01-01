import * as THREE from "three";
import { frame, instances, pathPoints, type Plane, type Point } from "../sketch";
import type { MissingRegion, Sketch } from "../mscad";
import type { ModelMesh } from "../load-model";
import { BASE, PICK, type PickedFace } from "./types";

export function meshVertex(mesh: ModelMesh, corner: number) {
  return mesh.indices ? mesh.indices[corner] : corner;
}

export function modelEdges(mesh: ModelMesh, geometry: THREE.BufferGeometry) {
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

export function buildMeshObject(mesh: ModelMesh, shared: WeakMap<Float32Array, THREE.BufferGeometry>) {
  const color = mesh.color ? new THREE.Color(...mesh.color) : BASE;
  // OCCT allocates a separate vertex range per face, even along shared edges.
  const faceAlpha = mesh.faces.some(face => face.opacity != null);
  const stride = faceAlpha ? 4 : 3;
  const vertexColors = faceAlpha || mesh.faces.some(face => face.color != null);
  let geometry = vertexColors ? undefined : shared.get(mesh.positions);
  if (!geometry || geometry.index?.array !== (mesh.indices ?? undefined) ||
      (mesh.normals && geometry.getAttribute("normal").array !== mesh.normals)) {
    geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    if (mesh.indices) geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    if (mesh.normals) geometry.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
    else geometry.computeVertexNormals();
    if (!vertexColors) shared.set(mesh.positions, geometry);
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
        const offset = stride * meshVertex(mesh, k);
        if (face.color) colors.set(face.color, offset);
        if (face.opacity != null) colors[offset + 3] = face.opacity;
      }
    }
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, stride));
  }
  const transparent = (mesh.opacity ?? 1) < 1 || mesh.faces.some(f => (f.opacity ?? 1) < 1);
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    transparent, opacity: faceAlpha ? 1 : mesh.opacity ?? 1, depthWrite: !transparent,
    color: vertexColors ? 0xffffff : color, vertexColors, metalness: 0.1, roughness: 0.6,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  }));
}

export function buildSketchFace(mesh: ModelMesh, face: PickedFace) {
  const range = mesh.faces[face.face];
  if (!face.brep || !face.normal || !range) return;
  const plane: Plane = {
    label: ("Mặt " + (face.face + 1) + " · " + face.part).slice(0, 160),
    normal: face.normal.toArray(),
    origin: face.point.toArray(),
  };
  const { local } = frame(plane);
  const edges = new Map<string, [Point, Point]>();
  const at = (i: number) => local(new THREE.Vector3().fromArray(mesh.positions, i * 3).toArray());
  for (let i = range.first; i <= range.last; i++) for (let j = 0; j < 3; j++) {
    const a = meshVertex(mesh, i * 3 + j), b = meshVertex(mesh, i * 3 + (j + 1) % 3);
    const key = a < b ? a + ":" + b : b + ":" + a;
    if (!edges.delete(key)) edges.set(key, [at(a), at(b)]);
  }
  return { plane, outline: Array.from(edges.values()).slice(0, 2048) };
}

export function buildMissingRegionOutlines(regions: MissingRegion[]) {
  const result: THREE.LineSegments[] = [];
  for (const edge of [true, false]) {
    const lines: number[] = [];
    for (const region of regions) {
      if (region.edge !== edge) continue;
      const corners = region.corners;
      for (let k = 0; k < 4; k++) lines.push(...corners[k], ...corners[(k + 1) % 4]);
    }
    if (!lines.length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
    const outline = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
      color: edge ? 0xff2038 : 0xff9400, depthTest: false, depthWrite: false,
    }));
    outline.renderOrder = 910;
    result.push(outline);
  }
  return result;
}

export function buildSketchLineSegments(sketches: Sketch[], color = 0x1677ef) {
  const result: THREE.LineSegments[] = [];
  for (const sketch of sketches) {
    const { world } = frame(sketch.plane);
    for (const construction of [false, true]) {
      const coords: number[] = [];
      for (const s of sketch.strokes.flatMap(instances)) {
        if (s.construction !== construction) continue;
        const points = pathPoints(s).map(world);
        for (let i = 1; i < points.length; i++) coords.push(...points[i - 1], ...points[i]);
      }
      if (!coords.length) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(coords, 3));
      const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
        color: construction ? 0xda8112 : color, depthTest: false, depthWrite: false,
      }));
      lines.renderOrder = 900;
      result.push(lines);
    }
  }
  return result;
}

export function buildHighlightMesh(mesh: ModelMesh, face: PickedFace) {
  const range = face.brep ? mesh.faces[face.face] : { first: face.face, last: face.face };
  const positions: number[] = [];
  for (let t = range.first; t <= range.last; t++) for (let k = 0; k < 3; k++) {
    const v = meshVertex(mesh, t * 3 + k);
    positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    color: PICK, transparent: true, opacity: 0.72, side: THREE.DoubleSide,
    depthTest: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
}

export function measureFaceTriangles(mesh: ModelMesh, first: number, last: number) {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), cross = new THREE.Vector3();
  const box = new THREE.Box3();
  let area = 0, normal: THREE.Vector3 | null = null, planar = true;
  const at = (target: THREE.Vector3, corner: number) => target.fromArray(mesh.positions, meshVertex(mesh, corner) * 3);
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
