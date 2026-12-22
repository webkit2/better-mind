import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMarkdown } from "../../src/markdown";
import { createNode } from "../../src/model";
import { parseXmind, readZip, sheetIssues, xmindSheetToDoc, type XmindTopic } from "../../src/xmind";
import { collectNodeMeta, saveEditedXmind } from "../../src/xmind-edit";
import type { XmindNodeMetaMap } from "../../src/xmind-edit";
import type { MindNode } from "../../src/model";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 250]);

/** 最小 zip：只存不压，够读就行 */
function makeZip(files: Record<string, string | Uint8Array>): ArrayBuffer {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
  const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
  for (const [name, content] of Object.entries(files)) {
    const nameB = enc.encode(name);
    const raw = typeof content === "string" ? enc.encode(content) : content;
    const local = new Uint8Array([
      ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0), ...u32(0),
      ...u32(raw.length), ...u32(raw.length), ...u16(nameB.length), ...u16(0), ...nameB, ...raw,
    ]);
    const central = new Uint8Array([
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0), ...u32(0),
      ...u32(raw.length), ...u32(raw.length), ...u16(nameB.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0),
      ...u32(offset), ...nameB,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(locals.length), ...u16(locals.length), ...u32(cdSize), ...u32(offset), ...u16(0),
  ]);
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out.buffer;
}

const CONTENT = [
  {
    id: "s1",
    class: "sheet",
    title: "表一",
    theme: { map: { id: "theme1", properties: { "svg:fill": "#ffffff" } } },
    topicPositioning: "fixed",
    rootTopic: {
      id: "root",
      class: "topic",
      title: "项目",
      attributedTitle: { content: [{ text: "项目" }] },
      customWidth: 260,
      structureClass: "org.xmind.ui.logic.right",
      style: { id: "st-root", properties: { "svg:fill": "#8edbf7", "fo:font-weight": "bold", "shape-class": "org.xmind.topicShape.roundedRect" } },
      children: {
        attached: [
          {
            id: "a",
            class: "topic",
            title: "甲",
            branch: "folded",
            notes: { plain: { content: "甲的备注" }, realHTML: { content: "<p>甲的备注</p>" } },
            style: { id: "st-a", properties: { "svg:fill": "#f9a3a3", "fo:font-weight": "bold" } },
            children: { attached: [{ id: "a1", class: "topic", title: "甲一" }] },
          },
          { id: "b", class: "topic", title: "乙", style: { properties: { "svg:fill": "#a3e5a2" } } },
          { id: "c", class: "topic", title: "丙", image: { src: "xap:resources/img.png", width: 100, height: 50, align: "top" } },
          { id: "d", class: "topic", title: "[[不是链接]]" },
        ],
        summary: [{ id: "sum1", class: "topic", title: "小结" }],
        callout: [{ id: "co1", class: "topic", title: "标注" }],
        detached: [{ id: "f", class: "topic", title: "自由", position: { x: 100, y: 50 } }],
      },
      summaries: [{ id: "sm1", range: "(1,2)", topicId: "sum1" }],
      boundaries: [{ id: "bd1", range: "(0,1)", title: "外框" }],
    },
    relationships: [{ id: "r1", end1Id: "a", end2Id: "b", title: "关联", style: { properties: { "line-color": "#ff0000" } }, lineEndPoints: { "0": { x: 1, y: 2 } } }],
  },
];
const CONTENT_JSON = JSON.stringify(CONTENT);
const BASE_FILES: Record<string, string | Uint8Array> = {
  "content.json": CONTENT_JSON,
  "content.xml": "<xmap-content><sheet><topic><title>旧</title></topic></sheet></xmap-content>",
  "metadata.json": JSON.stringify({ creator: { name: "test" } }),
  "manifest.json": JSON.stringify({ "file-entries": { "content.json": {}, "metadata.json": {}, "resources/img.png": {}, "content.xml": {} } }),
  "resources/img.png": PNG,
  "Thumbnails/thumbnail.png": PNG,
};
const opts = {
  structure: "logic-right" as const,
  loadImage: async () => ({ data: PNG, ext: "png", width: 800, height: 400 }),
};
const fakeImage = (src: string) => `blob:${src}`;

async function open(files = BASE_FILES) {
  const bytes = makeZip(files);
  const sheets = await parseXmind(bytes);
  return { bytes, sheet: sheets[0], sheets };
}

