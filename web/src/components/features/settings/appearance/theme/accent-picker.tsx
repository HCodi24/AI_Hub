import { Button } from "@/components/button/button";
import { Input } from "@/components/input/input";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { settingsText as t } from "@/text/settings";
import { ACCENT_OPTIONS, normalizeHex } from "./default-theme";
import styles from "./accent-picker.module.css";

type PopoverPos = { right: number; top?: number; bottom?: number; maxHeight: number };

export function AccentPicker({
  id,
  value,
  defaultColor,
  onChange,
}: {
  id: string;
  value: string;
  defaultColor: string;
  onChange: (next: string) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPos | null>(null);

  const normalizedValue = value === "default" ? "default" : (normalizeHex(value) ?? "default");
  const matchedOption = ACCENT_OPTIONS.find(item => item.id === normalizedValue);
  const isCustom = normalizedValue !== "default" && !matchedOption;
  const [customExpanded, setCustomExpanded] = useState(isCustom);
  const activeColor = matchedOption?.color ?? (isCustom ? normalizedValue : defaultColor);
  const [customDraft, setCustomDraft] = useState(activeColor.toUpperCase());

  useEffect(() => {
    setCustomDraft(activeColor.toUpperCase());
  }, [activeColor]);

  useEffect(() => {
    if (isCustom) setCustomExpanded(true);
  }, [isCustom]);

  const computePos = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const margin = 12;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const right = Math.max(margin, window.innerWidth - rect.right);
    if (spaceBelow >= 280 || spaceBelow >= spaceAbove) {
      setPos({ right, top: rect.bottom + gap, maxHeight: Math.max(180, spaceBelow - gap) });
    } else {
      setPos({ right, bottom: window.innerHeight - rect.top + gap, maxHeight: Math.max(180, spaceAbove - gap) });
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    computePos();
  }, [open, computePos]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onReposition = () => computePos();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onReposition);
    window.addEventListener("scroll", onReposition, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition, true);
    };
  }, [open, computePos]);

  const commitCustom = (raw: string) => {
    const normalized = normalizeHex(raw);
    if (normalized) {
      onChange(normalized);
      setCustomDraft(normalized.toUpperCase());
    } else {
      setCustomDraft(activeColor.toUpperCase());
    }
  };

  const triggerLabel = matchedOption
    ? matchedOption.label
    : t.appearance.accentCustom;

  return <div className={styles.wrap}>
    <Button variant="plain"
      ref={triggerRef}
      id={id}
      type="button"
      className={styles.trigger}
      aria-haspopup="listbox"
      aria-expanded={open}
      onClick={() => setOpen(current => !current)}
    >
      <span className={styles.dot} style={{ background: activeColor }} aria-hidden="true" />
      <span className={styles.triggerLabel}>{triggerLabel}</span>
      <ChevronDown size={14} className={styles.chevron} data-open={open || undefined} aria-hidden="true" />
    </Button>
    {open && pos && <div
      ref={menuRef}
      className={styles.menu}
      role="listbox"
      aria-label={t.appearance.accent}
      style={{ right: pos.right, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}
    >
      {ACCENT_OPTIONS.map(option => {
        const selected = normalizedValue === option.id;
        const dotColor = option.color ?? defaultColor;
        return <Button variant="plain"
          key={option.id}
          type="button"
          role="option"
          aria-selected={selected}
          className={styles.option}
          data-selected={selected || undefined}
          onClick={() => {
            onChange(option.id);
            setCustomExpanded(false);
            setOpen(false);
          }}
        >
          <span className={styles.optionDot} style={{ background: dotColor }} aria-hidden="true" />
          <span className={styles.optionLabel}>{option.label}</span>
          {selected && <Check size={16} className={styles.check} aria-hidden="true" />}
        </Button>;
      })}
      <Button variant="plain"
        type="button"
        role="option"
        aria-selected={isCustom}
        className={`${styles.option} ${styles.customOption}`}
        data-selected={isCustom || undefined}
        onClick={() => setCustomExpanded(current => !current)}
      >
        <span className={styles.optionLabel}>{t.appearance.accentCustom}</span>
        {isCustom && <Check size={16} className={styles.check} aria-hidden="true" />}
      </Button>
      {customExpanded && <div className={styles.customRow}>
        <label className={styles.swatchWrap} title={t.appearance.accentCustom}>
          <span className={styles.optionDot} style={{ background: activeColor }} aria-hidden="true" />
          <Input
            type="color"
            className={styles.nativeColor}
            aria-label={t.appearance.accentCustom}
            value={activeColor}
            onChange={event => {
              const normalized = normalizeHex(event.target.value);
              if (normalized) onChange(normalized);
            }}
          />
        </label>
        <Input
          type="text"
          className={styles.hexInput}
          value={customDraft}
          spellCheck={false}
          maxLength={7}
          aria-label={`${t.appearance.accentCustom} (Hex)`}
          onChange={event => {
            const next = event.target.value.toUpperCase();
            setCustomDraft(next);
            const normalized = normalizeHex(next);
            if (normalized && next.replace(/^#/, "").length === 6) {
              onChange(normalized);
            }
          }}
          onBlur={() => commitCustom(customDraft)}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitCustom(customDraft);
              setOpen(false);
            }
          }}
        />
      </div>}
    </div>}
  </div>;
}
