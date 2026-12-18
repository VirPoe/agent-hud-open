import { test } from "node:test";
import assert from "node:assert/strict";
import { chinesePageTitles } from "../src/lib/page-titles.ts";

test("a product page's Chinese title joins the built-in ones", () => {
  const titles = chinesePageTitles([
    { id: "general", zh: ["总览", "这台电脑的概况。"] },
    { id: "product-lab", zh: ["实验室", "产品自己的页面。"] },
  ]);
  assert.deepEqual(titles.general, ["总览", "这台电脑的概况。"]);
  assert.deepEqual(titles["product-lab"], ["实验室", "产品自己的页面。"]);
  assert.deepEqual(titles.prices, [
    "价格",
    "每个模型的价格，不对时可以自己改。",
  ]);
});

test("deriving titles leaves the built-in copy of an earlier render alone", () => {
  const first = chinesePageTitles([
    { id: "general", zh: ["总览", "这台电脑的概况。"] },
    { id: "product-lab", zh: ["实验室", "产品自己的页面。"] },
  ]);
  const second = chinesePageTitles([]);
  assert.deepEqual(second.general, ["通用", "外观、语言与启动。"]);
  assert.equal(second["product-lab"], undefined);
  assert.deepEqual(
    first.general,
    ["总览", "这台电脑的概况。"],
    "a later render does not rewrite the map this one holds",
  );
});

test("a page without Chinese copy adds nothing", () => {
  const titles = chinesePageTitles([{ id: "product-lab" }]);
  assert.equal(titles["product-lab"], undefined);
});
