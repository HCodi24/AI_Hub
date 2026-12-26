import { FileText, Folder, X } from "lucide-react";
import { PdfIcon } from "@/components/icons/pdf-icon";
import { SolidcraftIcon } from "@/components/icons/solidcraft-icon";
import { WordIcon } from "@/components/icons/word-icon";
import { chatText } from "@/text/chat";
import styles from "./attachment-card.module.css";

export function AttachmentCard({ name, kind, remove, removeLabel, disabled = false, dodgeOnly = false }: {
  name: string;
  kind?: "pdf" | "docx" | "solidcraft";
  remove?: () => void;
  removeLabel?: string;
  disabled?: boolean;
  dodgeOnly?: boolean;
}) {
  const solidcraft = kind === "solidcraft";
  const folder = !solidcraft ? name.match(/^(.*)\/ \(\d+ file\)$/) : null;
  const label = solidcraft ? name.replace(/^SolidCraft:\s*/i, "") : folder ? folder[1] : name;
  const trimmed = name.trim();
  const pdf = !solidcraft && !folder && (kind === "pdf" || /\.pdf$/i.test(trimmed));
  const word = !solidcraft && !folder && !pdf && (kind === "docx" || /\.docx?$/i.test(trimmed));
  const badgeKind = solidcraft ? "solidcraft" : pdf ? "pdf" : word ? "word" : undefined;
  const Icon = solidcraft ? SolidcraftIcon : folder ? Folder : pdf ? PdfIcon : word ? WordIcon : FileText;
  const subtitle = solidcraft ? "SolidCraft" : folder ? "Folder" : pdf ? "PDF" : word ? "Word" : "File";
  return <div className={styles.card} title={solidcraft ? name : label} data-companion-dodge-only={dodgeOnly ? "true" : undefined}>
    <span className={styles.icon} data-kind={badgeKind}><Icon size={badgeKind ? 28 : 30} strokeWidth={1.6} aria-hidden="true" /></span>
    <div className={styles.label}><strong>{label}</strong><span>{subtitle}</span></div>
    {remove && <button className={styles.remove} type="button" disabled={disabled} aria-label={removeLabel ?? `${chatText.removeFile}: ${label}`} onClick={remove}><X size={14} aria-hidden="true" /></button>}
  </div>;
}
