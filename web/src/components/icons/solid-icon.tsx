import type { LucideProps } from "lucide-react";

/** Sculpted isometric 3D solid block with crisp seams for MSCAD Solid modeling, in the MutiS brand colors; lucide-compatible props. */
export function SolidIcon({ size = 24, color: _color, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absolute, ...props }: LucideProps) {
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width={size} height={size} fill="none" {...props}>
    <path
      d="M 50 16 L 74.6 30.2 L 50 44.4 L 25.4 30.2 Z"
      fill="#79DEFD"
      stroke="#79DEFD"
      strokeWidth={4.5}
      strokeLinejoin="round"
    />
    <path
      d="M 20.6 38.5 L 45.2 52.7 V 81.2 L 20.6 67 Z"
      fill="#697DFC"
      stroke="#697DFC"
      strokeWidth={4.5}
      strokeLinejoin="round"
    />
    <path
      d="M 54.8 52.7 L 79.4 38.5 V 67 L 54.8 81.2 Z"
      fill="#697DFC"
      stroke="#697DFC"
      strokeWidth={4.5}
      strokeLinejoin="round"
      opacity={0.6}
    />
  </svg>;
}
