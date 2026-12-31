import { Card } from "@/components/surface/surface";
import { useEffect, useId, useState } from "react";
import { BackgroundControl } from "@/components/features/settings/appearance/theme/background-control";
import { ColorModeCards } from "@/components/features/settings/appearance/theme/color-mode-cards";
import { DefaultThemeControls } from "@/components/features/settings/appearance/theme/default-theme-controls";
import { StyleControl } from "@/components/features/settings/appearance/theme/style-control";
import { ThicknessControl } from "@/components/features/settings/appearance/theme/thickness-control";
import { TransparencyControl } from "@/components/features/settings/appearance/theme/transparency-control";
import { settingsText as t } from "@/text/settings";
import styles from "./appearance.module.css";

export function AppearanceTab() {
  const [isGlass, setIsGlass] = useState(false);
  const transparencyId = useId();
  const thicknessId = useId();

  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setIsGlass(root.dataset.style === "glass");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-style"] });
    return () => observer.disconnect();
  }, []);

  return <div className={styles.wrap}>
    <p className={styles.lead}>{t.appearance.lead}</p>
    <Card as="ul" className={styles.card} aria-label={t.tabs.appearance}>
      <li className={styles.row}>
        <div className={styles.meta}>
          <span className={styles.rowTitle}>{t.appearance.style}</span>
          <p className={styles.rowDesc}>{t.appearance.styleDesc}</p>
        </div>
        <StyleControl />
      </li>
      <li className={styles.modeRow}>
        <div className={styles.meta}>
          <span className={styles.rowTitle}>{t.appearance.colorMode}</span>
          <p className={styles.rowDesc}>{t.appearance.colorModeDesc}</p>
        </div>
        <ColorModeCards />
      </li>
      {!isGlass && <DefaultThemeControls />}
      {isGlass && <li className={styles.transparencyRow}>
        <label htmlFor={transparencyId}>{t.appearance.transparency}</label>
        <TransparencyControl id={transparencyId} />
      </li>}
      {isGlass && <li className={styles.transparencyRow}>
        <label htmlFor={thicknessId}>{t.appearance.thickness}</label>
        <ThicknessControl id={thicknessId} />
      </li>}
      {isGlass && <li className={styles.backgroundRow}><span>{t.appearance.background}</span><BackgroundControl /></li>}
    </Card>
  </div>;
}
