"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { configApi } from "@/apis/config.api";
import { mutisApi } from "@/apis/mutis.api";
import { SOURCE_LOGOS } from "@/constants/source-logos";
import { modelDisplayLabel, providerDisplayLabel } from "@/lib/model-display-label";
import type { PreviewAuthorRun } from "@/lib/preview-author";
import { previewText as t } from "@/text/preview";
import styles from "./author-status-pill.module.css";

const formatElapsed = (seconds: number): string => {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

export function AuthorStatusPill({ run }: { run: PreviewAuthorRun }) {
  const [elapsed, setElapsed] = useState(() => Math.max(0, Math.floor((Date.now() - run.startedAt) / 1000)));
  useEffect(() => {
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - run.startedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [run.startedAt]);

  const isMutis = run.providerId === "mutis";
  const config = useQuery({ queryKey: ["config"], queryFn: ({ signal }) => configApi.get(signal), staleTime: 60_000 });
  const mutis = useQuery({ queryKey: ["mutis"], queryFn: () => mutisApi.get(), enabled: isMutis, staleTime: 60_000 });

  const lead = isMutis ? mutis.data?.lead : undefined;
  const resolvedProviderId = isMutis ? (lead?.provider_id ?? "") : run.providerId;
  const resolvedModel = isMutis ? (lead?.model ?? "") : run.model;
  const provider = config.data?.providers.find((entry) => entry.id === resolvedProviderId);
  const providerKind = provider?.kind ?? resolvedProviderId;

  const logo =
    SOURCE_LOGOS[providerKind] ??
    (providerKind === "anthropic" ? SOURCE_LOGOS.claude_cli : undefined) ??
    (isMutis ? SOURCE_LOGOS.mutis : undefined);

  const label = resolvedModel
    ? modelDisplayLabel(resolvedModel, provider?.kind)
    : isMutis
      ? "MutiS"
      : providerDisplayLabel(provider?.name || run.providerId || "AI");

  const elapsedText = formatElapsed(elapsed);
  const tooltip = `${t.dataUiBuilding} · ${label} (${elapsedText})`;

  return (
    <span className={styles.authorStatus} role="status" title={tooltip}>
      <span className={styles.authorDot} aria-hidden="true" />
      {logo ? (
        // eslint-disable-next-line @next/next/no-img-element -- static local logo asset from SOURCE_LOGOS
        <img src={logo} width={14} height={14} alt="" className={styles.authorLogo} />
      ) : (
        <Sparkles size={13} className={styles.authorFallbackIcon} aria-hidden="true" />
      )}
      <span className={styles.authorModel}>{label}</span>
      <span className={styles.authorSep} aria-hidden="true">·</span>
      <span className={styles.authorTime}>{elapsedText}</span>
    </span>
  );
}
