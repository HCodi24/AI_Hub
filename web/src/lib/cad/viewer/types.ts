import * as THREE from "three";
import type { StepSurface } from "../load-model";

export type ViewPreset = "iso" | "top" | "front" | "right";
export type SectionAxis = "x" | "y" | "z";
export type ViewDirection = [number, number, number];
export type DisplayMode = "Original" | "CAD" | "Studio";

export type PickedFace = {
  mesh: number;
  part: string;
  /** B-rep face index, or the triangle index for plain mesh formats. */
  face: number;
  brep: boolean;
  /** Model coordinates before any exploded-view translation. */
  point: THREE.Vector3;
  area: number;
  surface?: StepSurface;
  /** Set when every triangle of the face points the same way. */
  normal: THREE.Vector3 | null;
  size: THREE.Vector3;
};

export const BASE = new THREE.Color("#9aa7b4");
export const PICK = new THREE.Color("#f0962b");
export const VIEW_DIRS: Record<ViewPreset, [number, number, number]> = {
  iso: [1, 0.8, 1.2],
  top: [0, 1, 0],
  front: [0, 0, 1],
  right: [1, 0, 0],
};

export function disposeObject(node: THREE.Object3D) {
  if (node instanceof THREE.Mesh || node instanceof THREE.LineSegments || node instanceof THREE.Line) {
    node.geometry.dispose();
    (Array.isArray(node.material) ? node.material : [node.material]).forEach(material => material.dispose());
  }
}
