export type ReferenceWarningMetric = {
  expected: string;
  actual: string;
  delta?: string;
  expectedLabel: string;
  actualLabel: string;
};

export type ParsedReferenceWarning = {
  raw: string;
  part?: string;
  tags: string[];
  headline: string;
  secondary?: string;
  metric?: ReferenceWarningMetric;
};

const PROFILE_KIND_LABELS: Record<string, string> = {
  curve: "Đường cong",
  step: "Bậc thang",
  taper: "Côn / vát",
  flat: "Mặt phẳng",
  concave: "Lõm",
  convex: "Lồi",
};

function formatSignedDelta(expectedVal: number, actualVal: number, unit: string): string {
  const diff = actualVal - expectedVal;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "±";
  const value = Math.abs(diff).toFixed(2);
  return `${sign}${value}${unit === "°" ? "°" : ` ${unit}`}`;
}

export function parseReferenceWarning(raw: string): ParsedReferenceWarning {
  const segments = raw
    .split(/\s*·\s*/)
    .map(segment => segment.trim())
    .filter(Boolean);

  if (!segments.length) {
    return { raw, tags: [], headline: raw };
  }

  // Dimension target warning: "Ước lượng từ ảnh · Toàn cụm · 42 × 36 × 58 mm, đo được ..."
  if (segments[0] === "Ước lượng từ ảnh" || segments[0] === "Giả định của AI") {
    const source = segments[0];
    const part = segments[1] || "Toàn cụm";
    const rest = segments.slice(2).join(" · ");
    const dimMatch = rest.match(/^(.+?),\s*đo được\s+(.+)$/i);
    if (dimMatch) {
      return {
        raw,
        part,
        tags: [source],
        headline: "Kích thước bao lệch so với mục tiêu",
        metric: {
          expectedLabel: "Mục tiêu",
          actualLabel: "Đo được",
          expected: dimMatch[1].trim(),
          actual: dimMatch[2].trim(),
        },
      };
    }
    return { raw, part, tags: [source], headline: rest || raw };
  }

  const part = segments[0];

  // Silhouette / profile warning: 'ThanBot · Ảnh 1 · XZ max · "curve" · ...'
  const photoIndex = segments.findIndex(segment => /^Ảnh\s+\d+/i.test(segment));
  if (photoIndex >= 1 && segments.length >= photoIndex + 3) {
    const photoTag = segments[photoIndex];
    const planeTag = segments[photoIndex + 1];
    const rawKind = segments[photoIndex + 2]?.replace(/^"+|"+$/g, "") ?? "";
    const detail = segments.slice(photoIndex + 3).join(" · ");
    const kindLabel = PROFILE_KIND_LABELS[rawKind.toLowerCase()] ?? rawKind;
    const tags = [photoTag, planeTag, kindLabel].filter(Boolean);

    const metricMatch = detail.match(
      /^(.*?)[,\s]*dự kiến\s+([-+]?\d+(?:\.\d+)?)\s*(mm|°)\s*,\s*thực tế\s+([-+]?\d+(?:\.\d+)?)\s*(mm|°)$/i,
    );

    if (metricMatch) {
      const prefix = metricMatch[1].replace(/,\s*$/, "").trim();
      const expectedNum = Number.parseFloat(metricMatch[2]);
      const unit = metricMatch[3];
      const actualNum = Number.parseFloat(metricMatch[4]);
      const unitSpace = unit === "°" ? "" : " ";

      const commaIndex = prefix.indexOf(", ");
      const headline = commaIndex > 0 ? prefix.slice(0, commaIndex) : prefix;
      const secondary = commaIndex > 0
        ? prefix.slice(commaIndex + 2).replace(/^./, ch => ch.toUpperCase())
        : undefined;

      return {
        raw,
        part,
        tags,
        headline: headline || "Sai lệch biên dạng tham chiếu",
        secondary,
        metric: {
          expectedLabel: "Dự kiến",
          actualLabel: "Thực tế",
          expected: `${metricMatch[2]}${unitSpace}${unit}`,
          actual: `${metricMatch[4]}${unitSpace}${unit}`,
          delta: Number.isFinite(expectedNum) && Number.isFinite(actualNum)
            ? formatSignedDelta(expectedNum, actualNum, unit)
            : undefined,
        },
      };
    }

    return { raw, part, tags, headline: detail || raw };
  }

  // Feature step warning: "ThanBot · bước 4 (chamfer 0.8 mm) · Đã bỏ qua..."
  const stepMatch = segments[1]?.match(/^bước\s+(\d+)\s*\((.+)\)$/i);
  if (stepMatch) {
    return {
      raw,
      part,
      tags: [`Bước ${stepMatch[1]}`, stepMatch[2]],
      headline: segments.slice(2).join(" · "),
    };
  }

  if (segments.length >= 2 && /fillet|chamfer|bước/i.test(segments[1])) {
    return {
      raw,
      part,
      tags: ["Thứ tự dựng"],
      headline: segments.slice(1).join(" · "),
    };
  }

  return {
    raw,
    part: segments.length > 1 ? part : undefined,
    tags: segments.length > 2 ? segments.slice(1, -1) : [],
    headline: segments.length > 1 ? segments[segments.length - 1] : raw,
  };
}
