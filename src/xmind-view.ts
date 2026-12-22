import { FileView, Notice, TFile, WorkspaceLeaf } from "obsidian";
import { MindMapCanvas } from "./canvas";
import { MARKDOWN_ICON, MINDMAP_ICON } from "./icon";
import { t } from "./i18n";
import { getImageMaxWidth } from "./inline";
import type { Structure } from "./layout";
import type { MindDoc, MindNode } from "./model";
import { indentString } from "./settings";
import { describeIssue, describeLost, imageExt, parseXmind, readZip, sheetFiles, sheetImageUrls, sheetIssues, XmindIssue, XmindSheet, xmindRootStructure, xmindSheetToDoc, xmindSheetToMarkdown, type XmindTopic } from "./xmind";
import { collectNodeMeta, saveEditedXmind, type XmindNodeMetaMap } from "./xmind-edit";
import { loadXmindImage } from "./xmind-images";
import { VIEW_TYPE_MINDMAP } from "./view";
import type MindMapPlugin from "./main";

export const VIEW_TYPE_XMIND = "mindmap-xmind";

interface SheetState {
  doc: MindDoc;
  meta: XmindNodeMetaMap;
  topics: Map<MindNode, XmindTopic>;
  releaseImages: () => void;
  /** 工作表里插件显示不了 / 不能保存回 .xmind 的内容 */
  issues: XmindIssue[];
  /** 节点 → 错误原因（悬停提示） */
  nodeIssues: Map<MindNode, string>;
  /** 整张图的结构（工具栏改了结构后跟着更新，保存时写回） */
  structure: Structure;
  /** 用户是否在工具栏改过结构 */
  structureTouched: boolean;
  dirty: boolean;
  saveError: string | null;
}

