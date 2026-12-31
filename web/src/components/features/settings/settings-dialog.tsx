import { Button } from "@/components/button/button";
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Blocks, Boxes, Hammer, Keyboard, LayoutGrid, Palette, PawPrint, Puzzle, SlidersHorizontal, Users } from "lucide-react";
import { devApi } from "@/apis/dev.api";
import { PetsSection } from "@/components/features/settings/pet/sprite/pets-section";
import { Dialog } from "@/components/dialog/dialog";
import { ScrollArea } from "@/components/scroll-area";
import { useRamMeterPreference } from "@/components/sidebar/use-ram-meter-preference";
import { useLiquidIndicator } from "@/components/features/settings/appearance/theme/glass/use-liquid-indicator";
import { settingsText as t } from "@/text/settings";
import { AddonsTab } from "./addons";
import { AppearanceTab } from "./appearance";
import { AppsTab } from "./apps-tab";
import { DesktopBuild } from "./desktop-build";
import { ExtensionsTab } from "./extensions-tab";
import { GeneralTab } from "./general-tab";
import { MutisTab } from "./mutis";
import { ProvidersTab } from "./providers";
import { ShortcutsTab } from "./shortcuts-tab";
import styles from "./settings.module.css";

const TABS = [
  { id: "providers", icon: Boxes },
  { id: "general", icon: SlidersHorizontal },
  { id: "appearance", icon: Palette },
  { id: "shortcuts", icon: Keyboard },
  { id: "mutis", icon: Users },
  { id: "addons", icon: Puzzle },
  { id: "apps", icon: LayoutGrid },
  { id: "extensions", icon: Blocks },
  { id: "pets", icon: PawPrint },
  { id: "dev", icon: Hammer },
] as const;

export type TabId = typeof TABS[number]["id"];
export const isTabId = (value: string | null): value is TabId => TABS.some(tab => tab.id === value);
/** Maps legacy tab ids (`sound`, `dashboard`) onto `general` after those thin tabs were merged. */
export const resolveTabId = (value: string | null): TabId | undefined =>
  value === "sound" || value === "dashboard" ? "general" : isTabId(value) ? value : undefined;

type SettingsDialogProps = {
  /** Tab shown first; the preview page uses it to open the tab being edited. */
  initialTab?: TabId;
  folder: string;
  close: () => void;
  dashboardEnabled: boolean;
  onDashboardEnabledChange: (enabled: boolean) => void;
  taskBoardEnabled: boolean;
  onTaskBoardEnabledChange: (enabled: boolean) => void;
};

export function SettingsDialog({ initialTab = "providers", folder, close, dashboardEnabled, onDashboardEnabledChange, taskBoardEnabled, onTaskBoardEnabledChange }: SettingsDialogProps) {
  const [tab, setTab] = useState<TabId>(initialTab);
  const [ramMeterEnabled, setRamMeterEnabled] = useRamMeterPreference();
  const devStatus = useQuery({ queryKey: ["dev-status"], queryFn: ({ signal }) => devApi.status(signal) });
  const visibleTabs = TABS.filter(item => item.id !== "dev" || Boolean(devStatus.data?.dev) || tab === "dev");
  const tabsRef = useRef<HTMLElement>(null);
  const tabIndicatorRef = useRef<HTMLSpanElement>(null);
  useLiquidIndicator(tabsRef, tabIndicatorRef, {
    selected: 'button[aria-current="page"]',
    item: "button",
    draggable: false,
  });
  return <Dialog title={t.title} close={close} wide className={styles.settingsDialog} iconClose>
    <div className={styles.layout}>
      <ScrollArea ref={tabsRef} as="nav" data-glass="settings-tabs" className={styles.tabs} aria-label={t.title}>
        <span ref={tabIndicatorRef} data-glass="settings-tab-indicator" aria-hidden="true" />
        {visibleTabs.map(({ id, icon: Icon }) => <Button variant="plain" key={id} id={`settings-tab-${id}`} aria-current={tab === id ? "page" : undefined}
          aria-controls="settings-panel" onClick={() => setTab(id)}><Icon size={20} aria-hidden="true" />{t.tabs[id]}</Button>)}
      </ScrollArea>
      <ScrollArea as="section" id="settings-panel" aria-labelledby={`settings-tab-${tab}`} className={styles.panel} key={tab}>
        {tab !== "addons" && tab !== "providers" && tab !== "pets" && <h3 className={styles.panelTitle}>{t.tabs[tab]}</h3>}
        {tab === "appearance" && <AppearanceTab />}
        {tab === "shortcuts" && <ShortcutsTab />}
        {tab === "providers" && <ProvidersTab />}
        {tab === "general" && <GeneralTab
          dashboardEnabled={dashboardEnabled}
          onDashboardEnabledChange={onDashboardEnabledChange}
          ramMeterEnabled={ramMeterEnabled}
          onRamMeterEnabledChange={setRamMeterEnabled}
        />}
        {tab === "mutis" && <MutisTab taskBoardEnabled={taskBoardEnabled} onTaskBoardEnabledChange={onTaskBoardEnabledChange} />}
        {tab === "addons" && <AddonsTab />}
        {tab === "apps" && <AppsTab />}
        {tab === "extensions" && <ExtensionsTab folder={folder} />}
        {tab === "pets" && <PetsSection />}
        {tab === "dev" && <DesktopBuild />}
      </ScrollArea>
    </div>
  </Dialog>;
}
