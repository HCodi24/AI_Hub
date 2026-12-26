import { FileText, Folder, X } from "lucide-react";
import { CAD_FILE_META, CadFileIcon, cadFileKind, isCadFileKind, type CadFileKind } from "@/components/icons/cad-file-icon";
import { PdfIcon } from "@/components/icons/pdf-icon";
import { SolidcraftIcon } from "@/components/icons/solidcraft-icon";
import { WordIcon } from "@/components/icons/word-icon";
import { chatText } from "@/text/chat";
import styles from "./attachment-card.module.css";

export function AttachmentCard({ name, kind, subtitle: customSubtitle, onOpen, remove, removeLabel, disabled = false, dodgeOnly = false }: {
  name: string;
  kind?: "pdf" | "docx" | "solidcraft" | CadFileKind;
  subtitle?: string;
  onOpen?: () => void;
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
  const cad = !solidcraft && !folder && !pdf && !word ? (isCadFileKind(kind) ? kind : cadFileKind(trimmed)) : null;
  const badgeKind = solidcraft ? "solidcraft" : pdf ? "pdf" : word ? "word" : cad ?? undefined;
  const subtitle = customSubtitle ?? (solidcraft ? "SolidCraft" : folder ? "Folder" : pdf ? "PDF" : word ? "Word" : cad ? CAD_FILE_META[cad].label : "File");
  const icon = solidcraft
    ? <SolidcraftIcon size={28} aria-hidden="true" />
    : folder
      ? <Folder size={30} strokeWidth={1.6} aria-hidden="true" />
      : pdf
        ? <PdfIcon size={28} aria-hidden="true" />
        : word
          ? <WordIcon size={28} aria-hidden="true" />
          : cad
            ? <CadFileIcon kind={cad} size={28} aria-hidden="true" />
            : <FileText size={30} strokeWidth={1.6} aria-hidden="true" />;
  const interactive = Boolean(onOpen);
  return <div
    className={styles.card}
    data-clickable={interactive ? "true" : undefined}
    role={interactive ? "button" : undefined}
    tabIndex={interactive ? 0 : undefined}
    title={solidcraft ? name : customSubtitle ? `${label} · ${customSubtitle}` : label}
    data-companion-dodge-only={dodgeOnly ? "true" : undefined}
    onClick={interactive ? () => onOpen?.() : undefined}
    onKeyDown={interactive ? (event) => {
      if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        onOpen?.();
      }
    } : undefined}
  >
    <span className={styles.icon} data-kind={badgeKind}>{icon}</span>
    <div className={styles.label}><strong>{label}</strong><span title={subtitle}>{subtitle}</span></div>
    {remove && <button className={styles.remove} type="button" disabled={disabled} aria-label={removeLabel ?? `${chatText.removeFile}: ${label}`} onClick={(event) => { event.stopPropagation(); remove(); }}><X size={14} aria-hidden="true" /></button>}
  </div>;
}
