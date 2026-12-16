import type { LucideProps } from "lucide-react";

/** Folded document with a red PDF badge for attachment cards; lucide-compatible props. */
export function PdfIcon({ size = 24, color: _color, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absolute, ...props }: LucideProps) {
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
      d="M7.5 23.4 V17.6 H9.8 C11 17.6 11.6 18.25 11.6 19.3 C11.6 20.35 11 21 9.8 21 H7.5"
      stroke="#ffffff"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M14.3 17.6 H16.1 C17.7 17.6 18.5 18.75 18.5 20.5 C18.5 22.25 17.7 23.4 16.1 23.4 H14.3 Z"
      stroke="#ffffff"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M24.5 17.6 H21.3 V23.4 M21.3 20.5 H23.9"
      stroke="#ffffff"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>;
}
