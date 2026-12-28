import { useState } from "react";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import styles from "./project-pane.module.css";

/** A file name is asked only when a file is written. */
export function SaveNameButton({ label, initial, save, disabled, small }: {
  label: string; initial: string; save: (name: string) => void; disabled?: boolean; small?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  return <>
    <Button size={small ? "sm" : undefined} disabled={disabled} onClick={() => { setError(""); setOpen(true); }}>{label}</Button>
    {open && <Dialog title={label} close={() => setOpen(false)} iconClose>
      <form className={styles.saveName} onSubmit={event => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get("name")).trim();
        if (!name || /[<>:"/\\|?*\p{Cc}]|\.$/u.test(name)) return setError("Hãy nhập tên file hợp lệ.");
        setOpen(false);
        save(name);
      }}>
        <label>Tên file<input name="name" required maxLength={80} defaultValue={initial} /></label>
        {error && <p role="alert">{error}</p>}
        <Button type="submit">Lưu</Button>
      </form>
    </Dialog>}
  </>;
}
