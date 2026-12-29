import { useEffect } from "react";
import Link from "next/link";
import { routes } from "@/routes/routes";

export default function LegacyChat() {
  useEffect(() => {
    const url = new URL(window.location.href);
    url.pathname = url.pathname.replace(/\/chat(?:\/index\.html|\/)?$/, "/");
    window.location.replace(url.href);
  }, []);
  return <Link href={routes.home}>Về trang chính</Link>;
}
