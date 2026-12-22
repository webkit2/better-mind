/**
 * 直接编辑 .xmind 后写回（只支持新版 content.json）。
 * 画布改的是 MindDoc；这里把它用 xmind-export 换回 XMind 主题，再把原文件里
 * 插件不编辑、但能原样保留的东西（样式、富文本标题、工作表主题、其它工作表）合回去。
 */

import { t } from "./i18n";
import type { Structure } from "./layout";
import { type BranchLayout, type MindDoc, type MindNode, walkMap } from "./model";
import { type XmindSheet, type XmindTopic } from "./xmind";
import { describeExportLost, docToXmind, type XmindExport, type XmindExportLost, type XmindExportOptions, type XmindImageFile, writeZip } from "./xmind-export";

export interface XmindNodeMeta {
  topic: XmindTopic;
  raw?: Record<string, unknown>;
  /** 刚转成 MindDoc 时的文字 / 备注 / 颜色 / 折叠，保存时和现在的值比，没改就原样保留原文件里的写法 */
  text: string;
  note: string;
  color?: string;
  folded: boolean;
  layout?: BranchLayout;
}

export type XmindNodeMetaMap = Map<MindNode, XmindNodeMeta>;

/** 把节点和它来自的 XMind 主题对上：xmindSheetToDoc 的 onNode 回调收集后调用 */
export function collectNodeMeta(doc: MindDoc, topics: Map<MindNode, XmindTopic>): XmindNodeMetaMap {
  const out: XmindNodeMetaMap = new Map();
  walkMap(doc.root, (node) => {
    const topic = topics.get(node);
    if (!topic) return;
    out.set(node, { topic, raw: topic.raw, text: node.text, note: node.note, color: node.color, folded: node.folded, layout: node.layout });
  });
  return out;
}

type Json = Record<string, unknown>;

const REGENERATED = new Set([
  "id",
  "class",
  "title",
  "attributedTitle",
  "titleUnedited",
  "children",
  "notes",
  "image",
  "href",
  "style",
  "branch",
  "structureClass",
  "position",
  "boundaries",
  "summaries",
]);

const COLOR_PROPS = ["svg:fill", "fill", "fill-pattern", "fo:color"] as const;

interface StyleLike {
  id?: string;
  properties?: Record<string, string>;
  [key: string]: unknown;
}

function mergeStyle(raw: unknown, generated: unknown, dropFill: boolean): StyleLike | undefined {
  const a = (raw && typeof raw === "object" ? raw : undefined) as StyleLike | undefined;
  const b = (generated && typeof generated === "object" ? generated : undefined) as StyleLike | undefined;
  if (!a && !b) return undefined;
  const props = { ...(a?.properties ?? {}), ...(b?.properties ?? {}) };
  if (dropFill) for (const k of COLOR_PROPS) delete props[k];
  if (!Object.keys(props).length && !(a ?? b)?.id) return undefined;
  return { ...(a ?? b), ...(b ?? {}), properties: props };
}

/** 把原主题里插件不管、但保存时要留下的字段合到新生成的主题上 */
function mergeTopic(node: MindNode, topic: Json, meta: XmindNodeMeta): void {
  const raw = meta.raw;
  if (!raw) return;
  const textSame = node.text === meta.text;
  if (textSame) {
    if ("title" in raw) topic.title = raw.title;
    if ("attributedTitle" in raw) topic.attributedTitle = raw.attributedTitle;
    if ("titleUnedited" in raw) topic.titleUnedited = raw.titleUnedited;
    if ("href" in raw) topic.href = raw.href;
    else delete topic.href;
    if ("image" in raw) topic.image = raw.image;
    else delete topic.image;
  } else {
    // 标题改了：原来的富文本标题会盖住新文字，不能留
    delete topic.attributedTitle;
    delete topic.titleUnedited;
  }
  if (node.note === meta.note) {
    if ("notes" in raw) topic.notes = raw.notes;
    else delete topic.notes;
  }
  const colorSame = (node.color ?? undefined) === (meta.color ?? undefined);
  if (colorSame) {
    if ("style" in raw) topic.style = raw.style;
    else delete topic.style;
  } else {
    const style = mergeStyle(raw.style, topic.style, !topic.style);
    if (style) topic.style = style;
    else delete topic.style;
  }
  // 分支结构没改过：保留原本的 structureClass（XMind 里有顺时针、logic-chart 等各种写法）
  if (node.parent && node.layout === meta.layout) {
    if (typeof raw.structureClass === "string") topic.structureClass = raw.structureClass;
    else delete topic.structureClass;
  }
  for (const [k, v] of Object.entries(raw)) {
    if (REGENERATED.has(k) || k in topic) continue;
    topic[k] = v;
  }
}

/** 把一条生成的关系线合回原关系线的样式、控制点等 */
function mergeRelationship(raw: Json, generated: Json): Json {
  const out: Json = { ...generated };
  for (const [k, v] of Object.entries(raw)) {
    if (k === "title" || k === "style") continue;
    if (!(k in out)) out[k] = v;
  }
  if (typeof raw.id === "string") out.id = raw.id;
  const style = mergeStyle(raw.style, generated.style, false);
  if (style) out.style = style;
  else delete out.style;
  return out;
}

