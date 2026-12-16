import { FileText, Folder, X } from "lucide-react";
import { PdfIcon } from "@/components/icons/pdf-icon";
import { chatText } from "@/text/chat";
import styles from "./attachment-card.module.css";

export function AttachmentCard({ name, kind, remove, disabled = false }: { name: string; kind?: "pdf"; remove?: () => void; disabled?: boolean }) {
  const folder = name.match(/^(.*)\/ \(\d+ file\)$/);
  const label = folder ? folder[1] : name;
  const pdf = !folder && (kind === "pdf" || /\.pdf$/i.test(name.trim()));
  const Icon = folder ? Folder : pdf ? PdfIcon : FileText;
  return <div className={styles.card} title={label}>
    <span className={styles.icon} data-kind={pdf ? "pdf" : undefined}><Icon size={pdf ? 28 : 30} strokeWidth={1.6} aria-hidden="true" /></span>
    <div className={styles.label}><strong>{label}</strong><span>{folder ? "Folder" : pdf ? "PDF" : "File"}</span></div>
    {remove && <button className={styles.remove} type="button" disabled={disabled} aria-label={`${chatText.removeFile}: ${label}`} onClick={remove}><X size={14} aria-hidden="true" /></button>}
  </div>;
}
