const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const source = fs.readFileSync(
  path.join(__dirname, "../src/components/features/preview/cad/reference-warnings.ts"),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const lib = {};
new Function("exports", outputText)(lib);

test("parses profile contour warnings with mm expected/actual and delta", () => {
  const parsed = lib.parseReferenceWarning(
    'ThanBot · Ảnh 1 · XZ max · "curve" · Biên dạng thay đổi giữa mốc 1 và 4, dự kiến -0.86 mm, thực tế 0.06 mm',
  );
  assert.equal(parsed.part, "ThanBot");
  assert.deepEqual(parsed.tags, ["Ảnh 1", "XZ max", "Đường cong"]);
  assert.equal(parsed.headline, "Biên dạng thay đổi giữa mốc 1 và 4");
  assert.equal(parsed.secondary, undefined);
  assert.deepEqual(parsed.metric, {
    expectedLabel: "Dự kiến",
    actualLabel: "Thực tế",
    expected: "-0.86 mm",
    actual: "0.06 mm",
    delta: "+0.92 mm",
  });
});

test("parses angle and anchor offset warnings cleanly", () => {
  const parsed = lib.parseReferenceWarning(
    'ThanBot · Ảnh 1 · ZX max · "curve" · Mốc 1 lệch 5.80 mm, góc so với trục X dự kiến -4.94°, thực tế -4.15°',
  );
  assert.equal(parsed.part, "ThanBot");
  assert.deepEqual(parsed.tags, ["Ảnh 1", "ZX max", "Đường cong"]);
  assert.equal(parsed.headline, "Mốc 1 lệch 5.80 mm");
  assert.equal(parsed.secondary, "Góc so với trục X");
  assert.deepEqual(parsed.metric, {
    expectedLabel: "Dự kiến",
    actualLabel: "Thực tế",
    expected: "-4.94°",
    actual: "-4.15°",
    delta: "+0.79°",
  });
});

test("parses dimension target and feature step warnings", () => {
  const dim = lib.parseReferenceWarning(
    "Ước lượng từ ảnh · Toàn cụm · 42 × 36 × 58 mm, đo được 42.35 × 35.8 × 58.12 mm",
  );
  assert.equal(dim.part, "Toàn cụm");
  assert.deepEqual(dim.tags, ["Ước lượng từ ảnh"]);
  assert.deepEqual(dim.metric, {
    expectedLabel: "Mục tiêu",
    actualLabel: "Đo được",
    expected: "42 × 36 × 58 mm",
    actual: "42.35 × 35.8 × 58.12 mm",
  });

  const step = lib.parseReferenceWarning(
    "ThanBot · bước 4 (chamfer 0.8 mm) · Đã bỏ qua bước tùy chọn, giữ lại trong lịch sử.",
  );
  assert.equal(step.part, "ThanBot");
  assert.deepEqual(step.tags, ["Bước 4", "chamfer 0.8 mm"]);
  assert.equal(step.headline, "Đã bỏ qua bước tùy chọn, giữ lại trong lịch sử.");
});

test("falls back safely on unstructured warning strings", () => {
  const plain = lib.parseReferenceWarning("Không đọc được thông số tham chiếu.");
  assert.equal(plain.part, undefined);
  assert.deepEqual(plain.tags, []);
  assert.equal(plain.headline, "Không đọc được thông số tham chiếu.");
  assert.equal(plain.metric, undefined);
});
