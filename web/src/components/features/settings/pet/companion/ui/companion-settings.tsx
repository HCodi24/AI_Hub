'use client';

import { Switch } from '@/components/button/switch';
import { Dropdown } from '@/components/select/select';
import styles from '@/components/features/settings/settings.module.css';
import {
  companionPersonalities,
  companionSettingsText,
  type CompanionPersonality,
} from '@/text/companion';
import { useCompanionSettings } from '../use-companion-settings';

export function CompanionSettings() {
  const enabled = useCompanionSettings((state) => state.enabled);
  const gaze = useCompanionSettings((state) => state.gaze);
  const bubbles = useCompanionSettings((state) => state.bubbles);
  const personality = useCompanionSettings((state) => state.personality);
  const setEnabled = useCompanionSettings((state) => state.setEnabled);
  const setGaze = useCompanionSettings((state) => state.setGaze);
  const setBubbles = useCompanionSettings((state) => state.setBubbles);
  const setPersonality = useCompanionSettings((state) => state.setPersonality);

  return (
    <section className={styles.form} aria-label={companionSettingsText.title}>
      <ul className={styles.addonCard}>
        <li className={styles.addonRow}>
          <span className={styles.addonText}>
            <span className={styles.addonName}>
              <strong>{companionSettingsText.enable}</strong>
            </span>
            <small className={styles.note}>{companionSettingsText.enableHint}</small>
          </span>
          <span className={styles.addonControls}>
            <Switch
              checked={enabled}
              aria-label={companionSettingsText.enable}
              onChange={(event) => setEnabled(event.target.checked)}
            />
          </span>
        </li>
        <li className={styles.addonRow}>
          <span className={styles.addonText}>
            <span className={styles.addonName}>
              <strong>{companionSettingsText.gaze}</strong>
            </span>
            <small className={styles.note}>{companionSettingsText.gazeHint}</small>
          </span>
          <span className={styles.addonControls}>
            <Switch
              checked={gaze}
              disabled={!enabled}
              aria-label={companionSettingsText.gaze}
              onChange={(event) => setGaze(event.target.checked)}
            />
          </span>
        </li>
        <li className={styles.addonRow}>
          <span className={styles.addonText}>
            <span className={styles.addonName}>
              <strong>{companionSettingsText.bubbles}</strong>
            </span>
            <small className={styles.note}>{companionSettingsText.bubblesHint}</small>
          </span>
          <span className={styles.addonControls}>
            <Switch
              checked={bubbles}
              disabled={!enabled}
              aria-label={companionSettingsText.bubbles}
              onChange={(event) => setBubbles(event.target.checked)}
            />
          </span>
        </li>
        <li className={styles.addonRow}>
          <span className={styles.addonText}>
            <span className={styles.addonName}>
              <strong>{companionSettingsText.personality}</strong>
            </span>
            <small className={styles.note}>{companionSettingsText.personalityHint}</small>
          </span>
          <span className={styles.addonControls}>
            <Dropdown
              value={personality}
              disabled={!enabled}
              aria-label={companionSettingsText.personality}
              onChange={(event) => setPersonality(event.target.value as CompanionPersonality)}
            >
              {companionPersonalities.map((item) => (
                <option key={item} value={item}>
                  {companionSettingsText.personalityLabels[item]}
                </option>
              ))}
            </Dropdown>
          </span>
        </li>
      </ul>
    </section>
  );
}
