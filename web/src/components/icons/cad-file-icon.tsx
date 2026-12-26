import type { LucideProps } from "lucide-react";

export type CadFileKind = "step" | "iges" | "stl" | "glb" | "obj";
export type CadSelectionKind = "file" | "face" | "measure";

export const CAD_FILE_META: Record<CadFileKind, { label: string; color: string }> = {
  step: { label: "STEP", color: "#d97706" },
  iges: { label: "IGES", color: "#0d9488" },
  stl: { label: "STL", color: "#7c3aed" },
  glb: { label: "GLB", color: "#059669" },
  obj: { label: "OBJ", color: "#4f46e5" },
};

export const CAD_SELECTION_COLOR = {
  face: "#0891b2",
  measure: "#e11d48",
} as const;

export function cadFileKind(name: string): CadFileKind | null {
  const trimmed = name.trim();
  if (/\.(step|stp)$/i.test(trimmed)) return "step";
  if (/\.(iges|igs)$/i.test(trimmed)) return "iges";
  if (/\.stl$/i.test(trimmed)) return "stl";
  if (/\.glb$/i.test(trimmed)) return "glb";
  if (/\.obj$/i.test(trimmed)) return "obj";
  return null;
}

export function isCadFileKind(value: string | undefined): value is CadFileKind {
  return value === "step" || value === "iges" || value === "stl" || value === "glb" || value === "obj";
}

export function parseCadSelectionLabel(label: string): {
  fileName: string;
  detail: string;
  kind: CadFileKind;
  selectionKind: CadSelectionKind;
} | null {
  const [rawName, ...rest] = label.split(" · ");
  const fileName = rawName.trim();
  const kind = cadFileKind(fileName);
  if (!kind) return null;
  const detail = rest.join(" · ").trim();
  const selectionKind: CadSelectionKind = !detail
    ? "file"
    : /^Đo\b/i.test(detail)
      ? "measure"
      : "face";
  return { fileName, detail, kind, selectionKind };
}

