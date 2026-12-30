import { Component, Menu, Notice, TextFileView, WorkspaceLeaf, setIcon } from "obsidian";
import type { InterleafEngine, OrderMode } from "../../../packages/interleaf/index.js";
import { displayActor, normalizeActorSetting, todayIso } from "./engine.js";
import { createInitialNavState, renderCanonPreview, type CanonNavState } from "./canon-preview.js";
import { RawLeafEditor } from "./raw-editor.js";
import { isReadOnlySyncedFile, nextDuplicateLeafPath, type RemoteSyncStateSnapshot } from "./remote-sync-core.js";
import type { InterleafSettings, LeafViewMode } from "./settings.js";

export const LEAF_VIEW_TYPE = "interleaf-leaf-view";

export interface LeafViewHost {
  readonly settings: InterleafSettings;
  ensureEngine(): Promise<InterleafEngine>;
  getRemoteSyncState(): RemoteSyncStateSnapshot;
  subscribeRemoteSync(fn: (snap: RemoteSyncStateSnapshot) => void): () => void;
  pullRemoteLeaf(): Promise<void>;
  syncRemoteLeaf(): Promise<void>;
}

export class LeafFileView extends TextFileView {
  private readonly host: LeafViewHost;
  private engine: InterleafEngine | null = null;
  private mode: LeafViewMode;

  private modeActionEl: HTMLElement | null = null;
  private copyActionEl: HTMLElement | null = null;
  private duplicateActionEl: HTMLElement | null = null;
  private actionsAdded = false;
  private readingWrapEl!: HTMLDivElement;
  private previewViewEl!: HTMLDivElement;
  private sizerEl!: HTMLDivElement;
  private sourceWrapEl!: HTMLDivElement;
  private rawEditor: RawLeafEditor | null = null;
  private renderComponent: Component | null = null;
  private unsubRemoteSync: (() => void) | null = null;
  private navState: CanonNavState = createInitialNavState();

  private lastKnownData = "";
  private lastReadOnly = false;
  private renderSeq = 0;

  constructor(leaf: WorkspaceLeaf, host: LeafViewHost) {
    super(leaf);
    this.host = host;
    this.mode = host.settings.defaultViewMode;
  }

  getViewType(): string {
    return LEAF_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file?.basename ?? "Interleaf";
  }

  getIcon(): string {
    return "book-open";
  }

