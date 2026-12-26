// Copies the occt-import-js script and WASM into public/vendor/occt so the 3D viewer can read STEP/IGES files.
const fs = require("fs");
const path = require("path");

const from = path.join(__dirname, "..", "node_modules", "occt-import-js", "dist");
const to = path.join(__dirname, "..", "public", "vendor", "occt");
fs.mkdirSync(to, { recursive: true });
for (const name of ["occt-import-js.js", "occt-import-js.wasm"]) {
  const source = path.join(from, name), target = path.join(to, name);
  const fresh = fs.existsSync(target) && fs.statSync(target).size === fs.statSync(source).size;
  if (!fresh) fs.copyFileSync(source, target);
}
