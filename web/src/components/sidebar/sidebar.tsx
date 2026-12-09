import { useEffect, useRef, useState, type CSSProperties } from "react";
import { PenSquare, Home, History, Search, X, PanelLeftClose, PanelLeftOpen, Settings, SunMoon, Hammer, ChevronDown, ChevronRight, Folder, Trash2, Download, Loader2 } from "lucide-react";
import { chatApi } from "@/apis/chat.api";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import { useCardStore } from "@/components/features/chat/card-store";
import { IconButton } from "@/components/icon-button/icon-button";
import { useChatStore } from "@/components/features/chat/chat-store";
import { companionReact } from "@/components/features/settings/pet/companion/companion-store";
import { FolderTree } from "./folder-tree";
import { ScrollArea } from "@/components/scroll-area";
import { Skeleton } from "@/components/skeleton/skeleton";
import { WindowControls } from "@/components/window-controls/window-controls";
import { ThemeControl } from "@/components/features/settings/appearance/theme/theme-control";
import { useShallow } from "zustand/react/shallow";
import type { ChatSummary } from "@/schema/chat.schema";
import { chatText } from "@/text/chat";
import { settingsText } from "@/text/settings";
import { canUpdate, useUpdateStore } from "@/lib/desktop-update";
import { cn, folderName } from "@/lib/utils";
import { ContextMenu } from "./context-menu";
import { RamMeter } from "./ram-meter";
import styles from "./sidebar.module.css";
// Served from web/public/brand; the app lives under basePath "/app" (next.config.js).
// Chats arrive newest first, so groups keep first-seen order: the most recently used project is on top.
function groupByFolder(chats: ChatSummary[]) {
  const groups = new Map<string, ChatSummary[]>();
  for (const chat of chats) groups.set(chat.folder, [...(groups.get(chat.folder) || []), chat]);
  return [...groups];
}
const LOGO = "/app/brand/mutis-logo.svg";
const LOGO_DARK = "/app/brand/mutis-logo-dark.svg";
// Dedicated MutiS sidebar preference keys: one for the collapsed rail, one for the closed history groups.
const COLLAPSED_KEY = "mutis-sidebar-collapsed";
const CLOSED_GROUPS_KEY = "mutis-sidebar-closed-groups";
/** Reads a JSON preference; missing storage, blocked storage or malformed JSON all yield undefined. */
function readStored(key: string): unknown {
  try {
    if (typeof window === "undefined") return undefined;
    const raw = window.localStorage.getItem(key);
    if (raw === null) return undefined;
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}
/** Writes a JSON preference; unavailable or full storage keeps the in-memory value only. */
function writeStored(key: string, value: unknown) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Storage unavailable: keep the in-memory preference. */
  }
}
/** Only a real boolean counts as a saved collapse preference. */
function parseCollapsed(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}
/** Only an array of strings counts as saved closed groups; non-string entries are dropped. */
function parseClosedGroups(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}
export function Sidebar({ chats, loading, load, remove, openSettings, openDevChat }: { chats: ChatSummary[]; loading: boolean; load: (id: string) => Promise<void>; remove: (id: string) => Promise<boolean>; openSettings: () => void; openDevChat?: () => void }) {
  const { id, devChat, drawer, streaming, reset, configure, setDrawer } = useChatStore(useShallow(s => ({ id: s.id, devChat: s.settings.dev_chat, drawer: s.drawer, streaming: s.streaming, reset: s.reset, configure: s.configure, setDrawer: s.setDrawer })));
  const [collapsed, setCollapsed] = useState(false);
  // Persistence stays off until the mount effect has restored the saved preferences,
  // so the initial defaults can never overwrite them (also under StrictMode double effects).
  const [restored, setRestored] = useState(false);
  const running = useCardStore(s => s.running);
  const runningChats = useChatStore(s => s.runningChats);
  const update = useUpdateStore(s => s.update);
  const installing = useUpdateStore(s => s.installing);
  const updateBusy = streaming || Boolean(running) || runningChats.length > 0;
  const updateLabel = update && canUpdate()
    ? installing ? chatText.updatingApp : updateBusy ? settingsText.update.busy : chatText.updateApp(update.version)
    : null;
  const runningChatIds = new Set(runningChats.map(chat => chat.id));
  const settingsFolder = useChatStore(s => s.settings.folder);
  const [treeOpen, setTreeOpen] = useState(false);
  const [chatMenu, setChatMenu] = useState<{ chatId: string; x: number; y: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deletePending = useRef(false);
  const confirmRef = useRef<string | null>(null);
  confirmRef.current = confirmDelete;
  async function deleteChat(chatId: string) {
    if (deletePending.current) return;
    deletePending.current = true; setDeleting(true);
    try { if (await remove(chatId)) setConfirmDelete(null); }
    finally { deletePending.current = false; setDeleting(false); }
  }
  const [width, setWidth] = useState(320);
  const [containerWidth, setContainerWidth] = useState(960);
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const maxWidth = Math.floor(containerWidth / 3);
  const minWidth = Math.min(320, maxWidth);
  const sidebarWidth = Math.max(minWidth, Math.min(width, maxWidth));
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const panel = useRef<HTMLElement>(null);
  const preferences = useRef<HTMLDetailsElement>(null);
  const history = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // Titles filter at once; matches inside messages come from the server once typing pauses.
  const [contentHits, setContentHits] = useState<Set<string>>(new Set());
  useEffect(() => {
    setContentHits(new Set());
    const text = query.trim();
    if (text.length < 2) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      // A failed search keeps the title matches.
      chatApi.search(text, abort.signal).then(found => setContentHits(new Set(found.map(chat => chat.id)))).catch(() => {});
    }, 250);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [query]);
  const savedChatIds = new Set(chats.map(chat => chat.id));
  const filteredChats = [...runningChats.filter(chat => !savedChatIds.has(chat.id)), ...chats]
    .filter(chat => chat.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) || contentHits.has(chat.id));
  const menuChat = chatMenu && filteredChats.find(chat =>
    chat.id === chatMenu.chatId && (query.trim() || !closed.has(chat.folder)));
  const menuChatVisible = Boolean(menuChat);
  const deleteDisabled = (chatId: string) => streaming || runningChatIds.has(chatId) || Boolean(running) || deleting;

  useEffect(() => { setChatMenu(null); }, [id, collapsed, drawer, treeOpen, confirmDelete]);
  useEffect(() => { if (!menuChatVisible) setChatMenu(null); }, [menuChatVisible]);

  // Restore saved preferences after mount: the server and the first client render keep the defaults,
  // so hydration matches and no browser API runs during render.
  useEffect(() => {
    const savedCollapsed = parseCollapsed(readStored(COLLAPSED_KEY));
    if (savedCollapsed !== undefined) setCollapsed(savedCollapsed);
    const savedClosed = parseClosedGroups(readStored(CLOSED_GROUPS_KEY));
    if (savedClosed) setClosed(new Set(savedClosed));
    setRestored(true);
  }, []);
  useEffect(() => {
    if (!restored) return;
    writeStored(COLLAPSED_KEY, collapsed);
  }, [collapsed, restored]);
  useEffect(() => {
    if (!restored) return;
    writeStored(CLOSED_GROUPS_KEY, [...closed]);
  }, [closed, restored]);
  useEffect(() => {
    const container = panel.current?.parentElement;
    if (!container) return;
    const observer = new ResizeObserver(() => setContainerWidth(container.clientWidth));
    observer.observe(container);
    setContainerWidth(container.clientWidth);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    function closePreferences(event: PointerEvent | KeyboardEvent) {
      if (!preferences.current?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        preferences.current.querySelector("summary")?.focus();
      } else if (event.target instanceof Node && preferences.current.contains(event.target)) return;
      preferences.current.open = false;
    }
    document.addEventListener("pointerdown", closePreferences);
    document.addEventListener("keydown", closePreferences, true);
    return () => {
      document.removeEventListener("pointerdown", closePreferences);
      document.removeEventListener("keydown", closePreferences, true);
    };
  }, []);
  useEffect(() => { if (searching) search.current?.focus(); }, [searching]);
  useEffect(() => {
    const desktop = matchMedia("(min-width: 768px)");
    const close = () => { if (desktop.matches) setDrawer(false); };
    desktop.addEventListener("change", close);
    return () => desktop.removeEventListener("change", close);
  }, [setDrawer]);
  useEffect(() => {
    if (!drawer) return;
    const previous = document.activeElement;
    const controls = () => [...(panel.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], summary, input") || [])]
      .filter(element => element.getClientRects().length > 0);
    const main = document.querySelector("main");
    if (main) main.inert = true;
    controls()[0]?.focus();
    function key(event: KeyboardEvent) {
      // The delete confirmation is a native modal dialog: it owns Tab and Escape.
      if (confirmRef.current) return;
      if (event.key === "Escape") setDrawer(false);
      if (event.key !== "Tab") return;
      const items = controls(); const first = items[0]; const last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (main) main.inert = false;
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [drawer, setDrawer]);
  return <>
    {drawer && <button className={styles.backdrop} aria-label={chatText.close} onClick={() => setDrawer(false)} />}
    <aside ref={panel} data-glass="sidebar" className={cn(styles.sidebar, drawer && styles.open, collapsed && styles.collapsed)}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties} data-resizing={resizing || undefined}
      role={drawer ? "dialog" : undefined} aria-modal={drawer || undefined} aria-label={treeOpen ? chatText.projectTree : chatText.history}>
      <div data-glass="menu-labels" className={styles.menuLabels}><span>File</span><span>Edit</span><span>View</span><RamMeter /></div>
      <WindowControls />
      <div data-glass="rail" className={styles.rail}>
        <div className={styles.collapse}><IconButton className={styles.collapseButton} aria-label={collapsed ? chatText.expandSidebar : chatText.collapseSidebar} aria-expanded={!collapsed} aria-controls="sidebar-content" onClick={() => setCollapsed(!collapsed)}>{collapsed ? <PanelLeftOpen size={23} /> : <PanelLeftClose size={23} />}</IconButton></div>
        <nav className={styles.railNav} aria-label={chatText.navigation}>
          <IconButton className={cn(styles.railButton, !id && !devChat && styles.active)} aria-label={chatText.home} onClick={reset}><Home size={23} /></IconButton>
          <IconButton className={cn(styles.railButton, !treeOpen && styles.active)} aria-label={chatText.history} aria-pressed={!treeOpen} aria-controls="sidebar-history" onClick={() => { setTreeOpen(false); setCollapsed(false); requestAnimationFrame(() => history.current?.focus()); }}><History size={23} /></IconButton>
          <IconButton className={cn(styles.railButton, treeOpen && styles.active)} aria-label={chatText.projectTree} aria-pressed={treeOpen} aria-controls="sidebar-files" onClick={() => { setTreeOpen(true); setCollapsed(false); requestAnimationFrame(() => document.getElementById("sidebar-files")?.focus()); }}><Folder size={23} /></IconButton>
          {openDevChat && <IconButton className={cn(styles.railButton, devChat && styles.active)} aria-label={settingsText.dev.devChat} aria-pressed={devChat} disabled={streaming} onClick={() => { setDrawer(false); openDevChat(); }}><Hammer size={23} /></IconButton>}
        </nav>
        <div className={styles.railBottom}>
          {updateLabel && <IconButton className={cn(styles.railButton, styles.updateButton)} aria-label={updateLabel}
            disabled={installing || updateBusy} onClick={() => { void useUpdateStore.getState().install(); }}>
            {installing ? <Loader2 size={23} className={styles.updateSpinner} /> : <Download size={23} />}
          </IconButton>}
          <details ref={preferences} data-glass="preferences" className={styles.preferences}>
            <summary className={styles.profile} aria-label={chatText.workspaceMenu} title={chatText.workspaceMenu}><img className={styles.avatar} src={LOGO_DARK} alt="" aria-hidden="true" /></summary>
            <div data-glass="preferences-panel" className={styles.preferencesPanel}>
              <div className={styles.identity}><img className={styles.avatar} src={LOGO_DARK} alt="" aria-hidden="true" /><div><strong>{chatText.brand}</strong><span>{chatText.local}</span></div></div>
              <div className={styles.preferencesMenu}>
                <button className={styles.settings} onClick={() => { if (preferences.current) preferences.current.open = false; setDrawer(false); openSettings(); }}><Settings size={18} aria-hidden="true" /><span>{settingsText.open}</span></button>
                <div className={styles.appearance}><span className={styles.appearanceLabel}><SunMoon size={18} aria-hidden="true" /><span>{chatText.appearance}</span></span><ThemeControl compact /></div>
              </div>
            </div>
          </details>
        </div>
      </div>
      <div id="sidebar-content" data-glass="sidebar-content" className={styles.content}>
        <div className={styles.brand}><img className={styles.logo} src={LOGO} alt="" aria-hidden="true" /><strong>{chatText.brand}</strong>
          {!treeOpen && <IconButton aria-label={chatText.searchChats} aria-expanded={searching} aria-controls="sidebar-search" onClick={() => { setSearching(!searching); setQuery(""); }}><Search size={20} /></IconButton>}
          <div className={styles.close}><IconButton aria-label={chatText.close} onClick={() => setDrawer(false)}><X size={20} /></IconButton></div>
        </div>
        <button className={styles.newChat} onClick={() => { reset(); companionReact("newChat"); }}><PenSquare size={18} aria-hidden="true" />{chatText.newChat}</button>
        {treeOpen ? <section id="sidebar-files" tabIndex={-1} className={styles.files} aria-label={chatText.projectTree}>
          {settingsFolder ? <FolderTree key={settingsFolder} folder={settingsFolder} />
            : <><h2>{chatText.projectTree}</h2><p>{chatText.treeNoFolder}</p></>}
        </section> : <>
        {searching && <input ref={search} id="sidebar-search" className={styles.search} type="search" aria-label={chatText.searchChats} placeholder={chatText.searchChats} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setQuery(""); setSearching(false); panel.current?.querySelector<HTMLButtonElement>('[aria-controls="sidebar-search"]')?.focus(); } }} />}
        <h2>{chatText.recents}</h2>
        <ScrollArea as="nav" ref={history} id="sidebar-history" tabIndex={-1} className={styles.history} aria-label={chatText.history}>
          {loading && <Skeleton />}{!loading && !filteredChats.length && <p>{query.trim() ? chatText.noChatsFound : chatText.empty}</p>}
          {groupByFolder(filteredChats).map(([folder, items]) => {
            const open = Boolean(query.trim()) || !closed.has(folder);
            return <section key={folder} className={styles.group}>
              <div className={styles.groupRow}>
                <button className={styles.groupHead} aria-expanded={open} title={folder || chatText.noFolder}
                  onClick={() => setClosed(prev => { const next = new Set(prev); if (!next.delete(folder)) next.add(folder); return next; })}>
                  <Folder size={16} aria-hidden="true" /><span>{folder ? folderName(folder) : chatText.noFolder}</span>
                  {open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                </button>
                {folder && <IconButton className={styles.groupNewChat} aria-label={chatText.newChatInFolder} title={chatText.newChatInFolder}
                  disabled={deleting} onClick={() => { reset(); configure({ folder }); companionReact("newChat"); setDrawer(false); }}>
                  <PenSquare size={16} aria-hidden="true" />
                </IconButton>}
              </div>
              {open && items.map((chat) => <div key={chat.id}>
                <div className={styles.chatRow} data-active={chat.id === id || undefined} onContextMenu={event => {
                  event.preventDefault();
                  const fromKeyboard = (event.detail === 0 && event.button !== 2) || (event.clientX === 0 && event.clientY === 0);
                  const row = event.currentTarget;
                  const anchor = fromKeyboard ? (row.querySelector(`.${styles.chatItem}`) ?? row).getBoundingClientRect() : null;
                  setChatMenu({ chatId: chat.id, x: anchor?.left ?? event.clientX, y: anchor?.bottom ?? event.clientY });
                }}>
                  <button className={styles.chatItem} disabled={deleting} aria-busy={runningChatIds.has(chat.id)} aria-current={chat.id === id ? "page" : undefined} title={chat.title || chatText.newChat}
                    onClick={() => void load(chat.id)}><span>{chat.title || chatText.newChat}</span></button>
                  <div className={styles.chatStatus}>
                    {runningChatIds.has(chat.id) && <span className={styles.chatRunning} role="img" aria-label={chatText.chatRunning} />}
                  </div>
                </div>
              </div>)}
            </section>;
          })}
        </ScrollArea>
        </>}
      </div>
      <div data-glass="sidebar-resize" className={styles.resizeHandle} role="separator" aria-orientation="vertical" aria-label={chatText.resizeSidebar}
        aria-controls="sidebar-content" aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={sidebarWidth} tabIndex={0}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, width: sidebarWidth };
          setResizing(true);
        }}
        onPointerMove={event => {
          if (!drag.current) return;
          const nextWidth = drag.current.width + event.clientX - drag.current.x;
          if (nextWidth < minWidth - 32) {
            drag.current = null;
            setResizing(false);
            setWidth(minWidth);
            setCollapsed(true);
            event.currentTarget.releasePointerCapture(event.pointerId);
            return;
          }
          setWidth(Math.max(minWidth, Math.min(maxWidth, nextWidth)));
        }}
        onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onLostPointerCapture={() => { drag.current = null; setResizing(false); }}
        onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          setWidth(event.key === "Home" ? minWidth : event.key === "End" ? maxWidth : Math.max(minWidth, Math.min(maxWidth, sidebarWidth + (event.key === "ArrowRight" ? 16 : -16))));
        }} />
    </aside>
    {chatMenu && menuChat && !treeOpen && confirmDelete === null && <ContextMenu key={menuChat.id}
      x={chatMenu.x} y={chatMenu.y} label={chatText.chatMenu} onClose={() => setChatMenu(null)}
      items={[{
        id: "delete",
        label: chatText.deleteChat,
        icon: <Trash2 size={16} />,
        danger: true,
        disabled: deleteDisabled(menuChat.id),
        onSelect: () => setConfirmDelete(menuChat.id),
      }]} />}
    {confirmDelete !== null && <Dialog title={chatText.deleteChat} iconClose className={styles.deleteDialog}
      close={() => { if (!deletePending.current) setConfirmDelete(null); }}>
      <p>{chatText.deleteConfirm}</p>
      <p>{chatText.keepMemory}</p>
      <div className={styles.deleteActions}>
        <Button size="sm" disabled={deleting} onClick={() => { if (!deletePending.current) setConfirmDelete(null); }}>{chatText.cancelDelete}</Button>
        <Button size="sm" variant="danger" disabled={streaming || (confirmDelete !== null && runningChatIds.has(confirmDelete)) || Boolean(running) || deleting}
          onClick={() => void deleteChat(confirmDelete)}>{deleting ? chatText.deletingChat : chatText.deleteChat}</Button>
      </div>
    </Dialog>}
  </>;
}
