const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { parse } = require("next/dist/compiled/node-html-parser");

test("collapsed sidebar restores the chat border and corners past the RAM meter", () => {
  const css = readFileSync(join(__dirname, "../src/components/sidebar/sidebar.module.css"), "utf8");
  const shell = parse('<aside class="collapsed"></aside><div data-glass="menu-labels"></div><main></main>');
  const [rule, selector] = css.match(/(\.collapsed [^{}]*:global\(main\))\s*\{[^}]+\}/);
  assert.ok(shell.querySelector(selector.replace(":global(main)", "main")));
  assert.match(rule, /border-left: 1px solid/);
  assert.match(rule, /border-radius: var\(--workspace-radius\)/);
});
