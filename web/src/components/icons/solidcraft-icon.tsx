import type { LucideProps } from "lucide-react";

/** Interlocking stepped 3D CAD block matching SolidCraft's app icon; lucide-compatible props. */
export function SolidcraftIcon({ size = 24, color: _color, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absolute, ...props }: LucideProps) {
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width={size} height={size} fill="none" {...props}>
    {/* Upper recessed right-facing vertical step */}
    <path d="M21.89 5.8 L16 9.2 V16 L21.89 12.6 Z" fill="#1759c9" />
    {/* Lower-right horizontal ledge */}
    <path d="M21.89 12.6 L27.78 16 L21.89 19.4 L16 16 Z" fill="#38a3ff" />
    {/* Top L-shaped face */}
    <path d="M16 2.4 L21.89 5.8 L16 9.2 L21.89 12.6 L16 16 L4.22 9.2 Z" fill="#38a3ff" />
    {/* Left stepped face */}
    <path d="M4.22 9.2 L16 16 V29.6 L10.11 26.2 V19.4 L4.22 16 Z" fill="#2185f5" />
    {/* Right L-shaped face */}
    <path d="M16 16 L21.89 12.6 V19.4 L27.78 16 V22.8 L16 29.6 Z" fill="#1759c9" />
    {/* Crisp inner seams separating the interlocking faces */}
    <path
      d="M4.22 9.2 L16 16 L21.89 12.6 M16 16 V29.6 M21.89 5.8 L16 9.2 L21.89 12.6 V19.4 L27.78 16"
      stroke="#0b2d6b"
      strokeOpacity={0.35}
      strokeWidth={0.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>;
}
