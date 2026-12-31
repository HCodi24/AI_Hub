import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/utils";
import styles from "./button.module.css";
export type ButtonProps = ComponentPropsWithRef<"button"> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "plain";
  size?: "sm" | "md";
};
export function Button({ className, variant = "secondary", size = "md", ...props }: ButtonProps) {
  // Compact controls keep their local layout and native form submission semantics.
  if (variant === "plain") return <button className={className} {...props} />;
  return <button type="button" className={cn(styles.button, styles[variant], styles[size], className)} {...props} />;
}
