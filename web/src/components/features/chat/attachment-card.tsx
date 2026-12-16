import { FileText, Folder, X } from "lucide-react";
import { PdfIcon } from "@/components/icons/pdf-icon";
import { WordIcon } from "@/components/icons/word-icon";
import { chatText } from "@/text/chat";
import styles from "./attachment-card.module.css";

export function AttachmentCard({ name, kind, remove, disabled = false }: { name: string; kind?: "pdf" | "docx"; remove?: () => void; disabled?: boolean }) {
  const folder = name.match(/^(.*)\/ \(\d+ file\)$/);
  const label = folder ? folder[1] : name;
  const trimmed = name.trim();
  const pdf = !folder && (kind === "pdf" || /\.pdf$/i.test(trimmed));
  const word = !folder && !pdf && (kind === "docx" || /\.docx?$/i.test(trimmed));
  const badgeKind = pdf ? "pdf" : word ? "word" : undefined;
  const Icon = folder ? Folder : pdf ? PdfIcon : word ? WordIcon : FileText;
  return <div className={styles.card} title={label}>
    <span className={styles.icon} data-kind={badgeKind}><Icon size={badgeKind ? 28 : 30} strokeWidth={1.6} aria-hidden="true" /></span>
    <div className={styles.label}><strong>{label}</strong><span>{folder ? "Folder" : pdf ? "PDF" : word ? "Word" : "File"}</span></div>
    {remove && <button className={styles.remove} type="button" disabled={disabled} aria-label={`${chatText.removeFile}: ${label}`} onClick={remove}><X size={14} aria-hidden="true" /></button>}
  </div>;
}
