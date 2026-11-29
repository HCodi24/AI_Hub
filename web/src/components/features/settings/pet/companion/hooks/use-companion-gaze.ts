'use client';

import { useEffect } from 'react';

const CHAT_INPUT_SELECTOR = '#chat-input';
const VIEWBOX_SIZE = 64;
const VISOR_CENTER_X = 34;
const VISOR_CENTER_Y = 29;
const MAX_LOOK_DISTANCE_PX = 160;
const FALLBACK_FONT_SIZE_PX = 14;
const FALLBACK_LINE_HEIGHT_RATIO = 1.2;

const DOCUMENT_CAPTURE_EVENTS = [
  'input',
  'keyup',
  'click',
  'selectionchange',
  'focusin',
  'focusout',
] as const;

const MIRROR_STYLE_PROPS = [
  'boxSizing',
  'width',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'fontVariant',
  'letterSpacing',
  'wordSpacing',
  'lineHeight',
  'textIndent',
  'textTransform',
  'tabSize',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'borderTopStyle',
  'borderRightStyle',
  'borderBottomStyle',
  'borderLeftStyle',
  'direction',
] as const;

export interface UseCompanionGazeOptions {
  petRef: { current: HTMLElement | null };
  disabled: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function getLineHeightPx(computed: CSSStyleDeclaration): number {
  const parsed = Number.parseFloat(computed.lineHeight);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  const fontSize = Number.parseFloat(computed.fontSize);
  return (Number.isFinite(fontSize) && fontSize > 0 ? fontSize : FALLBACK_FONT_SIZE_PX) * FALLBACK_LINE_HEIGHT_RATIO;
}

/**
 * Tracks the text caret inside `#chat-input` and writes normalized `--look-x` and
 * `--look-y` CSS custom properties onto the pet element so its visor eyes follow
 * the user's typing position without triggering React re-renders.
 */
export function useCompanionGaze({ petRef, disabled }: UseCompanionGazeOptions): void {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
      return;
    }

    const petEl = petRef.current;
    if (!petEl) return;

    if (disabled) {
      petEl.style.removeProperty('--look-x');
      petEl.style.removeProperty('--look-y');
      return;
    }

    let rafId: number | null = null;
    let mirrorDiv: HTMLDivElement | null = null;
    let mirrorText: Text | null = null;
    let mirrorMarker: HTMLSpanElement | null = null;
    let lastLookX = '0';
    let lastLookY = '0';

    const ensureMirror = (): { div: HTMLDivElement; text: Text; marker: HTMLSpanElement } => {
      if (mirrorDiv && mirrorText && mirrorMarker) {
        return { div: mirrorDiv, text: mirrorText, marker: mirrorMarker };
      }
      const div = document.createElement('div');
      div.setAttribute('aria-hidden', 'true');
      div.style.position = 'fixed';
      div.style.top = '-9999px';
      div.style.left = '-9999px';
      div.style.visibility = 'hidden';
      div.style.pointerEvents = 'none';
      div.style.overflow = 'hidden';
      div.style.whiteSpace = 'pre-wrap';
      div.style.wordWrap = 'break-word';
      div.style.overflowWrap = 'break-word';

      const text = document.createTextNode('');
      const marker = document.createElement('span');
      marker.textContent = '\u200b';

      div.appendChild(text);
      div.appendChild(marker);
      document.body.appendChild(div);

      mirrorDiv = div;
      mirrorText = text;
      mirrorMarker = marker;
      return { div, text, marker };
    };

    const applyLook = (x: number, y: number) => {
      const nextX = String(x);
      const nextY = String(y);
      if (nextX !== lastLookX) {
        petEl.style.setProperty('--look-x', nextX);
        lastLookX = nextX;
      }
      if (nextY !== lastLookY) {
        petEl.style.setProperty('--look-y', nextY);
        lastLookY = nextY;
      }
    };

    const updateGaze = () => {
      const input = document.querySelector(CHAT_INPUT_SELECTOR);
      if (
        !(input instanceof HTMLTextAreaElement) ||
        document.activeElement !== input ||
        input.value.length === 0
      ) {
        applyLook(0, 0);
        return;
      }

      const textareaRect = input.getBoundingClientRect();
      const petRect = petEl.getBoundingClientRect();
      if (
        textareaRect.width <= 0 ||
        textareaRect.height <= 0 ||
        petRect.width <= 0 ||
        petRect.height <= 0
      ) {
        applyLook(0, 0);
        return;
      }

      const computed = window.getComputedStyle(input);
      const { div, text, marker } = ensureMirror();

      for (const prop of MIRROR_STYLE_PROPS) {
        div.style[prop] = computed[prop];
      }
      div.style.whiteSpace = 'pre-wrap';
      div.style.wordWrap = 'break-word';
      div.style.overflowWrap = 'break-word';

      const caretIndex = input.selectionEnd ?? input.value.length;
      text.nodeValue = input.value.slice(0, caretIndex);

      const lineHeight = getLineHeightPx(computed);
      const rawCaretX = textareaRect.left + marker.offsetLeft - input.scrollLeft;
      const rawCaretY = textareaRect.top + marker.offsetTop - input.scrollTop + lineHeight / 2;
      const caretX = clamp(rawCaretX, textareaRect.left, textareaRect.right);
      const caretY = clamp(rawCaretY, textareaRect.top, textareaRect.bottom);

      const eyeX = petRect.left + petRect.width * (VISOR_CENTER_X / VIEWBOX_SIZE);
      const eyeY = petRect.top + petRect.height * (VISOR_CENTER_Y / VIEWBOX_SIZE);
      const dx = caretX - eyeX;
      const dy = caretY - eyeY;
      const dist = Math.hypot(dx, dy);

      if (dist <= 0) {
        applyLook(0, 0);
        return;
      }

      const strength = Math.min(1, dist / MAX_LOOK_DISTANCE_PX);
      const lookX = round2((dx / dist) * strength);
      const lookY = round2((dy / dist) * strength);
      applyLook(lookX, lookY);
    };

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updateGaze();
      });
    };

    const capturePassive: AddEventListenerOptions = { capture: true, passive: true };
    const passiveOnly: AddEventListenerOptions = { passive: true };

    for (const eventName of DOCUMENT_CAPTURE_EVENTS) {
      document.addEventListener(eventName, scheduleUpdate, capturePassive);
    }
    window.addEventListener('resize', scheduleUpdate, passiveOnly);
    window.addEventListener('scroll', scheduleUpdate, capturePassive);

    scheduleUpdate();

    return () => {
      for (const eventName of DOCUMENT_CAPTURE_EVENTS) {
        document.removeEventListener(eventName, scheduleUpdate, true);
      }
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('scroll', scheduleUpdate, true);

      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }

      if (mirrorDiv) {
        mirrorDiv.remove();
        mirrorDiv = null;
        mirrorText = null;
        mirrorMarker = null;
      }

      petEl.style.removeProperty('--look-x');
      petEl.style.removeProperty('--look-y');
    };
  }, [petRef, disabled]);
}
