import type { LucideProps } from "lucide-react";

/** Drafting set-square and two-piece stylus for MSCAD Sketch, in the MutiS brand colors; lucide-compatible props. */
export function SketchIcon({ size = 24, color: _color, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absolute, ...props }: LucideProps) {
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width={size} height={size} fill="none" {...props}>
    <path
      d="M 18 36 V 82 H 64 Z"
      stroke="#79DEFD"
      strokeWidth={8}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M 48 52 L 52.3 41.3 L 58.7 47.7 Z"
      fill="#697DFC"
      stroke="#697DFC"
      strokeWidth={3}
      strokeLinejoin="round"
    />
    <path
      d="M 55.35 33.35 L 71.35 17.35 A 8 8 0 0 1 82.65 28.65 L 66.65 44.65 Z"
      fill="#697DFC"
      stroke="#697DFC"
      strokeWidth={2.5}
      strokeLinejoin="round"
    />
  </svg>;
}
