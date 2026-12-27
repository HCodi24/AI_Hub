import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2, Plus, Terminal as TerminalIcon, X } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { IconButton } from "@/components/icon-button/icon-button";
import { useChatStore } from "@/components/features/chat/chat-store";
import { terminalText as t } from "@/text/terminal";
import { readTerminalOpen, useTerminalStore } from "./terminal-store";
import titlebar from "../chat/titlebar-toggle.module.css";
import styles from "./terminal-panel.module.css";

// The web dev server (port 7880) cannot proxy a WebSocket, so it talks to the app's own port directly.
const socketUrl = (folder: string) => {
  const host = window.location.port === "7880" ? "127.0.0.1:7878" : window.location.host;
  return `ws://${host}/api/terminal?folder=${encodeURIComponent(folder)}`;
};

/** One shell: xterm in the page, a pseudo-terminal in the app, joined by a WebSocket that lives and dies with this component. */
function TerminalView({ folder, onEnded }: { folder: string; onEnded: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const readyRef = useRef(false);
  const encoderRef = useRef<TextEncoder | null>(null);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const pending = useTerminalStore(s => s.pending);
  const consumePending = useTerminalStore(s => s.consumePending);

  const flushPending = useCallback(() => {
    const item = useTerminalStore.getState().pending;
    const socket = socketRef.current;
    if (!item || !socket || socket.readyState !== WebSocket.OPEN || !readyRef.current) return;
    const encoder = encoderRef.current ?? (encoderRef.current = new TextEncoder());
    const payload = `${item.command.replace(/\r?\n/g, "\r")}\r`;
    socket.send(encoder.encode(payload));
    consumePending(item.id);
    termRef.current?.focus();
  }, [consumePending]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const css = getComputedStyle(document.documentElement);
    const rawBg = css.getPropertyValue("--bg").trim();
    const bg = !rawBg || rawBg === "transparent"
      ? (css.getPropertyValue("--glass-terminal-bg").trim() || "#141822")
      : rawBg;
    const term = new Terminal({
      cursorBlink: true, fontSize: 13, fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
      theme: { background: bg, foreground: css.getPropertyValue("--text").trim() || "#e5e5e5" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    const socket = new WebSocket(socketUrl(folder));
    socket.binaryType = "arraybuffer";
    const encoder = new TextEncoder();
    socketRef.current = socket;
    termRef.current = term;
    encoderRef.current = encoder;
    readyRef.current = false;

    let fallbackTimer = 0;
    let settleTimer = 0;
    const markReady = () => {
      if (readyRef.current) return;
      readyRef.current = true;
      window.clearTimeout(fallbackTimer);
      window.clearTimeout(settleTimer);
      flushPending();
    };
    const sendSize = () => { fit.fit(); if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ cols: term.cols, rows: term.rows })); };
    socket.onopen = () => {
      sendSize();
      fallbackTimer = window.setTimeout(markReady, 1200);
    };
    socket.onmessage = event => {
      term.write(new Uint8Array(event.data as ArrayBuffer));
      if (!readyRef.current && !settleTimer) {
        settleTimer = window.setTimeout(markReady, 80);
      }
    };
    socket.onclose = () => {
      readyRef.current = false;
      term.write(t.ended);
      onEndedRef.current();
    };
    const input = term.onData(data => { if (socket.readyState === WebSocket.OPEN) socket.send(encoder.encode(data)); });
    const observer = new ResizeObserver(sendSize);
    observer.observe(element);
    term.focus();
    return () => {
      window.clearTimeout(fallbackTimer);
      window.clearTimeout(settleTimer);
      readyRef.current = false;
      socketRef.current = null;
      termRef.current = null;
      observer.disconnect();
      input.dispose();
      socket.close();
      term.dispose();
    };
  }, [folder, flushPending]);

  useEffect(() => {
    if (pending) flushPending();
  }, [pending, flushPending]);

  return <div ref={host} className={styles.view} />;
}

/** A shell at the bottom of the chat, opened in the chat's folder. Ctrl+` toggles it. */
export function TerminalPanel() {
  const folder = useChatStore(s => s.settings.folder);
  const open = useTerminalStore(s => s.open);
  const setOpen = useTerminalStore(s => s.setOpen);
  const pending = useTerminalStore(s => s.pending);
  const [big, setBig] = useState(false);
  const [session, setSession] = useState(0);
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    if (readTerminalOpen()) setOpen(true);
  }, [setOpen]);

  useEffect(() => {
    setEnded(false);
  }, [folder]);

  useEffect(() => {
    if (pending && ended) {
      setEnded(false);
      setSession(s => s + 1);
    }
  }, [pending, ended]);

  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key === "`") { event.preventDefault(); setOpen(!open); }
    };
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, [open, setOpen]);

  if (!open) return null;
  return <section data-glass="terminal-panel" className={styles.panel} data-big={big || undefined} aria-label={t.title}>
      <header className={styles.bar}>
        <span className={styles.title}>{t.title}</span>
        <IconButton size="sm" aria-label={t.restart} onClick={() => { setEnded(false); setSession(s => s + 1); }}><Plus size={18} /></IconButton>
        <span className={styles.spacer} />
        <IconButton size="sm" aria-label={big ? t.restore : t.maximize} onClick={() => setBig(!big)}>{big ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</IconButton>
        <IconButton size="sm" aria-label={t.close} onClick={() => setOpen(false)}><X size={18} /></IconButton>
      </header>
      <TerminalView key={`${folder}|${session}`} folder={folder} onEnded={() => setEnded(true)} />
    </section>;
}

export function TerminalToggle() {
  const open = useTerminalStore(s => s.open);
  const setOpen = useTerminalStore(s => s.setOpen);
  return <IconButton data-glass="terminal-toggle" className={titlebar.toggle} aria-label={open ? t.close : t.toggle}
    aria-expanded={open} onClick={() => setOpen(!open)}><TerminalIcon size={18} /></IconButton>;
}
