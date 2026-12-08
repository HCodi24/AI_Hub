import { useQuery } from "@tanstack/react-query";
import { systemApi } from "@/apis/system.api";
import { chatText } from "@/text/chat";
import { useRamMeterPreference } from "./use-ram-meter-preference";
import styles from "./sidebar.module.css";

function formatGigabytes(bytes: number) {
  return (bytes / 1024 ** 3).toLocaleString("vi-VN", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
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
  const used = formatGigabytes(used_bytes);
  const total = formatGigabytes(total_bytes);
  const label = chatText.ramUsageLabel(used, total);
  const high = total_bytes > 0 && used_bytes > total_bytes * 0.85;
  return <span className={styles.ramMeter} data-high={high || undefined} role="img" aria-label={label} title={label}>
    {chatText.ramUsage(used, total)}
  </span>;
}
