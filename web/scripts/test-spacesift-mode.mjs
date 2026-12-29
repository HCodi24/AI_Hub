import assert from "node:assert/strict";
import { spaceRequest } from "../src/lib/cad/spacesift.ts";

for (const [text, image, mode, expected] of [
  ["vẽ", true, "auto", "auto"],
  ["sửa 900 mm", false, "auto", undefined],
  ["vẽ", true, "manual", undefined],
  ["dùng SpaceSift", true, "manual", "manual"],
  ["sử dụng SpaceSift", true, "manual", "manual"],
  ["dùng SpaceSift", true, "off", undefined],
  ["không dùng SpaceSift", true, "auto", undefined],
  ["không sử dụng SpaceSift", true, "auto", undefined],
  ["SpaceSift là gì", true, "manual", undefined],
]) assert.equal(spaceRequest(text, image, mode), expected, text);
console.log("9 SpaceSift routing checks passed");