function BadgeLetters({ kind }: { kind: CadFileKind }) {
  const stroke = {
    stroke: "#ffffff",
    strokeWidth: 1.55,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (kind) {
    case "step":
      // STP
      return <>
        <path d="M11.0 18.45 C10.6 17.85 9.9 17.6 9.0 17.6 C7.8 17.6 7.1 18.15 7.1 19.0 C7.1 19.85 7.75 20.2 9.1 20.5 C10.45 20.8 11.1 21.15 11.1 22.0 C11.1 22.85 10.35 23.4 9.05 23.4 C8.1 23.4 7.45 23.15 7.0 22.55" {...stroke} />
        <path d="M13.8 17.6 H18.2 M16.0 17.6 V23.4" {...stroke} />
        <path d="M20.9 23.4 V17.6 H23.1 C24.25 17.6 24.85 18.25 24.85 19.3 C24.85 20.35 24.25 21.0 23.1 21.0 H20.9" {...stroke} />
      </>;
    case "iges":
      // IGS
      return <>
        <path d="M7.8 17.6 H10.6 M9.2 17.6 V23.4 M7.8 23.4 H10.6" {...stroke} />
        <path d="M17.9 18.45 C17.45 17.85 16.8 17.6 16.0 17.6 C14.65 17.6 13.9 18.75 13.9 20.5 C13.9 22.25 14.65 23.4 16.0 23.4 C17.3 23.4 18.0 22.65 18.0 21.3 V20.7 H16.2" {...stroke} />
        <path d="M24.8 18.45 C24.4 17.85 23.7 17.6 22.8 17.6 C21.6 17.6 20.9 18.15 20.9 19.0 C20.9 19.85 21.55 20.2 22.9 20.5 C24.25 20.8 24.9 21.15 24.9 22.0 C24.9 22.85 24.15 23.4 22.85 23.4 C21.9 23.4 21.25 23.15 20.8 22.55" {...stroke} />
      </>;
    case "stl":
      // STL
      return <>
        <path d="M11.0 18.45 C10.6 17.85 9.9 17.6 9.0 17.6 C7.8 17.6 7.1 18.15 7.1 19.0 C7.1 19.85 7.75 20.2 9.1 20.5 C10.45 20.8 11.1 21.15 11.1 22.0 C11.1 22.85 10.35 23.4 9.05 23.4 C8.1 23.4 7.45 23.15 7.0 22.55" {...stroke} />
        <path d="M13.8 17.6 H18.2 M16.0 17.6 V23.4" {...stroke} />
        <path d="M21.1 17.6 V23.4 H24.7" {...stroke} />
      </>;
    case "glb":
      // GLB
      return <>
        <path d="M11.1 18.45 C10.65 17.85 10.0 17.6 9.2 17.6 C7.85 17.6 7.1 18.75 7.1 20.5 C7.1 22.25 7.85 23.4 9.2 23.4 C10.5 23.4 11.2 22.65 11.2 21.3 V20.7 H9.4" {...stroke} />
        <path d="M14.3 17.6 V23.4 H17.9" {...stroke} />
        <path d="M20.9 23.4 V17.6 H23.0 C24.1 17.6 24.65 18.15 24.65 19.05 C24.65 19.85 24.15 20.35 23.15 20.45 C24.25 20.55 24.85 21.1 24.85 21.95 C24.85 22.85 24.25 23.4 23.1 23.4 Z M20.9 20.45 H23.1" {...stroke} />
      </>;
    case "obj":
      // OBJ
      return <>
        <ellipse cx="9.15" cy="20.5" rx="2.05" ry="2.9" {...stroke} />
        <path d="M14.1 23.4 V17.6 H16.2 C17.3 17.6 17.85 18.15 17.85 19.05 C17.85 19.85 17.35 20.35 16.35 20.45 C17.45 20.55 18.05 21.1 18.05 21.95 C18.05 22.85 17.45 23.4 16.3 23.4 Z M14.1 20.45 H16.3" {...stroke} />
        <path d="M24.4 17.6 V21.6 C24.4 22.7 23.65 23.4 22.55 23.4 C21.75 23.4 21.2 23.05 20.9 22.5" {...stroke} />
      </>;
  }
}

/** Folded document with a color-coded 3D CAD format badge (matching WordIcon/PdfIcon). */
export function CadFileIcon({
  kind,
  size = 24,
  color,
  strokeWidth: _strokeWidth,
  absoluteStrokeWidth: _absolute,
  style,
  ...props
}: LucideProps & { kind: CadFileKind }) {
  return <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 32 32"
    width={size}
    height={size}
    fill="none"
    style={{ color: color ?? CAD_FILE_META[kind].color, ...style }}
    {...props}
  >
    <path
      d="M8.5 3 H19.5 L26 9.5 V27 A2 2 0 0 1 24 29 H8.5 A2 2 0 0 1 6.5 27 V5 A2 2 0 0 1 8.5 3 Z"
      fill="var(--color-surface-raised)"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinejoin="round"
    />
    <path
      d="M19.5 3 V7.5 A2 2 0 0 0 21.5 9.5 H26 Z"
      fill="color-mix(in srgb, currentColor 20%, var(--color-surface-raised))"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinejoin="round"
    />
    {/* Isometric 3D cube mark above the format badge */}
    <path
      d="M13 5.4 L16.5 7.4 L13 9.4 L9.5 7.4 Z"
      fill="color-mix(in srgb, currentColor 28%, var(--color-surface-raised))"
    />
    <path
      d="M13 5.4 L16.5 7.4 V11.4 L13 13.4 L9.5 11.4 V7.4 Z M9.5 7.4 L13 9.4 L16.5 7.4 M13 9.4 V13.4"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect x="3" y="15" width="26" height="11" rx="2.5" fill="currentColor" />
    <BadgeLetters kind={kind} />
  </svg>;
}

/** Isometric 3D cube with a highlighted selected face (used for picked 3D face cards). */
export function CadFaceIcon({
  size = 24,
  color,
  strokeWidth: _strokeWidth,
  absoluteStrokeWidth: _absolute,
  style,
  ...props
}: LucideProps) {
  return <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 32 32"
    width={size}
    height={size}
    fill="none"
    style={{ color: color ?? CAD_SELECTION_COLOR.face, ...style }}
    {...props}
  >
    <path
      d="M5.6 10 L16 16 V28 L5.6 22 Z"
      fill="var(--color-surface-raised)"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinejoin="round"
    />
    <path
      d="M16 16 L26.4 10 V22 L16 28 Z"
      fill="color-mix(in srgb, currentColor 16%, var(--color-surface-raised))"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinejoin="round"
    />
    <path
      d="M16 4 L26.4 10 L16 16 L5.6 10 Z"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinejoin="round"
    />
    <circle cx="16" cy="10" r="1.9" fill="#ffffff" />
  </svg>;
}

/** CAD dimension callout icon with witness lines and two-way arrow (used for 3D measurement cards). */
export function CadMeasureIcon({
  size = 24,
  color,
  strokeWidth: _strokeWidth,
  absoluteStrokeWidth: _absolute,
  style,
  ...props
}: LucideProps) {
  return <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 32 32"
    width={size}
    height={size}
    fill="none"
    style={{ color: color ?? CAD_SELECTION_COLOR.measure, ...style }}
    {...props}
  >
    <rect
      x="5.5"
      y="18.5"
      width="21"
      height="6.5"
      rx="1.8"
      fill="color-mix(in srgb, currentColor 16%, var(--color-surface-raised))"
      stroke="currentColor"
      strokeWidth={1.6}
    />
    <path
      d="M11 18.5 V21.8 M16 18.5 V22.8 M21 18.5 V21.8"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
    />
    <path
      d="M5.5 6.5 V16 M26.5 6.5 V16"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
    />
    <path
      d="M7.5 11.2 H24.5 M11 7.8 L7.5 11.2 L11 14.6 M21 7.8 L24.5 11.2 L21 14.6"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>;
}
