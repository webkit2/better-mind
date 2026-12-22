import assert from "node:assert/strict";
import test from "node:test";
import { setLocale } from "../../src/i18n";
import { defaultNewNodeText } from "../../src/new-node";

test("新建节点预填文字：主主题层用新主题，更深层用新节点（中英文）", () => {
  setLocale("zh");
  assert.equal(defaultNewNodeText(1), "新主题");
  assert.equal(defaultNewNodeText(2), "新节点");
  assert.equal(defaultNewNodeText(3), "新节点");
  setLocale("en");
  assert.equal(defaultNewNodeText(1), "New topic");
  assert.equal(defaultNewNodeText(2), "New node");
});
