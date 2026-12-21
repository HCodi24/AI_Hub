const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const source = fs.readFileSync(require("node:path").join(__dirname, "../src/lib/component-preview.ts"), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const loaded = { exports: {} };
new Function("exports", compiled)(loaded.exports);
const { parseComponentPreviews, hideStreamingComponentPreview, previewTarget } = loaded.exports;

const block = "```mutis-preview\nimport x from \"@/a\";\nrender(<X />);\n```";
assert.deepEqual(parseComponentPreviews(`Đây là form.\n\n${block}\n\nXong.`), { text: "Đây là form.\n\n\n\nXong.", entries: [{ entry: 'import x from "@/a";\nrender(<X />);', root: "" }] });
assert.deepEqual(parseComponentPreviews(`${block}\n${block}`).entries.length, 2);
assert.deepEqual(parseComponentPreviews("```mutis-preview apps/web\nx\n```").entries, [{ entry: "x", root: "apps/web" }]);
assert.deepEqual(parseComponentPreviews("```mutis-previews\nx\n```").entries, []);
// An unclosed block, an ordinary code block, a block inside a longer fence, an empty block and hidden memory all stay as text.
for (const text of ["```mutis-preview\nrender()", "```tsx\nrender()\n```", "````md\n```mutis-preview\nx\n```\n````", "```mutis-preview\n\n```", `<memory>${block}</memory>`]) {
  assert.deepEqual(parseComponentPreviews(text), { text: text.trim(), entries: [] }, text);
}
assert.equal(hideStreamingComponentPreview("Xong.\n```mutis-preview\nimport"), "Xong.\n");
assert.equal(hideStreamingComponentPreview("không có khối"), "không có khối");
assert.equal(previewTarget("// preview-for: C:\\repo\\src\\a.tsx\nimport x"), "C:\\repo\\src\\a.tsx");
assert.equal(previewTarget("  //preview-for:  src/a b.tsx  \r\nx"), "src/a b.tsx");
assert.equal(previewTarget("import x\n// preview-for: src/a.tsx"), null);
console.log("component-preview: passed");
