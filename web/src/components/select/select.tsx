import type { ComponentPropsWithRef } from "react";
import styles from "./select.module.css";
type DropdownProps = ComponentPropsWithRef<"select">;
export function Select({ label, children, ...props }: DropdownProps & { label: string }) {
  return <label className={styles.control}><span>{label}</span><Dropdown {...props}>{children}</Dropdown></label>;
}
export function Dropdown({ className, ...props }: DropdownProps) {
  const list = props.multiple || (props.size ?? 1) > 1;
  return <select {...props} className={[!list && styles.dropdown, className].filter(Boolean).join(" ")} />;
}
