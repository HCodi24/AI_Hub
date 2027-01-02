"use client";

import { useEffect, useId, useState } from "react";
import { Switch } from "@/components/button/switch";
import { Dropdown } from "@/components/select/select";
import { onSpaceModeChange, saveSpaceMode, spaceMode, type SpaceMode } from "@/lib/cad/spacesift";
import { useLiveBuild } from "./live-build";
import styles from "../preview/cad/model-pane.module.css";

const liveBuildKey = "mscad-live-build";

export function MscadSettings() {
  const spaceId = useId();
  const liveId = useId();
  const [mode, setMode] = useState<SpaceMode>(spaceMode);
  const [error, setError] = useState(false);
  const live = useLiveBuild();

  useEffect(() => onSpaceModeChange(() => setMode(spaceMode())), []);

  return <>
    <div className={styles.settingRow} title="Chế độ dùng SpaceSift khi AI vẽ từ ảnh tham chiếu">
      <label htmlFor={spaceId}>SpaceSift</label>
      <Dropdown
        id={spaceId}
        className={styles.displaySelect}
        aria-label="SpaceSift"
        value={mode}
        onChange={event => {
          const next = event.target.value as SpaceMode;
          try {
            saveSpaceMode(next);
            setMode(next);
            setError(false);
          } catch {
            setMode(spaceMode());
            setError(true);
          }
        }}
      >
        <option value="auto">Tự động</option>
        <option value="manual">Thủ công</option>
        <option value="off">Tắt</option>
      </Dropdown>
    </div>
    {error && <p role="alert" className={styles.menuError}>Không lưu được chế độ SpaceSift.</p>}
    <div className={styles.settingRow} title="Hiện từng chi tiết ngay khi AI dựng xong">
      <label htmlFor={liveId}>Xem từng chi tiết</label>
      <Switch
        id={liveId}
        className={styles.menuSwitch}
        checked={live}
        onChange={event => {
          const next = event.target.checked;
          useLiveBuild.setState(next);
          try { localStorage.setItem(liveBuildKey, next ? "1" : "0"); } catch { /* Session only. */ }
        }}
      />
    </div>
  </>;
}