function mergeRelationships(rawSheet: Json, generated: Json[]): Json[] {
  const rawList = (Array.isArray(rawSheet.relationships) ? rawSheet.relationships : []).filter(
    (r): r is Json => !!r && typeof r === "object",
  );
  const used = new Set<number>();
  const take = (fn: (r: Json) => boolean): Json | undefined => {
    const i = rawList.findIndex((r, idx) => !used.has(idx) && fn(r));
    if (i < 0) return undefined;
    used.add(i);
    return rawList[i];
  };
  return generated.map((g) => {
    const same = take((r) => r.end1Id === g.end1Id && r.end2Id === g.end2Id && (r.title ?? "") === (g.title ?? "")) ?? take((r) => r.end1Id === g.end1Id && r.end2Id === g.end2Id);
    return same ? mergeRelationship(same, g) : g;
  });
}

export interface SaveXmindOptions {
  structure: Structure;
  loadImage: (link: string) => Promise<XmindImageFile | null>;
  thumbWidth?: number;
  maxWidth?: number;
  /** 用户在工具栏改过整张图的结构；没改过就保留原文件里的 structureClass 写法 */
  structureChanged?: boolean;
}

export interface SaveXmindInput {
  entries: Map<string, Uint8Array>;
  /** 当前 content.json 里的所有工作表（原样保存没改的工作表） */
  rawSheets: Json[];
  sheet: XmindSheet;
  doc: MindDoc;
  meta: XmindNodeMetaMap;
  options: SaveXmindOptions;
}

export interface SaveXmindResult {
  bytes: ArrayBuffer;
  entries: Map<string, Uint8Array>;
  rawSheets: Json[];
  exportResult: XmindExport;
}

function hasLost(lost: XmindExportLost): boolean {
  return Object.values(lost).some((n) => n > 0);
}

/** 把编辑后的工作表写回 .xmind 包；有内容带不进 XMind 时报错，不写半截文件 */
export async function saveEditedXmind(input: SaveXmindInput): Promise<SaveXmindResult> {
  const { entries, sheet, doc, meta, options } = input;
  if (sheet.format !== "json" || sheet.rawIndex === undefined) throw new Error(t("xmind.edit.legacyOnly"));
  const rawSheets = input.rawSheets.slice();
  const rawSheet = rawSheets[sheet.rawIndex];
  if (!rawSheet) throw new Error(t("xmind.edit.badSheet"));

  const exportOptions: XmindExportOptions = {
    title: sheet.title,
    structure: options.structure,
    loadImage: options.loadImage,
    thumbWidth: options.thumbWidth,
    maxWidth: options.maxWidth,
    topicId: (node) => {
      const id = meta.get(node)?.raw?.id;
      return typeof id === "string" && id ? id : undefined;
    },
    onTopic: (node, topic) => {
      const m = meta.get(node);
      if (m) mergeTopic(node, topic, m);
    },
    preserveTitle: (node) => {
      const m = meta.get(node);
      if (!m?.raw || node.text !== m.text) return undefined;
      return typeof m.raw.title === "string" ? m.raw.title : undefined;
    },
    preserveNote: (node) => {
      const m = meta.get(node);
      return !!m && node.note === m.note;
    },
  };
  const out = await docToXmind(doc, exportOptions);
  if (hasLost(out.lost)) throw new Error(t("xmind.edit.lost", { items: describeExportLost(out.lost) }));
  const generated = out.sheets[0] as Json | undefined;
  if (!generated) throw new Error(t("xmind.edit.badSheet"));
  if (!options.structureChanged) {
    const rawRoot = rawSheet.rootTopic && typeof rawSheet.rootTopic === "object" ? (rawSheet.rootTopic as Json) : undefined;
    const rootTopic = generated.rootTopic as Json | undefined;
    if (rawRoot && rootTopic) {
      if (typeof rawRoot.structureClass === "string") rootTopic.structureClass = rawRoot.structureClass;
      else delete rootTopic.structureClass;
    }
  }

  const nextSheet: Json = { ...rawSheet, rootTopic: generated.rootTopic };
  if (rawSheet.title === undefined && generated.title !== undefined) nextSheet.title = generated.title;
  if (Array.isArray(generated.relationships) && generated.relationships.length) {
    nextSheet.relationships = mergeRelationships(rawSheet, generated.relationships as Json[]);
  } else delete nextSheet.relationships;
  rawSheets[sheet.rawIndex] = nextSheet;

  const content = JSON.stringify(rawSheets);
  const nextEntries = new Map(entries);
  // 旧版 content.xml、旧缩略图和不再被引用的图片资源都清掉，免得文件里留着和 content.json 对不上的旧数据
  nextEntries.delete("content.xml");
  for (const key of [...nextEntries.keys()]) {
    if (key.startsWith("Thumbnails/")) nextEntries.delete(key);
  }
  const enc = new TextEncoder();
  nextEntries.set("content.json", enc.encode(content));
  for (const [key, data] of out.resources) nextEntries.set(key, data);
  for (const key of [...nextEntries.keys()]) {
    if (key.startsWith("resources/") && !content.includes(`xap:${key}`)) nextEntries.delete(key);
  }
  // manifest.json 的 file-entries 跟着实际文件走
  const manifestText = nextEntries.get("manifest.json");
  let manifest: Json = {};
  if (manifestText) {
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestText)) as Json;
    } catch {
      manifest = {};
    }
  }
  const oldEntries = (manifest["file-entries"] && typeof manifest["file-entries"] === "object" ? manifest["file-entries"] : {}) as Json;
  const fileEntries: Json = {};
  for (const key of nextEntries.keys()) {
    if (key.endsWith("/")) continue;
    fileEntries[key] = oldEntries[key] ?? {};
  }
  manifest["file-entries"] = fileEntries;
  nextEntries.set("manifest.json", enc.encode(JSON.stringify(manifest)));

  return { bytes: writeZip(nextEntries), entries: nextEntries, rawSheets, exportResult: out };
}
