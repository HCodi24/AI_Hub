import { createElement, type ComponentPropsWithRef } from "react";

type CardProps =
  | ({ as?: "div" } & ComponentPropsWithRef<"div">)
  | ({ as: "section" } & ComponentPropsWithRef<"section">)
  | ({ as: "ul" } & ComponentPropsWithRef<"ul">)
  | ({ as: "form" } & ComponentPropsWithRef<"form">);

export function Card({ as: Tag = "div", ...props }: CardProps) {
  return createElement(Tag, { "data-ui": "card", ...props });
}

export function Toolbar(props: ComponentPropsWithRef<"div">) {
  return <div data-ui="toolbar" {...props} />;
}

export function DialogSurface(props: ComponentPropsWithRef<"dialog">) {
  return <dialog data-ui="dialog" {...props} />;
}
