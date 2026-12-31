import { Input } from "@/components/input/input";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { PenSquare, Home, History, Search, X, PanelLeftClose, PanelLeftOpen, Settings, SunMoon, Hammer, ChevronDown, ChevronRight, Folder, Trash2, Download, Loader2, MoreVertical, ListChecks, Info } from "lucide-react";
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
function DeleteConfirmDialog({ title, lead, error, busy, mode, disabled, onClose, onKeep, onPurge }: {
  title: string; lead: string; error?: string | null; busy: boolean; mode: "keep" | "purge" | null;
  disabled: boolean; onClose: () => void; onKeep: () => void; onPurge: () => void;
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
export function Sidebar({ chats, loading, load, remove, openSettings, openDevChat }: { chats: ChatSummary[]; loading: boolean; load: (id: string) => Promise<void>; remove: (id: string, keepData?: boolean) => Promise<boolean>; openSettings: () => void; openDevChat?: () => void }) {
  const { id, devChat, drawer, streaming, reset, configure, setDrawer } = useChatStore(useShallow(s => ({ id: s.id, devChat: s.settings.dev_chat, drawer: s.drawer, streaming: s.streaming, reset: s.reset, configure: s.configure, setDrawer: s.setDrawer })));
  const [collapsed, setCollapsed] = useState(false);
  // Persistence stays off until the mount effect has restored the saved preferences,
  // so the initial defaults can never overwrite them (also under StrictMode double effects).
  const [restored, setRestored] = useState(false);
  const running = useCardStore(s => s.running);
  const runningChats = useChatStore(s => s.runningChats);
  const unseenChatOutcomes = useChatStore(s => s.unseenChatOutcomes);
  const update = useUpdateStore(s => s.update);
  const installing = useUpdateStore(s => s.installing);
  const updateBusy = streaming || Boolean(running) || runningChats.length > 0;
  const updateLabel = update && canUpdate()
    ? installing ? chatText.updatingApp : updateBusy ? settingsText.update.busy : chatText.updateApp(update.version)
    : null;
  const runningChatIds = new Set(runningChats.map(chat => chat.id));
  const chatOutcomes = new Map(unseenChatOutcomes.map(chat => [chat.id, chat.outcome]));
  const settingsFolder = useChatStore(s => s.settings.folder);
  const [treeOpen, setTreeOpen] = useState(false);
  const [chatMenu, setChatMenu] = useState<{ chatId: string; x: number; y: number } | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ folder: string; x: number; y: number } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [bulkTotal, setBulkTotal] = useState(0);
  const [bulkStatus, setBulkStatus] = useState<string | null>(null);
  const [confirmFolder, setConfirmFolder] = useState<string | null>(null);
  const [folderTotal, setFolderTotal] = useState(0);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteMode, setDeleteMode] = useState<"keep" | "purge" | null>(null);
  const deletePending = useRef(false);
  const hasConfirmDialog = confirmDelete !== null || confirmBulk || confirmFolder !== null;
  const confirmRef = useRef<string | null>(null);
  confirmRef.current = confirmDelete ?? (confirmBulk ? "bulk" : confirmFolder ? `folder:${confirmFolder}` : null);
  async function deleteChat(chatId: string, keepData = false) {
    if (deletePending.current) return;
    deletePending.current = true; setDeleting(true); setDeleteMode(keepData ? "keep" : "purge");
    try { if (await remove(chatId, keepData)) setConfirmDelete(null); }
    finally { deletePending.current = false; setDeleting(false); setDeleteMode(null); }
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
  const folderChats = (folder: string) => chats.filter(chat => chat.folder === folder);
  const folderDeleteDisabled = (folder: string) => {
    const items = folderChats(folder);
    return !items.length || streaming || Boolean(running) || deleting ||
      items.some(chat => runningChatIds.has(chat.id)) ||
      runningChats.some(chat => chat.folder === folder);
  };
  // Only chats actually rendered (open group or active search) can be selected.
  const visibleChats = groupByFolder(filteredChats).flatMap(([folder, items]) => (query.trim() || !closed.has(folder)) ? items : []);
  const selectableChats = visibleChats.filter(chat => !runningChatIds.has(chat.id));
  const selectedCount = visibleChats.filter(chat => selected.has(chat.id) && !runningChatIds.has(chat.id)).length;
  const allSelected = selectableChats.length > 0 && selectableChats.every(chat => selected.has(chat.id));
  function toggleSelected(chatId: string) {
    setSelected(prev => { const next = new Set(prev); if (!next.delete(chatId)) next.add(chatId); return next; });
  }
  function toggleSelectAll() {
    setSelected(allSelected ? new Set() : new Set(selectableChats.map(chat => chat.id)));
  }
  function exitSelecting() { setSelecting(false); setSelected(new Set()); setBulkStatus(null); }
  async function deleteSelectedChats(keepData = false) {
    if (deletePending.current) return;
    // Snapshot the ids at confirm time: visible, selectable chats that are still selected.
    const ids = selectableChats.filter(chat => selected.has(chat.id)).map(chat => chat.id);
    if (!ids.length) { setConfirmBulk(false); return; }
    deletePending.current = true; setDeleting(true); setBulkStatus(null); setDeleteMode(keepData ? "keep" : "purge");
    let done = 0;
    try {
      for (const chatId of ids) {
        if (!await remove(chatId, keepData)) {
          setConfirmBulk(false);
          setBulkStatus(chatText.bulkDeletePartial(done, ids.length));
          return;
        }
        done += 1;
        setSelected(prev => { const next = new Set(prev); next.delete(chatId); return next; });
      }
      setConfirmBulk(false);
      setSelected(new Set());
      setSelecting(false);
    } finally {
      deletePending.current = false; setDeleting(false); setDeleteMode(null);
    }
  }
  async function deleteFolderChats(folder: string, keepData = false) {
    if (deletePending.current) return;
    if (runningChats.some(chat => chat.folder === folder)) return;
    const ids = folderChats(folder).filter(chat => !runningChatIds.has(chat.id)).map(chat => chat.id);
    if (!ids.length) { setConfirmFolder(null); return; }
    deletePending.current = true; setDeleting(true); setFolderError(null); setDeleteMode(keepData ? "keep" : "purge");
    let done = 0;
    try {
      for (const chatId of ids) {
        if (!await remove(chatId, keepData)) {
          setFolderTotal(ids.length - done);
          setFolderError(done > 0 ? chatText.deleteProjectPartial(done, ids.length) : chatText.deleteFailed);
          return;
        }
        done += 1;
        setSelected(prev => { if (!prev.has(chatId)) return prev; const next = new Set(prev); next.delete(chatId); return next; });
      }
      setClosed(prev => { if (!prev.has(folder)) return prev; const next = new Set(prev); next.delete(folder); return next; });
      setConfirmFolder(null);
    } finally {
      deletePending.current = false; setDeleting(false); setDeleteMode(null);
    }
  }

  const syncStuckGroups = useCallback(() => {
    const nav = history.current;
    if (!nav) return;
    const navTop = nav.getBoundingClientRect().top;
    const scrolling = nav.scrollTop > 0;
    for (const section of nav.querySelectorAll<HTMLElement>("section[data-group]")) {
      const row = section.firstElementChild as HTMLElement | null;
      if (!row) continue;
      const rect = section.getBoundingClientRect();
      row.toggleAttribute("data-stuck", scrolling && rect.top < navTop - 1 && rect.bottom > navTop + 1);
    }
  }, []);
  useEffect(() => { syncStuckGroups(); }, [syncStuckGroups, closed, query, filteredChats.length, selecting, treeOpen]);

  useEffect(() => { setChatMenu(null); setFolderMenu(null); }, [id, collapsed, drawer, treeOpen, confirmDelete, confirmBulk, confirmFolder]);
  useEffect(() => { if (treeOpen) { setSelecting(false); setSelected(new Set()); setBulkStatus(null); } }, [treeOpen]);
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
    {/* Outside the sidebar: a narrow window hides it, and the window buttons must stay. */}
    <WindowControls />
    {drawer && <Button variant="plain" className={styles.backdrop} aria-label={chatText.close} onClick={() => setDrawer(false)} />}
    <aside ref={panel} data-glass="sidebar" className={cn(styles.sidebar, drawer && styles.open, collapsed && styles.collapsed)}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties} data-resizing={resizing || undefined}
      role={drawer ? "dialog" : undefined} aria-modal={drawer || undefined} aria-label={treeOpen ? chatText.projectTree : chatText.history}>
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
                <Button variant="plain" className={styles.settings} onClick={() => { if (preferences.current) preferences.current.open = false; setDrawer(false); openSettings(); }}><Settings size={18} aria-hidden="true" /><span>{settingsText.open}</span></Button>
                <div className={styles.appearance}><span className={styles.appearanceLabel}><SunMoon size={18} aria-hidden="true" /><span>{chatText.appearance}</span></span><ThemeControl compact /></div>
              </div>
            </div>
          </details>
        </div>
      </div>
      <div id="sidebar-content" data-glass="sidebar-content" className={styles.content}>
        <div className={styles.brand}><img className={styles.logo} src={LOGO} alt="" aria-hidden="true" /><strong>{chatText.brand}</strong>
          {!treeOpen && <IconButton className={styles.brandAction} aria-label={chatText.searchChats} aria-expanded={searching} aria-controls="sidebar-search" onClick={() => { setSearching(!searching); setQuery(""); }}><Search size={17} /></IconButton>}
          <div className={styles.close}><IconButton className={styles.brandAction} aria-label={chatText.close} onClick={() => setDrawer(false)}><X size={18} /></IconButton></div>
        </div>
        <Button variant="plain" className={styles.newChat} onClick={() => { reset(); companionReact("newChat"); }}><PenSquare size={16} aria-hidden="true" /><span>{chatText.newChat}</span></Button>
        {treeOpen ? <section id="sidebar-files" tabIndex={-1} className={styles.files} aria-label={chatText.projectTree}>
          {settingsFolder ? <FolderTree key={settingsFolder} folder={settingsFolder} />
            : <><h2>{chatText.projectTree}</h2><p>{chatText.treeNoFolder}</p></>}
        </section> : <>
        {searching && <Input ref={search} id="sidebar-search" className={styles.search} type="search" aria-label={chatText.searchChats} placeholder={chatText.searchChats} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setQuery(""); setSearching(false); panel.current?.querySelector<HTMLButtonElement>('[aria-controls="sidebar-search"]')?.focus(); } }} />}
        <h2>{chatText.recents}</h2>
        {selecting && <div className={styles.selectBar} role="group" aria-label={chatText.select}>
          <div className={styles.selectGrid}>
            <span className={styles.selectCount} data-selected={selectedCount > 0 || undefined}>{chatText.selectedCount(selectedCount)}</span>
            <Button size="sm" className={styles.selectToggle} disabled={!selectableChats.length || deleting} onClick={toggleSelectAll}><span>{allSelected ? chatText.clearSelection : chatText.selectAll}</span></Button>
            <Button size="sm" variant="danger" className={styles.selectDelete} disabled={!selectedCount || streaming || Boolean(running) || deleting}
              onClick={() => { setBulkStatus(null); setBulkTotal(selectedCount); setConfirmBulk(true); }}>
              <Trash2 size={14} aria-hidden="true" /><span>{chatText.deleteSelected(selectedCount)}</span>
            </Button>
            <Button size="sm" variant="ghost" className={styles.selectDone} disabled={deleting} onClick={exitSelecting}>{chatText.doneSelecting}</Button>
            {bulkStatus && <span className={styles.selectStatus} role="status">{bulkStatus}</span>}
          </div>
        </div>}
        <ScrollArea as="nav" ref={history} id="sidebar-history" tabIndex={-1} className={styles.history} aria-label={chatText.history} onScroll={syncStuckGroups}>
          {loading && <Skeleton />}{!loading && !filteredChats.length && <p>{query.trim() ? chatText.noChatsFound : chatText.empty}</p>}
          {groupByFolder(filteredChats).map(([folder, items]) => {
            const open = Boolean(query.trim()) || !closed.has(folder);
            return <section key={folder} data-group className={styles.group}>
              <div data-glass="sidebar-group-head" className={styles.groupRow}>
                <Button variant="plain" className={styles.groupHead} aria-expanded={open} title={folder || chatText.noFolder}
                  onClick={() => setClosed(prev => { const next = new Set(prev); if (!next.delete(folder)) next.add(folder); return next; })}>
                  <Folder size={16} aria-hidden="true" /><span>{folder ? folderName(folder) : chatText.noFolder}</span>
                  {open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                </Button>
                {folder && <>
                  <IconButton className={styles.groupNewChat} aria-label={chatText.newChatInFolder} title={chatText.newChatInFolder}
                    disabled={deleting || selecting} onClick={() => { reset(); configure({ folder }); companionReact("newChat"); setDrawer(false); }}>
                    <PenSquare size={16} aria-hidden="true" />
                  </IconButton>
                  <IconButton className={styles.groupMore} aria-label={chatText.folderOptions} title={chatText.folderOptions}
                    aria-haspopup="menu" aria-expanded={folderMenu?.folder === folder} disabled={selecting || deleting}
                    onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setFolderMenu({ folder, x: rect.left, y: rect.bottom }); }}>
                    <MoreVertical size={16} aria-hidden="true" />
                  </IconButton>
                </>}
              </div>
              {open && items.length > 0 && <div className={styles.groupItems}>
                {items.map((chat) => {
                  const isRunning = runningChatIds.has(chat.id);
                  const dotState = isRunning ? "running" : chatOutcomes.get(chat.id);
                  const chatStatus = dotState === "running" ? chatText.chatRunning
                    : dotState === "finished" ? chatText.chatFinishedUnread
                    : dotState === "failed" ? chatText.chatFailedUnread : "";
                  const title = chat.title || chatText.newChat;
                  return <div key={chat.id} className={styles.chatRow} data-active={chat.id === id || undefined} data-selected={selecting && selected.has(chat.id) || undefined} onContextMenu={event => {
                    event.preventDefault();
                    if (selecting) return;
                    const fromKeyboard = (event.detail === 0 && event.button !== 2) || (event.clientX === 0 && event.clientY === 0);
                    const row = event.currentTarget;
                    const anchor = fromKeyboard ? (row.querySelector(`.${styles.chatItem}`) ?? row).getBoundingClientRect() : null;
                    setChatMenu({ chatId: chat.id, x: anchor?.left ?? event.clientX, y: anchor?.bottom ?? event.clientY });
                  }}>
                    {selecting && <Input type="checkbox" className={styles.chatCheck} checked={selected.has(chat.id)} disabled={isRunning || deleting}
                      aria-label={title} onChange={() => toggleSelected(chat.id)} />}
                    <Button variant="plain" className={styles.chatItem} disabled={deleting} aria-busy={isRunning} aria-current={chat.id === id ? "page" : undefined}
                      aria-label={chatStatus ? `${title}, ${chatStatus}` : undefined}
                      title={chatStatus ? `${title}\n${chatStatus}` : title}
                      onClick={() => { if (selecting) { if (!isRunning) toggleSelected(chat.id); return; } void load(chat.id); }}><span>{title}</span></Button>
                    {chatStatus && <div className={styles.chatStatus} aria-hidden="true">
                      <span className={styles.chatStatusDot} data-state={dotState} />
                    </div>}
                  </div>;
                })}
              </div>}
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
    <div data-glass="menu-labels" className={styles.menuLabels}><RamMeter /></div>
    {chatMenu && menuChat && !treeOpen && !hasConfirmDialog && <ContextMenu key={menuChat.id}
      x={chatMenu.x} y={chatMenu.y} label={chatText.chatMenu} onClose={() => setChatMenu(null)}
      items={[{
        id: "delete",
        label: chatText.deleteChat,
        icon: <Trash2 size={16} />,
        danger: true,
        disabled: deleteDisabled(menuChat.id),
        onSelect: () => setConfirmDelete(menuChat.id),
      }]} />}
    {folderMenu && !treeOpen && !hasConfirmDialog && <ContextMenu key={folderMenu.folder}
      x={folderMenu.x} y={folderMenu.y} label={chatText.folderOptions} onClose={() => setFolderMenu(null)}
      items={[
        {
          id: "select",
          label: chatText.select,
          icon: <ListChecks size={16} />,
          onSelect: () => { setSelecting(true); setSelected(new Set()); setBulkStatus(null); },
        },
        {
          id: "delete-project",
          label: chatText.deleteProject,
          icon: <Trash2 size={16} />,
          danger: true,
          disabled: folderDeleteDisabled(folderMenu.folder),
          onSelect: () => {
            const count = folderChats(folderMenu.folder).length;
            if (!count) return;
            setFolderTotal(count);
            setFolderError(null);
            setConfirmFolder(folderMenu.folder);
          },
        },
      ]} />}
    {confirmDelete !== null && <DeleteConfirmDialog
      title={chatText.deleteChat}
      lead={chatText.deleteConfirm}
      busy={deleting}
      mode={deleteMode}
      disabled={deleteDisabled(confirmDelete)}
      onClose={() => { if (!deletePending.current) setConfirmDelete(null); }}
      onKeep={() => void deleteChat(confirmDelete, true)}
      onPurge={() => void deleteChat(confirmDelete, false)}
    />}
    {confirmBulk && <DeleteConfirmDialog
      title={chatText.deleteSelectedTitle}
      lead={chatText.deleteSelectedConfirm(bulkTotal)}
      busy={deleting}
      mode={deleteMode}
      disabled={streaming || Boolean(running) || deleting || !selectedCount}
      onClose={() => { if (!deletePending.current) setConfirmBulk(false); }}
      onKeep={() => void deleteSelectedChats(true)}
      onPurge={() => void deleteSelectedChats(false)}
    />}
    {confirmFolder !== null && <DeleteConfirmDialog
      title={chatText.deleteProject}
      lead={chatText.deleteProjectConfirm(folderName(confirmFolder), folderTotal)}
      error={folderError}
      busy={deleting}
      mode={deleteMode}
      disabled={folderDeleteDisabled(confirmFolder)}
      onClose={() => { if (!deletePending.current) { setConfirmFolder(null); setFolderError(null); } }}
      onKeep={() => void deleteFolderChats(confirmFolder, true)}
      onPurge={() => void deleteFolderChats(confirmFolder, false)}
    />}
  </>;
}
