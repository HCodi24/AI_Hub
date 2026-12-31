import { Input } from "@/components/input/input";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import styles from "./project-pane.module.css";

/** A file name is asked only when a file is written. */
export function SaveNameButton({ label, initial, save, disabled, small, icon }: {
  label: string; initial: string; save: (name: string) => void; disabled?: boolean; small?: boolean; icon?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  return <>
    <Button size={small ? "sm" : undefined} disabled={disabled} title={icon ? label : undefined} aria-label={label}
      onClick={() => { setError(""); setOpen(true); }}>{icon}<span>{label}</span></Button>
    {open && <Dialog title={label} close={() => setOpen(false)} iconClose>
      <form className={styles.saveName} onSubmit={event => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get("name")).trim();
        if (!name || /[<>:"/\\|?*\p{Cc}]|\.$/u.test(name)) return setError("Hãy nhập tên file hợp lệ.");
        setOpen(false);
        save(name);
      }}>
        <label>Tên file<Input name="name" required maxLength={80} defaultValue={initial} /></label>
        {error && <p role="alert">{error}</p>}
        <Button type="submit">Lưu</Button>
      </form>
    </Dialog>}
  </>;
}
