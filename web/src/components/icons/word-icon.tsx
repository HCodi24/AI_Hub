import type { LucideProps } from "lucide-react";

/** Folded document with a blue DOC badge for Word attachment cards; lucide-compatible props. */
export function WordIcon({ size = 24, color: _color, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absolute, ...props }: LucideProps) {
  return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width={size} height={size} fill="none" {...props}>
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
    <rect x="3" y="15" width="26" height="11" rx="2.5" fill="currentColor" />
    <path
      d="M7.1 17.6 H8.9 C10.35 17.6 11.1 18.75 11.1 20.5 C11.1 22.25 10.35 23.4 8.9 23.4 H7.1 Z"
      stroke="#ffffff"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <ellipse
      cx="16"
      cy="20.5"
      rx="2.05"
      ry="2.9"
      stroke="#ffffff"
      strokeWidth={1.55}
    />
    <path
      d="M24.9 18.45 C24.4 17.85 23.75 17.6 22.95 17.6 C21.6 17.6 20.85 18.75 20.85 20.5 C20.85 22.25 21.6 23.4 22.95 23.4 C23.75 23.4 24.4 23.15 24.9 22.55"
      stroke="#ffffff"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>;
}
