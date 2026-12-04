import { useEffect, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/button/button";
import { http, parseResponse } from "@/lib/http";
import { useChatStore } from "../chat-store";
import styles from "./web-test-view.module.css";

const text = {
  title: "Xem test",
  show: "Xem trực tiếp",
  hide: "Ẩn",
  idle: "Trình duyệt test chưa chạy. Hình sẽ hiện khi AI bắt đầu thao tác.",
  alt: "Màn hình trình duyệt test đang chạy ẩn",
} as const;

const FrameSchema = z.object({ url: z.string().nullable(), image: z.string().nullable() });
export type WebTestFrame = z.infer<typeof FrameSchema>;
/** About 4 frames a second, fetched only while someone watches: an unwatched test costs nothing. */
const POLL_MS = 250;

/** Whether the current chat runs /web-test, i.e. has a hidden test browser to watch. */
export function useWebTestActive() {
  return useChatStore(state => state.messages.some(message => message.role === "user" && message.content.includes("/web-test")));
}

/** Frames of the current chat's hidden test browser while `enabled`; null until the first one arrives. */
export function useWebTestFrame(enabled: boolean): WebTestFrame | null {
  const chatId = useChatStore(state => state.id);
  const [frame, setFrame] = useState<WebTestFrame | null>(null);
  useEffect(() => {
    setFrame(null);
    if (!enabled || !chatId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const poll = async () => {
      try {
        setFrame(parseResponse(FrameSchema, await http.get(`/webtest/frame?chat=${encodeURIComponent(chatId)}`, controller.signal)));
      } catch {
        if (controller.signal.aborted) return;
      }
      timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [enabled, chatId]);
  return frame;
}

/** Live view of the hidden browser a /web-test chat drives: shows its pages, never controls them. */
export function WebTestView() {
  const active = useWebTestActive();
  const [open, setOpen] = useState(false);
  const frame = useWebTestFrame(active && open);
  if (!active) return null;
  return <section className={styles.panel} aria-label={text.title}>
    <div className={styles.head}>
      <strong>{text.title}</strong>
      <Button size="sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? text.hide : text.show}</Button>
    </div>
    {open && (frame?.image
      // eslint-disable-next-line @next/next/no-img-element -- a live base64 frame, nothing for next/image to optimise
      ? <img className={styles.screen} src={`data:image/jpeg;base64,${frame.image}`} alt={text.alt} />
      : <p className={styles.note}>{text.idle}</p>)}
  </section>;
}
