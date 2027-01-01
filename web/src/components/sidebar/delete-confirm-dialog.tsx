import { Info } from "lucide-react";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import { chatText } from "@/text/chat";
import styles from "./sidebar.module.css";

export function DeleteConfirmDialog({
  title,
  lead,
  error,
  busy,
  mode,
  disabled,
  onClose,
  onKeep,
  onPurge,
}: {
  title: string;
  lead: string;
  error?: string | null;
  busy: boolean;
  mode: "keep" | "purge" | null;
  disabled: boolean;
  onClose: () => void;
  onKeep: () => void;
  onPurge: () => void;
}) {
  return <Dialog title={title} iconClose className={styles.deleteDialog} close={onClose}>
    <p className={styles.deleteLead}>{lead}</p>
    <ul className={styles.deleteModes}>
      <li className={styles.deleteMode}>
        <strong>{chatText.deleteChatOnly}</strong>
        <span>{chatText.deleteChatOnlyHint}</span>
      </li>
      <li className={styles.deleteMode} data-danger>
        <strong>{chatText.deleteChatAndData}</strong>
        <span>{chatText.deleteChatAndDataHint}</span>
      </li>
    </ul>
    <p className={styles.deleteNote}><Info size={15} aria-hidden="true" /><span>{chatText.keepMemory}</span></p>
    {error && <p className={styles.deleteError} role="alert">{error}</p>}
    <div className={styles.deleteActions}>
      <Button size="sm" variant="ghost" className={styles.deleteCancel} disabled={busy} onClick={onClose}>{chatText.cancelDelete}</Button>
      <Button size="sm" disabled={disabled} onClick={onKeep}>{busy && mode === "keep" ? chatText.deletingChat : chatText.deleteChatOnly}</Button>
      <Button size="sm" variant="danger" className={styles.deletePurge} disabled={disabled} onClick={onPurge}>{busy && mode === "purge" ? chatText.deletingChat : chatText.deleteChatAndData}</Button>
    </div>
  </Dialog>;
}
