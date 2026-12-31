import { Card } from "@/components/surface/surface";
import { Button } from "@/components/button/button";
import { FileText, Folder, X } from "lucide-react";
import { CAD_FILE_META, CadFaceIcon, CadFileIcon, CadMeasureIcon, cadFileKind, isCadFileKind, type CadFileKind } from "@/components/icons/cad-file-icon";
import { PdfIcon } from "@/components/icons/pdf-icon";
import { SolidcraftIcon } from "@/components/icons/solidcraft-icon";
import { WordIcon } from "@/components/icons/word-icon";
import { chatText } from "@/text/chat";
import styles from "./attachment-card.module.css";

export function AttachmentCard({ name, kind, subtitle: customSubtitle, onOpen, remove, removeLabel, disabled = false, dodgeOnly = false }: {
  name: string;
  kind?: "pdf" | "docx" | "solidcraft" | "cad-face" | "cad-measure" | CadFileKind;
  subtitle?: string;
  onOpen?: () => void;
  remove?: () => void;
  removeLabel?: string;
  disabled?: boolean;
  dodgeOnly?: boolean;
}) {
  const solidcraft = kind === "solidcraft";
  const cadFace = kind === "cad-face";
  const cadMeasure = kind === "cad-measure";
  const special = solidcraft || cadFace || cadMeasure;
  const folder = !special ? name.match(/^(.*)\/ \(\d+ file\)$/) : null;
  const label = solidcraft ? name.replace(/^SolidCraft:\s*/i, "") : folder ? folder[1] : name;
  const trimmed = name.trim();
  const pdf = !special && !folder && (kind === "pdf" || /\.pdf$/i.test(trimmed));
  const word = !special && !folder && !pdf && (kind === "docx" || /\.docx?$/i.test(trimmed));
  const cad = !special && !folder && !pdf && !word ? (isCadFileKind(kind) ? kind : cadFileKind(trimmed)) : null;
  const badgeKind = solidcraft ? "solidcraft" : cadFace ? "cad-face" : cadMeasure ? "cad-measure" : pdf ? "pdf" : word ? "word" : cad ?? undefined;
  const subtitle = customSubtitle ?? (solidcraft ? "SolidCraft" : cadFace ? "Mặt 3D" : cadMeasure ? "Phép đo 3D" : folder ? "Folder" : pdf ? "PDF" : word ? "Word" : cad ? CAD_FILE_META[cad].label : "File");
  const icon = solidcraft
    ? <SolidcraftIcon size={28} aria-hidden="true" />
    : cadFace
      ? <CadFaceIcon size={28} aria-hidden="true" />
      : cadMeasure
        ? <CadMeasureIcon size={28} aria-hidden="true" />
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
  return <Card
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
    {remove && <Button variant="plain" className={styles.remove} type="button" disabled={disabled} aria-label={removeLabel ?? `${chatText.removeFile}: ${label}`} onClick={(event) => { event.stopPropagation(); remove(); }}><X size={14} aria-hidden="true" /></Button>}
  </Card>;
}