  isReadOnly(): boolean {
    return isReadOnlySyncedFile(this.file?.path, this.host.getRemoteSyncState());
  }

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);

    const readOnly = this.isReadOnly();
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(
          this.mode === "reading"
            ? readOnly
              ? "View .leaf source (read-only)"
              : "Edit .leaf source"
            : "Reading view",
        )
        .setIcon(this.mode === "reading" ? (readOnly ? "code" : "pencil") : "book-open")
        .onClick(() => this.toggleViewMode()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Duplicate to editable local copy")
        .setIcon("files")
        .onClick(() => void this.duplicateToLocalCopy()),
    );
    menu.addItem((item) =>
      item
        .setTitle("Copy .leaf source")
        .setIcon("copy")
        .onClick(() => void this.copySourceToClipboard()),
    );

    if (!readOnly) {
      menu.addItem((item) =>
        item
          .setTitle("Format .leaf")
          .setIcon("wand-2")
          .onClick(() => void this.formatDocument()),
      );
      menu.addSeparator();
      for (const [label, icon, orderMode] of [
        ["Order: Canonical (Gen–Rev)", "arrow-up-down", "canonical"],
        ["Order: Chronological", "calendar", "chronological"],
        ["Order: Recent first", "clock", "recent"],
      ] as const) {
        menu.addItem((item) =>
          item
            .setTitle(label)
            .setIcon(icon)
            .onClick(() => void this.orderDocument(orderMode)),
        );
      }
    }

    const remote = this.host.getRemoteSyncState();
    if (remote.connected) {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle("Pull from route.bible")
          .setIcon("cloud-download")
          .onClick(() => void this.host.pullRemoteLeaf()),
      );
      if (remote.mode === "two-way") {
        menu.addItem((item) =>
          item
            .setTitle("Sync with route.bible")
            .setIcon("refresh-cw")
            .onClick(() => void this.host.syncRemoteLeaf()),
        );
      }
    }
  }

  async onOpen(): Promise<void> {
    await super.onOpen();
    if (!this.actionsAdded) {
      this.actionsAdded = true;
      this.duplicateActionEl = this.addAction(
        "files",
        "Duplicate to editable local copy",
        () => void this.duplicateToLocalCopy(),
      );
      this.copyActionEl = this.addAction(
        "copy",
        "Copy .leaf source",
        () => void this.copySourceToClipboard(),
      );
      this.modeActionEl = this.addAction(
        this.mode === "reading" ? "pencil" : "book-open",
        this.mode === "reading" ? "Edit .leaf source" : "Reading view",
        () => this.toggleViewMode(),
      );
    }

    this.contentEl.empty();
    this.contentEl.addClass("interleaf-view");

    this.readingWrapEl = this.contentEl.createDiv({ cls: "markdown-reading-view" });
    const readable = this.app.vault.getConfig?.("readableLineLength") !== false;
    this.previewViewEl = this.readingWrapEl.createDiv({
      cls: `markdown-preview-view markdown-rendered node-insert-event${readable ? " is-readable-line-width" : ""}`,
    });
    this.sizerEl = this.previewViewEl.createDiv({
      cls: "markdown-preview-sizer markdown-preview-section",
    });

    this.sourceWrapEl = this.contentEl.createDiv({ cls: "interleaf-source-host" });
    this.unsubRemoteSync?.();
    this.unsubRemoteSync = this.host.subscribeRemoteSync(() => this.syncReadOnlyState(true));
    if (typeof this.app.vault.on === "function") {
      this.registerEvent(
        this.app.vault.on("rename", (file) => {
          if (file === this.file) this.syncReadOnlyState(true);
        }),
      );
    }
    this.syncReadOnlyState(false);

    try {
      this.engine = await this.host.ensureEngine();
      this.syncReadOnlyState(false);
      this.renderActiveMode();
    } catch (err) {
      this.sizerEl.empty();
      this.sizerEl.createEl("pre", { text: err instanceof Error ? err.message : String(err) });
    }
  }

  async onClose(): Promise<void> {
    this.unsubRemoteSync?.();
    this.unsubRemoteSync = null;
    if (this.rawEditor && !this.isReadOnly()) {
      this.data = this.rawEditor.getValue();
      this.lastKnownData = this.data;
    }
    this.unloadRenderComponent();
    this.rawEditor?.destroy();
    this.rawEditor = null;
    this.contentEl.empty();
    await super.onClose();
  }

  getViewData(): string {
    return this.rawEditor && !this.isReadOnly() ? this.rawEditor.getValue() : this.data;
  }

  setViewData(data: string, clear: boolean): void {
    const normalized = data ?? "";
    const isEcho = !clear && normalized === this.lastKnownData;
    this.data = normalized;
    this.lastKnownData = normalized;

    if (clear) {
      this.mode = this.host.settings.defaultViewMode;
      this.navState = createInitialNavState();
      this.unloadRenderComponent();
      this.rawEditor?.destroy();
      this.rawEditor = null;
    }

    const readOnlyChanged = this.syncReadOnlyState(false);
    if (isEcho && !readOnlyChanged) return;
    if (this.rawEditor) this.rawEditor.setValue(normalized);
    this.renderActiveMode();
  }

  clear(): void {
    this.data = "";
    this.lastKnownData = "";
    this.unloadRenderComponent();
    this.rawEditor?.destroy();
    this.rawEditor = null;
    this.sizerEl?.empty();
    this.sourceWrapEl?.empty();
  }

  toggleViewMode(): void {
    this.setViewMode(this.mode === "reading" ? "source" : "reading");
  }

  setViewMode(next: LeafViewMode): void {
    if (this.mode === next) return;
    if (this.rawEditor && !this.isReadOnly()) {
      this.data = this.rawEditor.getValue();
      this.lastKnownData = this.data;
    }
    this.mode = next;
    this.syncModeChrome();
    this.renderActiveMode();
    if (this.mode === "source") this.rawEditor?.focus();
  }

  async copySourceToClipboard(): Promise<void> {
    const text = this.getViewData();
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        new Notice("Copied .leaf source to clipboard.");
        return;
      }
      throw new Error("Clipboard API unavailable");
    } catch (err) {
      new Notice(`Copy failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async duplicateToLocalCopy(): Promise<string | null> {
    try {
      const copyPath = nextDuplicateLeafPath(this.file?.path, (candidate) =>
        Boolean(this.app.vault.getAbstractFileByPath(candidate)),
      );
      const created = await this.app.vault.create(copyPath, this.getViewData());
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.openFile(created);
      if (leaf.view instanceof LeafFileView) {
        leaf.view.setViewMode(this.mode);
      }
      new Notice(`Created editable local copy: ${copyPath}`);
      return copyPath;
    } catch (err) {
      new Notice(`Duplicate failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  async formatDocument(): Promise<void> {
    if (this.isReadOnly()) return;
    try {
      const engine = await this.host.ensureEngine();
      this.engine = engine;
      const current = this.getViewData();
      const formatted = engine.format(current);
      if (formatted === current) {
        new Notice("Already canonically formatted.");
        return;
      }
      this.commitDocumentMutation(formatted);
    } catch (err) {
      new Notice(`Format failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async orderDocument(orderMode: OrderMode): Promise<void> {
    if (this.isReadOnly()) return;
    try {
      const engine = await this.host.ensureEngine();
      this.engine = engine;
      const current = this.getViewData();
      const ordered = engine.order(current, orderMode);
      if (ordered === current) {
        new Notice(`Already ordered (${orderMode}).`);
        return;
      }
      this.commitDocumentMutation(ordered);
    } catch (err) {
      new Notice(`Order failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private syncReadOnlyState(rerender: boolean): boolean {
    const readOnly = this.isReadOnly();
    const changed = readOnly !== this.lastReadOnly;
    this.lastReadOnly = readOnly;
    if (this.rawEditor && this.rawEditor.isReadOnly !== readOnly) {
      this.rawEditor.destroy();
      this.rawEditor = null;
    }
    this.syncModeChrome();
    if (rerender && changed && this.engine && this.readingWrapEl) {
      this.renderActiveMode();
    }
    return changed;
  }

  private syncModeChrome(): void {
    const readOnly = this.isReadOnly();
    if (this.readingWrapEl) this.readingWrapEl.hidden = this.mode !== "reading";
    if (this.sourceWrapEl) this.sourceWrapEl.hidden = this.mode !== "source";
    if (this.modeActionEl) {
      const isReading = this.mode === "reading";
      setIcon(this.modeActionEl, isReading ? (readOnly ? "code" : "pencil") : "book-open");
      this.modeActionEl.setAttribute(
        "aria-label",
        isReading
          ? readOnly
            ? "View .leaf source (read-only)"
            : "Edit .leaf source"
          : "Reading view",
      );
    }
    for (const el of [this.copyActionEl, this.duplicateActionEl]) {
      if (!el) continue;
      el.hidden = !readOnly;
      el.style.display = readOnly ? "" : "none";
      el.setAttribute("aria-hidden", String(!readOnly));
    }
  }

  private commitDocumentMutation(nextSource: string): void {
    if (this.isReadOnly()) return;
    this.data = nextSource;
    this.lastKnownData = nextSource;
    if (this.rawEditor && !this.rawEditor.isReadOnly) this.rawEditor.setValue(nextSource);
    this.requestSave();
    this.renderActiveMode();
  }

  private renderActiveMode(): void {
    if (!this.engine || !this.readingWrapEl) return;
    if (this.mode === "source") {
      this.ensureRawEditor();
      return;
    }
    if (this.rawEditor) {
      this.rawEditor.destroy();
      this.rawEditor = null;
    }
    void this.renderReadingView();
  }

  private ensureRawEditor(): void {
    const readOnly = this.isReadOnly();
    if (this.rawEditor && this.rawEditor.isReadOnly === readOnly) {
      this.rawEditor.setValue(this.data);
      return;
    }
    if (this.rawEditor) {
      this.rawEditor.destroy();
      this.rawEditor = null;
    }
    this.sourceWrapEl.empty();
    this.rawEditor = new RawLeafEditor({
      container: this.sourceWrapEl,
      initialValue: this.data,
      readableLineLength: this.app.vault.getConfig?.("readableLineLength") !== false,
      showLineNumbers: Boolean(this.app.vault.getConfig?.("showLineNumber")),
      readOnly,
      getEngine: () => this.engine,
      getActor: () => this.host.settings.actor,
      onChange: (next) => {
        if (this.isReadOnly()) return;
        this.data = next;
        this.lastKnownData = next;
        this.requestSave();
      },
    });
  }

  private unloadRenderComponent(): void {
    if (this.renderComponent) {
      this.renderComponent.unload();
      this.renderComponent = null;
    }
  }

  private async renderReadingView(): Promise<void> {
    const engine = this.engine;
    if (!engine) return;
    const seq = ++this.renderSeq;
    const prevScroll = this.previewViewEl.scrollTop;

    this.unloadRenderComponent();
    const comp = new Component();
    comp.load();
    this.renderComponent = comp;

    const readOnly = this.isReadOnly();
    await renderCanonPreview({
      app: this.app,
      engine,
      doc: engine.parse(this.data),
      container: this.sizerEl,
      sourcePath: this.file?.path ?? "",
      fallbackTitle: this.getDisplayText(),
      component: comp,
      navState: this.navState,
      isStale: () => seq !== this.renderSeq,
      onStateChange: () => void this.renderReadingView(),
      onVerifyLine: readOnly ? undefined : (line) => this.verifyLine(line),
      onSwitchToSource: readOnly ? undefined : () => this.setViewMode("source"),
    });

    if (seq === this.renderSeq) {
      this.previewViewEl.scrollTop = prevScroll;
    }
  }

  private verifyLine(lineNum: number): void {
    if (!this.engine || this.isReadOnly()) return;
    const verifier = normalizeActorSetting(this.engine, this.host.settings.actor);
    const next = this.engine.applyMutation({
      op: "verifyLine",
      source: this.getViewData(),
      lineNum,
      verifier,
      date: todayIso(),
    });
    if (next !== this.getViewData()) {
      this.commitDocumentMutation(next);
      new Notice(`Verified as ${displayActor(verifier)}.`);
    }
  }
}
