'use client';

import { Button } from "@/components/button/button";
import { useEffect, useRef } from 'react';
import {
  companionMenuText,
  companionPersonalities,
  companionSettingsText,
} from '@/text/companion';
import { useCompanionSettings } from '../use-companion-settings';
import styles from './companion-menu.module.css';

export interface CompanionMenuProps {
  onClose: () => void;
}

/**
 * Floating quick-settings popover anchored above the companion pet.
 * Lets the user toggle speech bubbles and cursor gaze or switch personality
 * without triggering parent pet pointer/click/keyboard interactions.
 */
export function CompanionMenu({ onClose }: CompanionMenuProps) {
  const bubbles = useCompanionSettings((state) => state.bubbles);
  const gaze = useCompanionSettings((state) => state.gaze);
  const personality = useCompanionSettings((state) => state.personality);
  const setBubbles = useCompanionSettings((state) => state.setBubbles);
  const setGaze = useCompanionSettings((state) => state.setGaze);
  const setPersonality = useCompanionSettings((state) => state.setPersonality);

  const menuRef = useRef<HTMLDivElement>(null);
  const firstItemRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    firstItemRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onCloseRef.current();
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const menuEl = menuRef.current;
      if (menuEl && event.target instanceof Node && menuEl.contains(event.target)) {
        return;
      }
      onCloseRef.current();
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, []);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={companionMenuText.label}
      className={styles.menu}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          onCloseRef.current();
        }
      }}
    >
      <div className={styles.header}>
        <span className={styles.title}>{companionMenuText.title}</span>
        <Button variant="plain"
          type="button"
          className={styles.close}
          aria-label={companionMenuText.close}
          onClick={() => onCloseRef.current()}
        >
          <span aria-hidden="true">×</span>
        </Button>
      </div>

      <Button variant="plain"
        ref={firstItemRef}
        type="button"
        role="menuitemcheckbox"
        aria-checked={bubbles}
        className={styles.toggle}
        onClick={() => setBubbles(!bubbles)}
      >
        <span>{companionMenuText.bubbles}</span>
        <span className={styles.check} aria-hidden="true">
          ✓
        </span>
      </Button>

      <Button variant="plain"
        type="button"
        role="menuitemcheckbox"
        aria-checked={gaze}
        className={styles.toggle}
        onClick={() => setGaze(!gaze)}
      >
        <span>{companionMenuText.gaze}</span>
        <span className={styles.check} aria-hidden="true">
          ✓
        </span>
      </Button>

      <div className={styles.section} role="group" aria-label={companionMenuText.personality}>
        <span className={styles.sectionLabel}>{companionMenuText.personality}</span>
        <div className={styles.personalities}>
          {companionPersonalities.map((item) => (
            <Button variant="plain"
              key={item}
              type="button"
              role="menuitemradio"
              aria-checked={personality === item}
              className={styles.personality}
              onClick={() => setPersonality(item)}
            >
              {companionSettingsText.personalityLabels[item]}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
