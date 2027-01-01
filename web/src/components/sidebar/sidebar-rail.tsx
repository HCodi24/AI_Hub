import type { RefObject } from "react";
import { Download, Folder, Hammer, History, Home, PanelLeftClose, PanelLeftOpen, Settings, SunMoon } from "lucide-react";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { Spinner } from "@/components/spinner/spinner";
import { ThemeControl } from "@/components/features/settings/appearance/theme/theme-control";
import { useUpdateStore } from "@/lib/desktop-update";
import { cn } from "@/lib/utils";
import { chatText } from "@/text/chat";
import { settingsText } from "@/text/settings";
import { LOGO_DARK } from "./sidebar-storage";
import styles from "./sidebar.module.css";

type Props = {
  id: string | null;
  devChat: boolean;
  collapsed: boolean;
  treeOpen: boolean;
  streaming: boolean;
  updateLabel: string | null;
  installing: boolean;
  updateBusy: boolean;
  preferencesRef: RefObject<HTMLDetailsElement | null>;
  onToggleCollapse: () => void;
  onReset: () => void;
  onOpenHistory: () => void;
  onOpenTree: () => void;
  onOpenDevChat?: () => void;
  onOpenSettings: () => void;
};

export function SidebarRail({
  id,
  devChat,
  collapsed,
  treeOpen,
  streaming,
  updateLabel,
  installing,
  updateBusy,
  preferencesRef,
  onToggleCollapse,
  onReset,
  onOpenHistory,
  onOpenTree,
  onOpenDevChat,
  onOpenSettings,
}: Props) {
  return <div data-glass="rail" className={styles.rail}>
    <div className={styles.collapse}>
      <IconButton className={styles.collapseButton} aria-label={collapsed ? chatText.expandSidebar : chatText.collapseSidebar} aria-expanded={!collapsed} aria-controls="sidebar-content" onClick={onToggleCollapse}>
        {collapsed ? <PanelLeftOpen size={23} /> : <PanelLeftClose size={23} />}
      </IconButton>
    </div>
    <nav className={styles.railNav} aria-label={chatText.navigation}>
      <IconButton className={cn(styles.railButton, !id && !devChat && styles.active)} aria-label={chatText.home} onClick={onReset}><Home size={23} /></IconButton>
      <IconButton className={cn(styles.railButton, !treeOpen && styles.active)} aria-label={chatText.history} aria-pressed={!treeOpen} aria-controls="sidebar-history" onClick={onOpenHistory}><History size={23} /></IconButton>
      <IconButton className={cn(styles.railButton, treeOpen && styles.active)} aria-label={chatText.projectTree} aria-pressed={treeOpen} aria-controls="sidebar-files" onClick={onOpenTree}><Folder size={23} /></IconButton>
      {onOpenDevChat && <IconButton className={cn(styles.railButton, devChat && styles.active)} aria-label={settingsText.dev.devChat} aria-pressed={devChat} disabled={streaming} onClick={onOpenDevChat}><Hammer size={23} /></IconButton>}
    </nav>
    <div className={styles.railBottom}>
      {updateLabel && <IconButton className={cn(styles.railButton, styles.updateButton)} aria-label={updateLabel}
        disabled={installing || updateBusy} onClick={() => { void useUpdateStore.getState().install(); }}>
        {installing ? <Spinner inline /> : <Download size={23} />}
      </IconButton>}
      <details ref={preferencesRef} data-glass="preferences" className={styles.preferences}>
        <summary className={styles.profile} aria-label={chatText.workspaceMenu} title={chatText.workspaceMenu}>
          {/* eslint-disable-next-line @next/next/no-img-element -- small local brand SVG mark */}
          <img className={styles.avatar} src={LOGO_DARK} alt="" aria-hidden="true" />
        </summary>
        <div data-glass="preferences-panel" className={styles.preferencesPanel}>
          <div className={styles.identity}>
            {/* eslint-disable-next-line @next/next/no-img-element -- small local brand SVG mark */}
            <img className={styles.avatar} src={LOGO_DARK} alt="" aria-hidden="true" />
            <div><strong>{chatText.brand}</strong><span>{chatText.local}</span></div>
          </div>
          <div className={styles.preferencesMenu}>
            <Button variant="plain" className={styles.settings} onClick={onOpenSettings}><Settings size={18} aria-hidden="true" /><span>{settingsText.open}</span></Button>
            <div className={styles.appearance}><span className={styles.appearanceLabel}><SunMoon size={18} aria-hidden="true" /><span>{chatText.appearance}</span></span><ThemeControl compact /></div>
          </div>
        </div>
      </details>
    </div>
  </div>;
}
