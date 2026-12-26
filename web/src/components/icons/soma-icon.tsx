import type { LucideProps } from "lucide-react";

/** Dark squircle with SOMA's amber-orange solid-top cube and speech-bubble tail; lucide-compatible props. */
export function SomaIcon({ size = 24, color: _color, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absolute, ...props }: LucideProps) {
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width={size} height={size} fill="none" {...props}>
    <rect x="2" y="2" width="28" height="28" rx="7" fill="#1b1e23" />
    {/* Solid amber top face */}
    <path
      d="M17 6.5 L24.2 10.6 L17 14.7 L9.8 10.6 Z"
      fill="#f0962b"
      stroke="#f0962b"
      strokeWidth={1.6}
      strokeLinejoin="round"
    />
    {/* Right hollow face */}
    <path
      d="M24.2 10.6 V19 L17 23.1 V14.7"
      stroke="#f0962b"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    {/* Left hollow face with speech-bubble tail */}
    <path
      d="M9.8 10.6 V17.2 L7.8 24.2 L13.4 21 L17 23.1"
      stroke="#f0962b"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>;
}
