import * as THREE from "three";
import type { ViewDirection } from "./types";

// Each signed axis combination defines one plane of a bevelled cube.
export function selectorFaces(rotation: THREE.Quaternion) {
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

export function viewRotation([x, y, z]: ViewDirection) {
  const up = x === 0 && z === 0 ? new THREE.Vector3(0, 0, -y) : new THREE.Vector3(0, 1, 0);
  return new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().lookAt(new THREE.Vector3(x, y, z), new THREE.Vector3(), up));
}
