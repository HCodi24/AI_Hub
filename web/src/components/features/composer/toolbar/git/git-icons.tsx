import type { GitStatusFile } from "@/apis/git-branch.api";

export function GitBranchIcon({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="6" cy="5.5" r="2.5" />
    <circle cx="6" cy="18.5" r="2.5" />
    <circle cx="18" cy="5.5" r="2.5" />
    <line x1="6" y1="8" x2="6" y2="16" />
    <path d="M18 8v1.5a3 3 0 0 1-3 3H9a3 3 0 0 0-3 3" />
  </svg>;
}

export function GitFileStatusSquare({ status, title, className }: {
  status: GitStatusFile["status"];
  title: string;
  className?: string;
}) {
  return <span className={className} data-status={status} role="img" aria-label={title} title={title}>
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.25" y="1.25" width="13.5" height="13.5" rx="2.75" stroke="currentColor" strokeWidth="1.5" />
      {status === "modified" && <circle cx="8" cy="8" r="2.25" fill="currentColor" />}
      {(status === "added" || status === "untracked") && <>
        <line x1="8" y1="4.75" x2="8" y2="11.25" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="4.75" y1="8" x2="11.25" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </>}
      {status === "deleted" && (
        <line x1="4.75" y1="8" x2="11.25" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      )}
      {status === "renamed" && <>
        <line x1="4.5" y1="8" x2="11" y2="8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M8.75 5.5 11.25 8l-2.5 2.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </>}
      {status === "conflict" && <>
        <line x1="8" y1="4.5" x2="8" y2="8.75" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="8" cy="11.25" r="0.95" fill="currentColor" />
      </>}
    </svg>
  </span>;
}
