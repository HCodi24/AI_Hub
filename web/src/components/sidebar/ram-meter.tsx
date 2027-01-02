import { useQuery } from "@tanstack/react-query";
import { systemApi } from "@/apis/system.api";
import { chatText } from "@/text/chat";
import { useRamMeterPreference } from "./use-ram-meter-preference";
import styles from "./sidebar.module.css";

const DONUT_RADIUS = 5.5;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

function formatGigabytes(bytes: number) {
  return (bytes / 1024 ** 3).toLocaleString("vi-VN", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

function usageLevel(ratio: number): "warn" | "high" | undefined {
  if (ratio > 0.85) return "high";
  if (ratio >= 0.75) return "warn";
  return undefined;
}

export function RamMeter() {
  const [enabled] = useRamMeterPreference();
  const { data, isError } = useQuery({
    queryKey: ["system", "memory"],
    queryFn: ({ signal }) => systemApi.memory(signal),
    enabled,
    refetchInterval: 3000,
    refetchIntervalInBackground: false,
    retry: false,
  });

  if (!enabled || isError || !data) return null;

  const { used_bytes, total_bytes } = data;
  const ratio = total_bytes > 0 ? Math.max(0, Math.min(1, used_bytes / total_bytes)) : 0;
  const pct = Math.round(ratio * 100);
  const used = formatGigabytes(used_bytes);
  const total = formatGigabytes(total_bytes);
  const label = `${chatText.ramUsageLabel(used, total)} (${pct}%)`;
  const level = usageLevel(ratio);
  const dashOffset = DONUT_CIRCUMFERENCE * (1 - ratio);

  return <span className={styles.ramMeter} data-level={level} data-high={level === "high" || undefined} role="img" aria-label={label} title={label}>
    <svg className={styles.ramDonut} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <circle className={styles.ramDonutTrack} cx="8" cy="8" r={DONUT_RADIUS} />
      <circle className={styles.ramDonutFill} cx="8" cy="8" r={DONUT_RADIUS} strokeDasharray={DONUT_CIRCUMFERENCE} strokeDashoffset={dashOffset} />
    </svg>
    <span className={styles.ramValue}>
      <span className={styles.ramUsed}>{used} GB</span>
      <span className={styles.ramPct}> · {pct}%</span>
    </span>
  </span>;
}