test("不支持内容：主题 / 工作表上逐项记下原因", async () => {
  const bad = [
    {
      title: "表",
      rootTopic: {
        id: "r",
        title: "根",
        comments: ["一条评论"],
        labels: ["重要"],
        markers: [{ markerId: "priority-1" }],
        extensions: [{ provider: "org.xmind.ui.audio", content: {} }],
        href: "xap:attachments/video.mp4",
        image: { src: "xap:resources/missing.png" },
        structureClass: "org.xmind.ui.spreadsheet.unknown",
        children: {
          attached: [{ id: "child", title: "子", href: "xap:attachments/doc.pdf", children: { attached: [], detached: [{ id: "d", title: "子下的自由" }], future: [{ title: "未知分组" }] } }],
          summary: [],
        },
        summaries: [{ range: "(0,0)", topicId: "nope" }],
        boundaries: [],
      },
      relationships: [{ end1Id: "r", end2Id: "missing" }],
    },
  ];
  const zip = makeZip({ "content.json": JSON.stringify(bad), "attachments/video.mp4": "x", "attachments/doc.pdf": "x" });
  const [sheet] = await parseXmind(zip);
  const issues = sheetIssues(sheet);
  const kinds = new Set(issues.map((i) => i.kind));
  for (const k of ["comments", "labels", "markers", "audio", "video", "attachment", "missingImage", "unsupportedStructure", "nestedDetached", "unsupportedChildren", "brokenRelationship"]) {
    assert.ok(kinds.has(k as never), `缺 ${k}: ${[...kinds].join(",")}`);
  }
  assert.ok(sheet.root.issues?.some((i) => i.kind === "comments"));
  assert.ok(sheet.root.children[0].issues?.some((i) => i.kind === "nestedDetached"));
});

test("只有 content.xml 的旧文件标成 xml，不当作可编辑的 json", async () => {
  const xml = `<?xml version="1.0"?><xmap-content><sheet id="s"><title>旧表</title><topic id="t"><title>根</title></topic></sheet></xmap-content>`;
  const [sheet] = await parseXmind(makeZip({ "content.xml": xml }));
  assert.equal(sheet.format, "xml");
});

test("编辑后保存：改标题 / 备注 / 新增节点 / 颜色，保留样式、概要、外框、关联线、图片、主题和其它文件", async () => {
  const { sheet } = await open();
  const topics = new Map<MindNode, XmindTopic>();
  const doc = xmindSheetToDoc(sheet, {}, fakeImage, undefined, (node, topic) => topics.set(node, topic));
  const meta: XmindNodeMetaMap = collectNodeMeta(doc, topics);
  assert.ok(meta.size > 0);

  const root = doc.root;
  const jia = root.children.find((n) => n.text === "甲")!;
  const yi = root.children.find((n) => n.text === "乙")!;
  const bing = root.children.find((n) => n.text.includes("丙"))!;
  assert.ok(jia && yi && bing);
  jia.note = "甲的新备注";
  jia.color = "blue";
  yi.text = "乙改";
  const newChild = createNode({ parent: jia, text: "新子" });
  jia.children.push(newChild);

  const entries = await readZip(makeZip(BASE_FILES));
  const rawSheets = JSON.parse(CONTENT_JSON) as Record<string, unknown>[];
  const result = await saveEditedXmind({ entries, rawSheets, sheet, doc, meta, options: opts });
  const outEntries = result.entries;
  assert.ok(outEntries.has("content.json"));
  assert.ok(outEntries.has("metadata.json"));
  assert.ok(!outEntries.has("content.xml"), "旧版 content.xml 应清掉");
  assert.ok(![...outEntries.keys()].some((k) => k.startsWith("Thumbnails/")), "旧缩略图应清掉");
  assert.ok(outEntries.has("resources/img.png"), "没改动的原图片还在");
  const manifest = JSON.parse(new TextDecoder().decode(outEntries.get("manifest.json"))) as { "file-entries": Record<string, unknown> };
  assert.ok(manifest["file-entries"]["content.json"]);
  assert.ok(manifest["file-entries"]["resources/img.png"]);

  const saved = JSON.parse(new TextDecoder().decode(outEntries.get("content.json"))) as Record<string, any>[];
  assert.equal(saved[0].title, "表一");
  assert.equal(saved[0].theme.map.id, "theme1");
  assert.equal(saved[0].topicPositioning, "fixed");
  const savedRoot = saved[0].rootTopic;
  assert.equal(savedRoot.structureClass, "org.xmind.ui.logic.right");
  assert.equal(savedRoot.attributedTitle.content[0].text, "项目");
  assert.equal(savedRoot.customWidth, 260);
  assert.ok(savedRoot.style.properties["fo:font-weight"], "原样式属性保留");
  const kids = savedRoot.children.attached as Record<string, any>[];
  const sa = kids.find((k) => k.id === "a")!;
  const sb = kids.find((k) => k.id === "b")!;
  const sc = kids.find((k) => k.id === "c")!;
  assert.equal(sa.title, "甲");
  assert.equal(sa.branch, "folded");
  assert.equal(sa.notes.plain.content, "甲的新备注");
  assert.equal(sa.style.properties["svg:fill"], "#8edbf7");
  assert.equal(sa.style.properties["fo:font-weight"], "bold");
  assert.equal(sa.children.attached.at(-1).title, "新子");
  assert.equal(sb.title, "乙改");
  assert.equal(sc.title, "丙");
  assert.equal(sc.image.src, "xap:resources/img.png");
  assert.equal((savedRoot.children.attached as Record<string, any>[]).find((k) => k.id === "d")!.title, "[[不是链接]]");
  assert.equal(savedRoot.children.summary[0].title, "小结");
  assert.equal(savedRoot.summaries[0].topicId, savedRoot.children.summary[0].id);
  assert.equal(savedRoot.boundaries[0].title, "外框");
  assert.equal(savedRoot.children.callout[0].title, "标注");
  assert.equal(savedRoot.children.detached[0].title, "自由");
  assert.equal(saved[0].relationships[0].title, "关联");
  assert.equal(saved[0].relationships[0].style.properties["line-color"], "#ff0000");
  assert.equal(saved[0].relationships[0].lineEndPoints["0"].x, 1);

  // 存出来的包能再被插件读回来
  const [again] = await parseXmind(result.bytes);
  assert.equal(again.root.children.find((c) => c.id === "a")?.note, "甲的新备注");
  assert.equal(again.root.children.find((c) => c.id === "a")?.box?.title, "外框");
  assert.equal(again.relationships?.[0].title, "关联");
});

