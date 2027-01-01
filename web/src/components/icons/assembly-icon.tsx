import type { LucideProps } from "lucide-react";

/** Upper 3D part aligning coaxially onto a base plate for MSCAD Assembly, in the MutiS brand colors; lucide-compatible props. */
export function AssemblyIcon({ size = 24, color: _color, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absolute, ...props }: LucideProps) {
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width={size} height={size} fill="none" {...props}>
    <path
      d="M 50 51 L 81 65 L 50 79 L 19 65 Z"
      fill="#79DEFD"
      fillOpacity={0.28}
      stroke="#79DEFD"
      strokeWidth={5}
      strokeLinejoin="round"
    />
    <path
      d="M 19 67 L 50 81 V 89 L 19 75 Z"
      fill="#697DFC"
      stroke="#697DFC"
      strokeWidth={3}
      strokeLinejoin="round"
    />
    <path
      d="M 50 81 L 81 67 V 75 L 50 89 Z"
      fill="#697DFC"
      stroke="#697DFC"
      strokeWidth={3}
      strokeLinejoin="round"
      opacity={0.6}
    />
    <path d="M 50 47 V 62" stroke="#79DEFD" strokeWidth={6.5} strokeLinecap="round" />
    <circle cx="50" cy="64" r="4.5" fill="#697DFC" />
    <path
      d="M 50 12 L 70 23.5 L 50 35 L 30 23.5 Z"
      fill="#79DEFD"
      stroke="#79DEFD"
      strokeWidth={3.5}
      strokeLinejoin="round"
    />
    <path
      d="M 30 23.5 L 50 35 V 46 L 30 34.5 Z"
      fill="#697DFC"
      stroke="#697DFC"
      strokeWidth={3.5}
      strokeLinejoin="round"
    />
    <path
      d="M 50 35 L 70 23.5 V 34.5 L 50 46 Z"
      fill="#697DFC"
      stroke="#697DFC"
      strokeWidth={3.5}
      strokeLinejoin="round"
      opacity={0.6}
    />
  </svg>;
}
