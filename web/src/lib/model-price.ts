/** US dollars per million tokens. `cache` is the price of input tokens served from the provider's prompt cache. */
export type ModelPrice = { input: number; output: number; cache: number };
export type PriceTable = Record<string, ModelPrice>;
type Counts = { input: number; output: number; cachedInput?: number };

/**
 * Dollars for one report. `input` already includes the cached part, so the cached tokens are billed at the cache price
 * and only the rest at the input price. A report with no cache count is priced as all uncached: it can only overstate.
 */
export function reportCost(price: ModelPrice, report: Counts): number {
  const cached = Math.min(Math.max(report.cachedInput ?? 0, 0), report.input);
  return ((report.input - cached) * price.input + cached * price.cache + report.output * price.output) / 1e6;
}

/** `$0,48`, `$0,013`, `$0,0013`: more digits for small amounts so a cheap reply never shows as $0. */
export function formatUsd(value: number): string {
  if (!(value > 0)) return "$0";
  const digits = value >= 1 ? 2 : value >= 0.1 ? 2 : value >= 0.01 ? 3 : 4;
  return `$${value.toFixed(digits).replace(".", ",")}`;
}