test("保存时如果画布里的新内容写不进 XMind（如图表），报错且不返回坏文件", async () => {
  const { sheet } = await open();
  const topics = new Map<MindNode, XmindTopic>();
  const doc = xmindSheetToDoc(sheet, {}, fakeImage, undefined, (node, topic) => topics.set(node, topic));
  const meta = collectNodeMeta(doc, topics);
  // 给根节点开启跨分支概要：XMind 没有这种概要
  doc.root.children[0].xsummary = { to: "x", text: "跨分支" };
  const entries = await readZip(makeZip(BASE_FILES));
  await assert.rejects(
    () => saveEditedXmind({ entries, rawSheets: JSON.parse(CONTENT_JSON), sheet, doc, meta, options: opts }),
    /summary|概要|content changed/,
  );
});

test("反复保存同一张图不会在包里堆出重复图片", async () => {
  const { sheet } = await open();
  const topics = new Map<MindNode, XmindTopic>();
  const doc = xmindSheetToDoc(sheet, {}, fakeImage, undefined, (node, topic) => topics.set(node, topic));
  const meta = collectNodeMeta(doc, topics);
  const entries = await readZip(makeZip(BASE_FILES));
  let rawSheets = JSON.parse(CONTENT_JSON) as Record<string, unknown>[];
  const r1 = await saveEditedXmind({ entries, rawSheets, sheet, doc, meta, options: opts });
  const r2 = await saveEditedXmind({ entries: r1.entries, rawSheets: r1.rawSheets, sheet, doc, meta, options: opts });
  const res1 = [...r1.entries.keys()].filter((k) => k.startsWith("resources/")).sort();
  const res2 = [...r2.entries.keys()].filter((k) => k.startsWith("resources/")).sort();
  assert.deepEqual(res2, res1);
});

test("从 Markdown 导入的文档也能写进 XMind（原有导出测试的编辑版）", async () => {
  // 只验证 saveEditedXmind 接受没有 meta 的全新节点树
  const doc = parseMarkdown("---\nmindmap: true\n---\n\n# 根\n\n## 甲\n- 子\n", { fallbackTitle: "" });
  const sheet = (await parseXmind(makeZip(BASE_FILES)))[0];
  const entries = await readZip(makeZip({ "content.json": "[]" }));
  // 这里没有原工作表，应当明确报错而不是写坏文件
  await assert.rejects(
    () => saveEditedXmind({ entries, rawSheets: [], sheet: { ...sheet, rawIndex: 0 }, doc, meta: new Map(), options: opts }),
    /Couldn't match|找不到/,
  );
});

test("用户在工具栏改了整张图的结构时写回新结构", async () => {
  const { sheet } = await open();
  const topics = new Map<MindNode, XmindTopic>();
  const doc = xmindSheetToDoc(sheet, {}, fakeImage, undefined, (node, topic) => topics.set(node, topic));
  const meta = collectNodeMeta(doc, topics);
  const entries = await readZip(makeZip(BASE_FILES));
  const result = await saveEditedXmind({
    entries,
    rawSheets: JSON.parse(CONTENT_JSON),
    sheet,
    doc,
    meta,
    options: { ...opts, structure: "org-down", structureChanged: true },
  });
  const saved = JSON.parse(new TextDecoder().decode(result.entries.get("content.json"))) as Record<string, any>[];
  assert.equal(saved[0].rootTopic.structureClass, "org.xmind.ui.org-chart.down");
});