function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** 直接打开并编辑 vault 里的 .xmind（新版 content.json）：改完自动保存回原文件；旧格式 / 含不支持内容时只读 */
export class XmindView extends FileView {
  private canvas: MindMapCanvas | null = null;
  private sheets: XmindSheet[] = [];
  private current = 0;
  private sheetBar: HTMLElement | null = null;
  private lostBar: HTMLElement | null = null;
  /** 原 .xmind 包里的文件（content.json、图片、主题、缩略图等） */
  private entries: Map<string, Uint8Array> | null = null;
  /** content.json 里的原始工作表数组，编辑时只替换被改的那一张 */
  private rawSheets: Record<string, unknown>[] = [];
  private states: SheetState[] = [];
  private loading = false;
  private saveTimer: number | null = null;
  private savePromise: Promise<boolean> | null = null;
  private lastSaved: ArrayBuffer | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: MindMapPlugin) {
    super(leaf);
    this.navigation = true;
  }

  getViewType(): string {
    return VIEW_TYPE_XMIND;
  }

  getDisplayText(): string {
    return this.file?.basename ?? "XMind";
  }

  getIcon(): string {
    return MINDMAP_ICON;
  }

  canAcceptExtension(extension: string): boolean {
    return extension === "xmind";
  }

  private docStyle() {
    return { maxHeadingLevel: this.plugin.settings.maxHeadingLevel, indent: indentString(this.plugin.settings.indent) };
  }

  private currentState(): SheetState | undefined {
    return this.states[this.current];
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("mm-view-content");
    this.addAction(MARKDOWN_ICON, t("xmind.convert"), () => void this.convert());
    const host = this.contentEl.createDiv();
    this.canvas = new MindMapCanvas(host, {
      virtualize: () => this.plugin.settings.virtualize !== false,
      structure: this.plugin.settings.defaultStructure,
      theme: this.plugin.settings.defaultTheme,
      editable: false,
      host: this.plugin.canvasHost(() => this.file?.path ?? "", this),
      onChange: () => this.onDocChange(),
      onStructureChange: (structure) => {
        const state = this.currentState();
        if (!state || state.issues.length) return;
        state.structure = structure;
        state.structureTouched = true;
        state.dirty = true;
        this.scheduleSave();
      },
      nodeWarning: (node) => this.currentState()?.nodeIssues.get(node) ?? null,
    });
    if (this.sheets.length) this.renderSheet();
  }

  async onClose(): Promise<void> {
    this.canvas?.flush();
    await this.flushSave();
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await super.onClose();
    this.canvas?.destroy();
    this.canvas = null;
    this.releaseStates();
  }

  async onUnloadFile(file: TFile): Promise<void> {
    if (this.file === file && this.states.length) {
      this.canvas?.flush();
      await this.flushSave();
    }
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.releaseStates();
    this.sheets = [];
    this.entries = null;
    this.rawSheets = [];
    this.lastSaved = null;
    return super.onUnloadFile(file);
  }

  private releaseStates(): void {
    for (const state of this.states) state?.releaseImages();
    this.states = [];
  }

  async onLoadFile(file: TFile): Promise<void> {
    try {
      if (this.entries && this.states.length && this.file === file) {
        this.canvas?.flush();
        await this.flushSave();
      }
      const buf = await this.app.vault.readBinary(file);
      // 自己保存后 Obsidian 可能会再调一次 onLoadFile：内容没变就别把正在编辑的状态重置掉
      if (this.lastSaved && this.states.length && sameBytes(buf, this.lastSaved)) return;
      await this.loadBuffer(buf);
    } catch (e) {
      this.releaseStates();
      this.sheets = [];
      new Notice(t("xmind.readFailed", { name: file.name, error: (e as Error).message }));
    }
  }

  private async loadBuffer(buf: ArrayBuffer): Promise<void> {
    const entries = await readZip(buf);
    const text = entries.get("content.json");
    let rawSheets: Record<string, unknown>[] = [];
    if (text) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(text)) as unknown;
        if (Array.isArray(parsed)) rawSheets = parsed as Record<string, unknown>[];
      } catch {
        rawSheets = [];
      }
    }
    const sheets = await parseXmind(buf);
    this.releaseStates();
    this.entries = entries;
    this.rawSheets = rawSheets;
    this.sheets = sheets;
    this.current = 0;
    this.lastSaved = buf;
    this.renderSheet();
  }

  /** 按需把一张工作表转成画布文档，并记住节点和原主题的对应关系 */
  private ensureState(index: number): SheetState {
    const existing = this.states[index];
    if (existing) return existing;
    const sheet = this.sheets[index];
    const urls = sheetImageUrls(sheet);
    const topics = new Map<MindNode, XmindTopic>();
    const doc = xmindSheetToDoc(sheet, this.docStyle(), urls.link, undefined, (node, topic) => topics.set(node, topic));
    const meta = collectNodeMeta(doc, topics);
    const issues: XmindIssue[] = [];
    if (sheet.format !== "json") issues.push({ kind: "legacyFormat" });
    issues.push(...sheetIssues(sheet));
    const nodeIssues = new Map<MindNode, string>();
    for (const [node, topic] of topics) {
      if (topic.issues?.length) nodeIssues.set(node, topic.issues.map(describeIssue).join(t("xmind.lost.sep")));
    }
    const structure = xmindRootStructure(sheet.root.structure) ?? this.plugin.settings.defaultStructure;
    const state: SheetState = { doc, meta, topics, releaseImages: urls.revoke, issues, nodeIssues, structure, structureTouched: false, dirty: false, saveError: null };
    this.states[index] = state;
    return state;
  }

  private summarizeIssues(issues: XmindIssue[]): string {
    const merged = new Map<string, XmindIssue>();
    for (const issue of issues) {
      const key = `${issue.kind}\u0000${issue.detail ?? ""}`;
      const cur = merged.get(key);
      if (cur) cur.count = (cur.count ?? 1) + (issue.count ?? 1);
      else merged.set(key, { ...issue, count: issue.count ?? 1 });
    }
    return [...merged.values()].map(describeIssue).join(t("xmind.lost.sep"));
  }

  private renderBanner(state: SheetState): void {
    this.lostBar?.remove();
    this.lostBar = null;
    if (!this.canvas) return;
    const lines: string[] = [];
    if (state.issues.length) lines.push(t("xmind.unsupported", { items: this.summarizeIssues(state.issues) }));
    if (state.saveError) lines.push(t("xmind.saveFailed", { error: state.saveError }));
    if (!lines.length) return;
    const bar = this.canvas.el.createDiv({ cls: "mm-xmind-lost", text: lines.join("\n") });
    bar.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    this.lostBar = bar;
  }

  private renderSheet(): void {
    if (!this.canvas) return;
    if (this.current >= this.sheets.length) this.current = 0;
    this.sheetBar?.remove();
    this.sheetBar = null;
    this.lostBar?.remove();
    this.lostBar = null;
    const sheet = this.sheets[this.current];
    if (!sheet) return;
    const state = this.ensureState(this.current);
    // XMind 里设了整张图的结构就按它画，没设按设置里的默认结构
    this.canvas.setStructure(state.structure);
    const prev = this.loading;
    this.loading = true;
    try {
      this.canvas.setDoc(state.doc);
    } finally {
      this.loading = prev;
    }
    // 含不支持内容的工作表只读：可以查看、转成 Markdown，但不能保存回 .xmind
    this.canvas.setEditable(state.issues.length === 0);
    this.renderBanner(state);
    if (this.sheets.length > 1) {
      const bar = this.canvas.el.createDiv({ cls: "mm-sheets" });
      bar.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      this.sheets.forEach((s, i) => {
        const b = bar.createEl("button", { text: s.title, cls: i === this.current ? "is-active" : "" });
        b.addEventListener("click", () => void this.switchSheet(i));
      });
      this.sheetBar = bar;
    }
  }

  private async switchSheet(index: number): Promise<void> {
    if (index === this.current || !this.sheets[index]) return;
    this.canvas?.flush();
    const before = this.currentState();
    await this.flushSave();
    if (before?.dirty && before.issues.length === 0) {
      // 上次保存失败：留在当前页，先把错误处理掉
      new Notice(t("xmind.saveBlockedSwitch"), 8000);
      return;
    }
    this.current = index;
    this.renderSheet();
  }

  private onDocChange(): void {
    if (this.loading) return;
    const state = this.currentState();
    if (!state || state.issues.length) return;
    state.dirty = true;
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.saveNow();
    }, 400);
  }

  /** 立即保存当前工作表；返回是否成功 */
  private async saveNow(): Promise<boolean> {
    if (this.savePromise) {
      await this.savePromise;
      return true;
    }
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const index = this.current;
    const state = this.states[index];
    const sheet = this.sheets[index];
    const file = this.file;
    if (!state || !sheet || !file || !state.dirty || state.issues.length || !this.entries) return true;
    const structure = state.structure;
    state.dirty = false;
    const task = (async (): Promise<boolean> => {
      try {
        const result = await saveEditedXmind({
          entries: this.entries!,
          rawSheets: this.rawSheets,
          sheet,
          doc: state.doc,
          meta: state.meta,
          options: {
            structure,
            loadImage: (link) => loadXmindImage(this.app, link, file.path),
            thumbWidth: this.plugin.settings.imageThumbWidth,
            maxWidth: getImageMaxWidth(),
            structureChanged: state.structureTouched,
          },
        });
        await this.app.vault.modifyBinary(file, result.bytes);
        this.entries = result.entries;
        this.rawSheets = result.rawSheets;
        this.lastSaved = result.bytes;
        if (state.saveError) {
          state.saveError = null;
          if (this.states[this.current] === state) this.renderBanner(state);
        }
        return true;
      } catch (e) {
        state.dirty = true;
        const msg = (e as Error).message;
        state.saveError = msg;
        if (this.states[this.current] === state) this.renderBanner(state);
        new Notice(t("xmind.saveFailed", { error: msg }), 12000);
        return false;
      }
    })();
    this.savePromise = task;
    let ok = false;
    try {
      ok = await task;
    } finally {
      this.savePromise = null;
    }
    // 保存过程中又改了：等这一轮完了再存一次
    if (ok && state.dirty && state === this.states[this.current] && state.issues.length === 0) this.scheduleSave();
    return ok;
  }

  private async flushSave(): Promise<void> {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    for (;;) {
      if (this.savePromise) {
        await this.savePromise;
        continue;
      }
      const state = this.currentState();
      if (!state || !state.dirty || state.issues.length) return;
      const ok = await this.saveNow();
      if (!ok) return;
      const next = this.currentState();
      if (!next || !next.dirty || next.issues.length) return;
    }
  }

  private async convert(): Promise<void> {
    const file = this.file;
    if (!file) return;
    this.canvas?.flush();
    await this.flushSave();
    // 用刚保存的版本转换，拿到最新编辑内容；保存失败时退回当前工作表
    let sheet = this.sheets[this.current];
    try {
      const fresh = await parseXmind(await this.app.vault.readBinary(file));
      if (fresh[this.current]) sheet = fresh[this.current];
    } catch {
      // 读不到就用已有的
    }
    if (!sheet) return;
    const folder = file.parent?.path ?? "";
    const base = this.sheets.length > 1 ? `${file.basename} - ${sheet.title}` : file.basename;
    let name = `${base}.md`;
    for (let i = 1; this.app.vault.getAbstractFileByPath(folder && folder !== "/" ? `${folder}/${name}` : name); i++) {
      name = `${base} ${i}.md`;
    }
    const path = folder && folder !== "/" ? `${folder}/${name}` : name;
    // 图片按 Obsidian 的附件位置设置存成附件，节点里写 ![[附件|宽度]]
    const links = new Map<string, string>();
    let n = 0;
    for (const [src, data] of sheet.images ?? []) {
      const attachment = await this.app.fileManager.getAvailablePathForAttachment(`${name.replace(/\.md$/, "")} ${++n}.${imageExt(src)}`, path);
      const saved = await this.app.vault.createBinary(attachment, data.slice().buffer);
      links.set(src, this.app.metadataCache.fileToLinktext(saved, path));
    }
    // 超链接到包里的附件（XMind 的「附件」）：用原来的文件名存成附件，节点文字写成 [[附件|文字]]
    const files = new Map<string, string>();
    for (const f of sheetFiles(sheet)) {
      const attachment = await this.app.fileManager.getAvailablePathForAttachment(f.name, path);
      const saved = await this.app.vault.createBinary(attachment, f.data.slice().buffer);
      files.set(f.src, this.app.metadataCache.fileToLinktext(saved, path));
    }
    let md = xmindSheetToMarkdown(sheet, this.docStyle(), (src) => links.get(src) ?? null, (src) => files.get(src) ?? null);
    const icon = this.plugin.settings.listIcon;
    if (icon) md = md.replace(/^---\nmindmap: true\n/, `---\nmindmap: true\nicon: ${icon}\n`);
    const created = await this.app.vault.create(path, md);
    await this.leaf.setViewState({ type: VIEW_TYPE_MINDMAP, state: { file: created.path }, active: true });
    const lost = describeLost(sheet.lost);
    const issues = sheetIssues(sheet);
    const issueText = issues.length ? `\n${t("xmind.convertIssues", { items: this.summarizeIssues(issues) })}` : "";
    const extra = [lost, issueText.trim()].filter(Boolean).join("\n");
    new Notice(t("xmind.converted", { path: created.path }) + (extra ? `\n${extra}` : ""), extra ? 10000 : undefined);
  }
}
