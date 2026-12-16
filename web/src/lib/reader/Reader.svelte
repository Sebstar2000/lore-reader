<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The one reader component (WEB-18, WEB-I1): it hosts the engine through the engine API only and owns the
     chrome around the text (WEB-19): back to the book, book and section title, a scrubber with location,
     percentage and time left, and buttons for contents, search and settings. On phones the chrome hides
     while reading and comes back with a tap in the middle of the page; it respects safe areas.
     Highlights, notes and bookmarks (M09) are painted through the engine's decorations; the notebook panel
     lists them. The conversation and audio buttons join with the milestones that build them (M14, M26).
     Since M25 the layout follows three window classes (WEB-51): on compact windows panels are bottom sheets, on
     medium ones side panels over the text, on expanded ones docked beside it while the text reflows. The
     chrome follows the reader's theme, and `]` and `[` move through highlights, notes and bookmarks with
     their labels announced (ENG-45). -->
<script lang="ts">
  import { onMount } from "svelte";
  import type {
    Engine,
    Locator,
    PositionReport,
    ProgressModel,
    ReaderContext,
    SearchHit,
    SelectionEvent,
  } from "@lore/engine";
  import { HIGHLIGHT_COLOURS, paintable } from "@lore/api";
  import { replaceState } from "$app/navigation";
  import { page } from "$app/state";
  import { bookLang } from "#lib/format.ts";
  import { messages } from "#lib/messages.ts";
  import type { Book } from "#lib/types.ts";
  import { apiLoaders, formatAt, parseAt, type Policy, ReaderPoint, sectionLabel, type TextManifest } from "./host.ts";
  import Panel from "./Panel.svelte";
  import {
    DEFAULT_READER_PREFERENCES,
    enginePart,
    hidesUnreached,
    PreferenceSync,
    type ReaderPreferences,
  } from "./prefs.ts";
  import { ReadingProgress, type ReadingState } from "./progress.ts";
  import { SyncClient } from "../sync/client.svelte.ts";
  import SearchPanel, { emptySearch, type SearchState } from "./SearchPanel.svelte";
  import SettingsPanel from "./SettingsPanel.svelte";
  import TocPanel, { type TocEntry } from "./TocPanel.svelte";
  import NotebookPanel from "../notebook/NotebookPanel.svelte";
  import { AnnotationStore, type NotebookItem } from "../notebook/store.svelte.ts";

  interface Props {
    book: Book;
    manifest: TextManifest;
    sourceCodeUrl: string;
    /** The signed-in user (the owner every sync request names, SYNC-9). */
    ownerId: string;
    /** The reader's state for this book from the server (M08). */
    reading: ReadingState;
  }
  let { book, manifest, sourceCodeUrl, ownerId, reading }: Props = $props();

  const policy = $derived((book.profile.policy ?? "progressive") as Policy);
  const sections = $derived([...manifest.sections].sort((a, b) => a.ordinal - b.ordinal));
  const sectionNumber = $derived(new Map(sections.map((s, i) => [s.id, i + 1])));

  let stage = $state<HTMLDivElement | undefined>();
  let status = $state<"loading" | "ready" | "failed">("loading");
  let notice = $state("");
  let position = $state<PositionReport | null>(null);
  let model = $state<ProgressModel | null>(null);
  let prefs = $state<ReaderPreferences>({ ...DEFAULT_READER_PREFERENCES });
  let spreadPossible = $state(false);
  let chromeShown = $state(true);
  let panel = $state<"toc" | "search" | "settings" | "notebook" | null>(null);
  /** The notebook entry to open first (a tapped highlight or marker). */
  let focusId = $state<string | null>(null);
  /** An item being reattached: the next selection offers "Attach here" (NOTE-10). */
  let repairing = $state<NotebookItem | null>(null);
  let noteDialog = $state<HTMLDialogElement | undefined>();
  let noteText = $state("");
  let noteFor = $state<SelectionEvent | null>(null);
  let markRead = $state<PositionReport | null>(null);
  let markDialog = $state<HTMLDialogElement | undefined>();
  let announcement = $state("");
  /** The window class (WEB-51): compact phones, medium tablets and small windows, expanded desktops. */
  let windowClass = $state<"compact" | "medium" | "expanded">("compact");
  const docked = $derived(windowClass === "expanded");
  let canGoBack = $state(false);
  let scrub = $state<number | null>(null);
  let search = $state<SearchState>(emptySearch());
  let selection = $state<SelectionEvent | null>(null);
  let copied = $state(false);
  let frontierSection = $state("");
  let moveBackAsk = $state(false);
  let moveBackDialog = $state<HTMLDialogElement | undefined>();
  let frontierOrder = $state(-1);
  /** The section in which "Mark as read up to here?" was last asked, so reading on asks again once (SYNC-24). */
  let askedIn = "";

  // svelte-ignore state_referenced_locally
  const client = new SyncClient(ownerId);
  // svelte-ignore state_referenced_locally
  const notes = new AnnotationStore(client, book.id);
  let progress: ReadingProgress | null = null;
  let prefSync: PreferenceSync | null = null;

  let engine: Engine | null = null;
  /** The running search, and the lowest id a new one can have: events from older searches are ignored. */
  let searchId: number | null = null;
  let searchFloor = 0;
  const current = (id: number): boolean => (searchId === null ? id >= searchFloor : id === searchId);
  let point: ReaderPoint | null = null;
  /** Where each block sits, recorded as sections load, to order locators and name their sections. */
  const blockSeq = new Map<string, number>();
  const blockSection = new Map<string, string>();
  const seqBlock = new Map<number, string>();
  const blockLength = new Map<string, number>();
  const order = (l: Locator): number => (blockSeq.get(l.blockId) ?? 0) * 1e7 + l.offset;
  /** The end of the unit holding a point, for per-unit search bounds (B2). */
  function unitEnd(at: Locator): Locator | undefined {
    const seq = blockSeq.get(at.blockId);
    if (seq === undefined) return undefined;
    const unit = (manifest.units ?? []).find((u) => u.startSeq <= seq && seq <= u.endSeq);
    if (!unit) return undefined;
    let last: number | undefined;
    for (const k of seqBlock.keys()) if (k <= unit.endSeq && (last === undefined || k > last)) last = k;
    const id = last === undefined ? undefined : seqBlock.get(last);
    return id ? { blockId: id, offset: blockLength.get(id) ?? 0 } : undefined;
  }
  const compact = (): boolean => typeof window !== "undefined" && window.matchMedia("(max-width: 47.99rem)").matches;

  const hideTitles = $derived(hidesUnreached(prefs, policy));
  const reached = (sectionId: string): boolean => {
    const f = frontierSection ? (sectionNumber.get(frontierSection) ?? 0) : 1;
    return (sectionNumber.get(sectionId) ?? Infinity) <= f;
  };
  function label(sectionId: string): string {
    const s = sections.find((x) => x.id === sectionId);
    const n = sectionNumber.get(sectionId) ?? 0;
    if (!s) return messages.readerUntitled(n);
    return sectionLabel(s, n, reached(sectionId), hideTitles, messages.readerUntitled);
  }

  const toc: TocEntry[] = $derived(
    sections.map((s) => {
      const show = !hideTitles || reached(s.id);
      return {
        id: s.id,
        label: label(s.id),
        level: s.level ?? 1,
        apparatus: s.role === "body" ? "" : messages.readerApparatus(s.role),
        current: position?.sectionId === s.id,
        units: show
          ? (manifest.units ?? [])
              .filter(
                (u) => u.label && seqBlock.has(u.startSeq) && blockSection.get(seqBlock.get(u.startSeq)!) === s.id,
              )
              .map((u) => ({ id: u.id, label: u.label!, locator: { blockId: seqBlock.get(u.startSeq)!, offset: 0 } }))
          : [],
      };
    }),
  );

  const scrubLocation = $derived(scrub ?? position?.location.current ?? 1);
  const total = $derived(position?.location.total ?? model?.locations ?? 1);
  function previewAt(location: number): string {
    const s = model?.sections.find((x) => location >= x.locations.first && location <= x.locations.last);
    return `${s ? label(s.id) : ""} · ${messages.readerLocation(location, total)}`;
  }

  // ---- engine ----

  async function start(): Promise<void> {
    if (!stage) return;
    status = "loading";
    notice = "";
    const { createEngine } = await import("@lore/engine");
    engine?.close();
    const e = createEngine(stage);
    engine = e;
    const base = apiLoaders(book.id, manifest.contentVersion);
    const loaders = {
      ...base,
      async loadSection(id: string) {
        const p = await base.loadSection(id);
        if (typeof p !== "string") {
          for (const b of p.blocks) {
            blockSeq.set(b.id, b.seq);
            blockSection.set(b.id, b.sectionId);
            seqBlock.set(b.seq, b.id);
            blockLength.set(b.id, b.text.length);
          }
        }
        return p;
      },
    };
    e.on("position", onPosition);
    e.on("layout", (l) => (spreadPossible = l.mode === "paged" && (l.spread || prefs.spread !== "auto")));
    e.on("sectionAnnounced", (a) => (announcement = messages.readerSectionAnnounced(label(a.sectionId))));
    e.on("tap", onTap);
    e.on("key", (k) => handleKey(k.key, k.ctrl || k.meta || k.alt, null));
    e.on("selection", (s) => {
      selection = s;
      copied = false;
    });
    e.on("selectionCleared", () => (selection = null));
    e.on("decorationActivated", (d) => {
      focusId = d.id;
      panel = "notebook";
    });
    e.on("linkActivated", (l) => {
      // Only web links leave the reader; any other scheme is ignored.
      let url: URL;
      try {
        url = new URL(l.url);
      } catch {
        return;
      }
      if (url.protocol === "https:" || url.protocol === "http:") window.open(url.href, "_blank", "noopener,noreferrer");
    });
    e.on("searchHit", (h) => {
      if (search.running && current(h.searchId)) search.hits.push(h);
    });
    e.on("searchDone", (d) => {
      if (!current(d.searchId)) return;
      search.running = false;
      search.done = true;
      search.laterHidden = d.laterHidden;
      search.truncated = d.truncated;
    });
    // An address with ?at= opens there; otherwise the reader's last position from the server (restoring is
    // not reading, B6).
    const at = parseAt(page.url.searchParams.get("at")) ?? reading.body.position ?? undefined;
    const options = {
      manifest,
      preferences: enginePart(prefs),
      loaders,
      // The engine's own words, from the message table (WEB-54).
      strings: {
        frameTitle: messages.readerTextLabel,
        textLabel: messages.readerTextLabel,
        note: messages.readerNote,
        noteNumbered: messages.readerNoteNumbered,
        goToNote: messages.readerGoToNote,
        close: messages.readerClose,
        figure: messages.readerFigure,
        imageUnavailable: messages.readerImageUnavailable,
        boundary: messages.readerBoundary,
      },
    };
    try {
      try {
        await e.open({ ...options, ...(at ? { locator: at, restoring: true } : {}) });
      } catch (err) {
        if (!at || !["unknown-block", "offset-out-of-range"].includes((err as { code?: string }).code ?? "")) throw err;
        await e.open(options);
        notice = messages.readerOpenedAtStart;
      }
    } catch {
      if (engine === e) status = "failed";
      return;
    }
    if (engine !== e) return;
    const first = manifest.sections.length ? await e.getPosition() : null;
    // The reader's point is the server's frontier, or the start of the book when nothing is read yet (B6).
    const startBlock = [...blockSeq.entries()].sort((a, b) => a[1] - b[1])[0]?.[0];
    const start: Locator = { blockId: startBlock ?? first!.locator.blockId, offset: 0 };
    point = new ReaderPoint(start, order);
    progress?.close();
    progress = new ReadingProgress({
      client,
      bookId: book.id,
      contentVersion: manifest.contentVersion,
      state: reading,
      onState: (s, stalled) => applyState(s, stalled),
    });
    applyState(reading, false);
    sentContext = "";
    sendContext(point.context(policy, first?.visibleRange));
    model = await e.progressModel();
    status = "ready";
    await notes.refresh();
    await paint();
  }

  // Sends the reading context only when it changes (the marker appears once the frontier leaves the screen).
  let sentContext = "";
  function sendContext(c: ReaderContext): void {
    const key = JSON.stringify(c);
    if (key === sentContext) return;
    sentContext = key;
    void engine?.setReaderContext(c);
  }

  /** The server's reading state is the truth; the local point only runs ahead until it answers. */
  function applyState(s: ReadingState, stalled: boolean): void {
    if (!point) return;
    const startLoc = point.start;
    point.frontier = s.body.frontier && blockSeq.has(s.body.frontier.blockId) ? s.body.frontier : startLoc;
    frontierSection = blockSection.get(point.frontier.blockId) ?? frontierSection;
    frontierOrder = s.body.frontier ? order(point.frontier) : -1;
    sendContext(point.context(policy, position?.visibleRange));
    // Sustained reading past the frontier asks again, once per section (SYNC-24, SO2).
    const here = position;
    if (stalled && here && !markRead && order(here.visibleRange.start) > order(point.frontier)) {
      if (here.sectionId !== askedIn) {
        askedIn = here.sectionId;
        markRead = here;
      }
    }
  }

  function onPosition(r: PositionReport): void {
    position = r;
    scrub = null;
    progress?.record(r);
    if (point?.advance(r)) frontierSection = blockSection.get(point.frontier.blockId) ?? frontierSection;
    if (point) sendContext(point.context(policy, r.visibleRange));
    if (r.movement === "jump" && r.jumpSource !== "back") canGoBack = true;
    if (r.movement === "jump" && r.pastFrontier) {
      askedIn = r.sectionId;
      markRead = r;
    }
    if (r.movement === "read" && compact()) chromeShown = false;
    const url = new URL(page.url.href);
    url.searchParams.set("at", formatAt(r.locator));
    try {
      replaceState(url, page.state);
    } catch {
      // Before the router is ready: the next report updates the address.
    }
  }

  $effect(() => {
    const d = markDialog;
    if (!d) return;
    if (markRead && !d.open) d.showModal();
    if (!markRead && d.open) d.close();
  });

  function answerMarkRead(yes: boolean): void {
    if (yes && markRead && point) {
      point.markReadTo(markRead.locator);
      frontierSection = blockSection.get(point.frontier.blockId) ?? frontierSection;
      sendContext(point.context(policy, markRead.visibleRange));
      void progress?.markRead(markRead.locator);
    }
    markRead = null;
  }

  $effect(() => {
    const d = moveBackDialog;
    if (!d) return;
    if (moveBackAsk && !d.open) d.showModal();
    if (!moveBackAsk && d.open) d.close();
  });

  /** "Move my progress back to here" (SYNC-25): only after the reader confirms. */
  async function answerMoveBack(yes: boolean): Promise<void> {
    moveBackAsk = false;
    if (!yes || !position || !progress) return;
    const ok = await progress.moveBack(position.locator);
    notice = ok ? messages.readerMovedBack : messages.readerMoveBackFailed;
  }

  /** Behind the frontier: the page on screen ends before it. */
  const behind = $derived(
    frontierOrder >= 0 && position !== null && position.counts && order(position.visibleRange.end) < frontierOrder,
  );

  function onTap(t: { zone: "left" | "center" | "right" }): void {
    // A docked panel leaves the text in use beside it.
    if (panel && !docked) return;
    if (t.zone === "center" || prefs.mode === "scroll") {
      if (compact()) chromeShown = !chromeShown;
      return;
    }
    void (t.zone === "left" ? engine?.previous() : engine?.next());
  }

  async function setPrefs(p: Partial<ReaderPreferences>): Promise<void> {
    prefs = { ...prefs, ...p };
    prefSync?.save(prefs);
    if (!engine) return;
    const { hideUnreachedTitles, ...enginePrefs } = p;
    void hideUnreachedTitles;
    if (Object.keys(enginePrefs).length) await engine.setPreferences(enginePrefs);
  }

  async function resetPrefs(): Promise<void> {
    prefs = { ...DEFAULT_READER_PREFERENCES };
    prefSync?.save(prefs);
    await engine?.setPreferences(enginePart(prefs));
  }

  async function runSearch(s: {
    query: string;
    wholeWord: boolean;
    caseSensitive: boolean;
    includeLater: boolean;
  }): Promise<void> {
    if (!engine || !point) return;
    if (searchId !== null) await engine.cancelSearch();
    searchFloor = Math.max(searchFloor, (searchId ?? 0) + 1);
    searchId = null;
    search = { ...emptySearch(), ...s, running: true };
    await engine.clearDecorations("search");
    // Bounded at the reader point (BND-2): the page on screen when reading or re-reading, else the frontier.
    // The engine copies the context when a search starts, so the reading context goes straight back after.
    await engine.setReaderContext(point.searchContext(policy, position?.visibleRange, unitEnd));
    try {
      const started = await engine.search(s.query, {
        wholeWord: s.wholeWord,
        caseSensitive: s.caseSensitive,
        includeLater: s.includeLater,
      });
      searchId = started.searchId;
    } finally {
      sentContext = "";
      sendContext(point.context(policy, position?.visibleRange));
    }
  }

  async function pickHit(h: SearchHit): Promise<void> {
    if (!engine) return;
    panel = null;
    await engine.decorate(
      "search",
      search.hits.map((x, i) => ({ id: `s${i}`, range: x.range, style: x === h ? "search-current" : "search-hit" })),
    );
    await engine.goTo({ locator: h.range.start, source: "search" });
  }

  async function goSection(id: string): Promise<void> {
    panel = null;
    await engine?.goTo({ sectionId: id, source: "toc" });
  }

  async function goLocator(l: Locator): Promise<void> {
    panel = null;
    await engine?.goTo({ locator: l, source: "toc" });
  }

  async function back(): Promise<void> {
    const r = await engine?.back();
    if (!r) canGoBack = false;
  }

  // ---- annotations (NOTE-1 to NOTE-13) ----

  /**
   * Paint what may be painted on this copy of the text (NOTE-I1, NOTE-13): highlights in their colour, fuzzy
   * matches underlined as "check this" (ND1), note markers and bookmarks in the margin. Orphans and items
   * kept without a place are only listed.
   */
  async function paint(): Promise<void> {
    const e = engine;
    if (!e || status !== "ready") return;
    const v = manifest.contentVersion;
    const shown = notes.items.filter((i) => paintable(i.body, v));
    const kindName = (i: NotebookItem): string =>
      i.body.kind === "highlight"
        ? messages.readerHighlight(messages.colourNames[i.body.colour ?? ""] ?? "")
        : (messages.notebookKinds[i.body.kind] ?? "");
    await e.decorate(
      "highlight",
      shown
        .filter((i) => i.body.kind === "highlight")
        .map((i) => ({
          id: i.id,
          range: i.body.anchor.range,
          style: i.body.status === "fuzzy" ? "underline" : (i.body.colour ?? "yellow"),
          ariaLabel: kindName(i),
        })),
    );
    await e.decorate(
      "note",
      shown
        .filter((i) => i.body.kind === "note" || (i.body.kind === "highlight" && i.body.noteText))
        .map((i) => ({
          id: i.id,
          range: i.body.anchor.range,
          style: "marker",
          label: "✎",
          ariaLabel: messages.notebookNoteLabel,
        })),
    );
    await e.decorate(
      "bookmark",
      shown
        .filter((i) => i.body.kind === "bookmark")
        .map((i) => ({
          id: i.id,
          point: i.body.anchor.range.start,
          style: "blue",
          label: "⚑",
          ariaLabel: i.body.title ? `${messages.readerBookmark}: ${i.body.title}` : messages.readerBookmark,
        })),
    );
  }

  function anchorOf(s: SelectionEvent): NotebookItem["body"]["anchor"] {
    return { contentVersion: manifest.contentVersion, range: s.range, quote: s.quote };
  }

  async function highlight(colour: string): Promise<void> {
    if (!selection) return;
    const s = selection;
    await engine?.clearSelection();
    selection = null;
    await notes.create({ kind: "highlight", colour, anchor: anchorOf(s) });
    await paint();
  }

  function startNote(): void {
    if (!selection) return;
    noteFor = selection;
    noteText = "";
    noteDialog?.showModal();
  }

  async function saveNote(): Promise<void> {
    const s = noteFor;
    noteDialog?.close();
    noteFor = null;
    if (!s || !noteText.trim()) return;
    await engine?.clearSelection();
    selection = null;
    await notes.create({ kind: "note", noteText: noteText.trim(), anchor: anchorOf(s) });
    await paint();
  }

  /** Reattach an item to the selected text (NOTE-10): the server marks it exact and keeps its original. */
  async function attachHere(): Promise<void> {
    const item = repairing;
    if (!selection || !item) return;
    const s = selection;
    repairing = null;
    await engine?.clearSelection();
    selection = null;
    const range = item.body.kind === "bookmark" ? { start: s.range.start, end: s.range.start } : s.range;
    await notes.update(item.id, {
      set: { anchor: { ...anchorOf(s), range } as never },
      clear: item.body.detached ? ["detached"] : [],
    });
    await paint();
  }

  function startReattach(item: NotebookItem): void {
    repairing = item;
    panel = null;
    notice = messages.readerRepairHint;
  }

  /** The bookmark on the page on screen, if any. */
  const bookmarkHere = $derived.by(() => {
    const r = position?.visibleRange;
    if (!r) return null;
    return (
      notes.items.find(
        (i) =>
          i.body.kind === "bookmark" &&
          paintable(i.body, manifest.contentVersion) &&
          order(i.body.anchor.range.start) >= order(r.start) &&
          order(i.body.anchor.range.start) <= order(r.end),
      ) ?? null
    );
  });

  /** Bookmarks are separate from reading state: setting one is not reading (NOTE-6). */
  async function toggleBookmark(): Promise<void> {
    if (!position) return;
    const here = bookmarkHere;
    if (here) {
      await notes.remove(here.id);
      announcement = messages.readerBookmarkRemoved;
    } else {
      const at = position.visibleRange.start;
      await notes.create({
        kind: "bookmark",
        anchor: { contentVersion: manifest.contentVersion, range: { start: at, end: at }, quote: { exact: "" } },
      });
      announcement = messages.readerBookmarked;
    }
    await paint();
  }

  async function goAnnotation(l: Locator): Promise<void> {
    panel = null;
    await engine?.goTo({ locator: l, source: "toc" });
  }

  /** Moves to the next or previous highlight, note or bookmark and announces it (ENG-45). */
  async function visitMark(direction: 1 | -1): Promise<void> {
    if (!engine) return;
    const v = await engine.nextDecoration({ direction, groups: ["highlight", "note", "bookmark", "boundary"] });
    // The same words twice in a row would not be announced again; a trailing space makes them new.
    const say = v ? messages.readerMarkAnnounced(v.label, v.text) : messages.readerNoMoreMarks;
    announcement = announcement === say ? `${say} ` : say;
  }

  async function copySelection(): Promise<void> {
    if (!selection) return;
    try {
      await navigator.clipboard.writeText(selection.text);
      copied = true;
    } catch {
      copied = false;
    }
  }

  /** Reader shortcuts (WEB-25, WEB-I7): never while typing, never with modifier keys (browser zoom stays). */
  function handleKey(key: string, modified: boolean, target: EventTarget | null): boolean {
    if (modified || panel || markRead) return false;
    const el = target as HTMLElement | null;
    if (el?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return false;
    const act: Record<string, () => void> = {
      ArrowRight: () => void engine?.next(),
      ArrowLeft: () => void engine?.previous(),
      PageDown: () => void engine?.next(),
      PageUp: () => void engine?.previous(),
      c: () => (panel = "toc"),
      "/": () => (panel = "search"),
      s: () => (panel = "settings"),
      n: () => (panel = "notebook"),
      b: () => void toggleBookmark(),
      "]": () => void visitMark(1),
      "[": () => void visitMark(-1),
      "+": () => void setPrefs({ fontSize: Math.min(10, prefs.fontSize + 1) }),
      "=": () => void setPrefs({ fontSize: Math.min(10, prefs.fontSize + 1) }),
      "-": () => void setPrefs({ fontSize: Math.max(1, prefs.fontSize - 1) }),
    };
    const fn = act[key];
    if (!fn) return false;
    fn();
    return true;
  }

  function onKeydown(e: KeyboardEvent): void {
    if (status !== "ready") return;
    if (handleKey(e.key, e.ctrlKey || e.metaKey || e.altKey, e.target)) e.preventDefault();
  }

  /** Preferences come from the reader's synced document; with no connection the defaults still read. */
  async function loadPrefs(): Promise<void> {
    try {
      prefSync = new PreferenceSync(client, await client.pull({ types: ["preferences"] }));
      prefs = prefSync.values();
    } catch {
      prefSync = new PreferenceSync(client, []);
    }
  }

  /** Another device or tab changed something: re-read reading state and preferences (SYNC-42). */
  async function onRemoteChange(): Promise<void> {
    await progress?.refresh();
    await notes.refresh();
    await paint();
    try {
      const next = prefSync?.adopt(await client.pull({ types: ["preferences"] }));
      if (next) {
        // Only what another device changed, so the page is not laid out again for nothing.
        const was = enginePart(prefs) as unknown as Record<string, unknown>;
        const now = enginePart(next) as unknown as Record<string, unknown>;
        const changed = Object.fromEntries(
          Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k])),
        );
        prefs = next;
        if (Object.keys(changed).length) await engine?.setPreferences(changed);
      }
    } catch {
      // The next change hint tries again.
    }
  }

  onMount(() => {
    // The window class follows the window (WEB-51); the frame reflows by itself when the text area changes.
    const medium = window.matchMedia("(min-width: 48rem)");
    const expanded = window.matchMedia("(min-width: 75rem)");
    const classify = (): void => {
      windowClass = expanded.matches ? "expanded" : medium.matches ? "medium" : "compact";
    };
    classify();
    medium.addEventListener("change", classify);
    expanded.addEventListener("change", classify);
    void loadPrefs().then(() => start());
    client.watch(() => void onRemoteChange());
    return () => {
      medium.removeEventListener("change", classify);
      expanded.removeEventListener("change", classify);
      progress?.close();
      prefSync?.close();
      client.close();
      engine?.close();
      engine = null;
    };
  });

  const timeLeft = $derived(position?.timeLeft);
  const percent = $derived(Math.round((position?.progress.book ?? 0) * 100));
</script>

<svelte:window onkeydown={onKeydown} />

<div class="reader-theme" data-theme={prefs.theme}>
  <a class="skip" href="#book-text">{messages.readerSkipToText}</a>
  <div class="reader {windowClass}" class:chrome-hidden={!chromeShown} class:docked={docked && panel !== null}>
    <header class="top" inert={!chromeShown}>
      <a class="back" href="/"><span aria-hidden="true">‹</span> {messages.readerBack}</a>
      <div class="titles">
        <span class="book-title" {...bookLang(book.language)}>{book.title}</span>
        {#if position}<span class="section" {...bookLang(book.language)}>{label(position.sectionId)}</span>{/if}
      </div>
      <nav class="tools" aria-label={messages.readerTools}>
        <button type="button" onclick={() => (panel = "toc")} aria-haspopup="dialog">{messages.readerContents}</button>
        <button type="button" onclick={() => (panel = "search")} aria-haspopup="dialog" disabled={status !== "ready"}>
          {messages.readerSearch}
        </button>
        <button
          type="button"
          onclick={() => void toggleBookmark()}
          aria-pressed={bookmarkHere !== null}
          disabled={status !== "ready"}
          title={bookmarkHere ? messages.readerBookmarkRemove : messages.readerBookmark}
        >
          <span aria-hidden="true">{bookmarkHere ? "⚑" : "⚐"}</span><span class="sr">{messages.readerBookmark}</span>
        </button>
        <button
          type="button"
          onclick={() => {
            focusId = null;
            panel = "notebook";
          }}
          aria-haspopup="dialog"
        >
          <span class="nb-icon" aria-hidden="true">✎</span><span class="nb-label">
            {messages.readerNotebook}
          </span>{#if notes.notebook?.counts.needsRepair}<span class="badge">
              {notes.notebook.counts.needsRepair}<span class="sr">
                {messages.readerNotebookRepairCount(notes.notebook.counts.needsRepair)}
              </span>
            </span>{/if}
        </button>
        <button type="button" onclick={() => (panel = "settings")} aria-haspopup="dialog">
          <span aria-hidden="true">{messages.readerSettingsIcon}</span><span class="sr">{messages.readerSettings}</span>
        </button>
      </nav>
    </header>

    <main class="stage-wrap" id="book-text" tabindex="-1" aria-label={book.title}>
      <div class="stage" bind:this={stage} aria-busy={status === "loading"}></div>
      {#if status === "loading"}<p class="message overlay">{messages.readerLoading}</p>{/if}
      <noscript><p class="message overlay noscript">{messages.readerNeedsScript}</p></noscript>
      {#if status === "failed"}
        <div class="message overlay" role="alert">
          <p>{messages.readerFailed}</p>
          <button type="button" onclick={() => void start()}>{messages.readerRetry}</button>
        </div>
      {/if}
      {#if !chromeShown}
        <button type="button" class="show-chrome" onclick={() => (chromeShown = true)}>
          <span class="sr">{messages.readerShowChrome}</span>
        </button>
      {/if}
      {#if selection}
        <div class="selection" role="toolbar" aria-label={messages.readerSelectionActions}>
          {#if repairing}
            <button type="button" class="attach" onclick={() => void attachHere()}>{messages.readerAttachHere}</button>
            <button type="button" onclick={() => (repairing = null)}>{messages.readerAttachCancel}</button>
          {:else}
            {#each HIGHLIGHT_COLOURS as c (c)}
              <button
                type="button"
                class="swatch {c}"
                aria-label={messages.readerHighlight(messages.colourNames[c] ?? c)}
                title={messages.colourNames[c]}
                onclick={() => void highlight(c)}
              ></button>
            {/each}
            <button type="button" onclick={startNote}>{messages.readerAddNote}</button>
          {/if}
          <button type="button" onclick={() => void copySelection()}>
            {copied ? messages.readerCopied : messages.readerCopy}
          </button>
        </div>
      {/if}
    </main>

    <footer class="bottom" inert={!chromeShown}>
      {#if notice}<p class="notice" role="status">{notice}</p>{/if}
      <div class="row">
        <button
          type="button"
          class="turn"
          aria-label={messages.readerPrevious}
          onclick={() => void engine?.previous()}
          disabled={status !== "ready"}
        >
          ‹
        </button>
        <label class="scrub">
          <span class="sr">{messages.readerScrubber}</span>
          <input
            type="range"
            min="1"
            max={total}
            value={scrubLocation}
            disabled={status !== "ready"}
            aria-valuetext={previewAt(scrubLocation)}
            oninput={(e) => (scrub = Number(e.currentTarget.value))}
            onchange={(e) => void engine?.goTo({ location: Number(e.currentTarget.value), source: "scrubber" })}
          />
        </label>
        <button
          type="button"
          class="turn"
          aria-label={messages.readerNext}
          onclick={() => void engine?.next()}
          disabled={status !== "ready"}
        >
          ›
        </button>
      </div>
      <div class="info">
        {#if scrub !== null}
          <span>{previewAt(scrub)}</span>
        {:else if position}
          <span>{messages.readerPercent(percent)}</span>
          <span>{messages.readerLocation(position.location.current, position.location.total)}</span>
          {#if position.pageLabel}<span>{messages.readerPage(position.pageLabel)}</span>{/if}
          {#if timeLeft}
            <span>
              {messages.readerTimeLeft(timeLeft.sectionMin)} · {messages.readerTimeLeftBook(
                timeLeft.bookMin,
              )}{timeLeft.learning ? ` (${messages.readerLearningPace})` : ""}
            </span>
          {/if}
        {/if}
        {#if canGoBack}<button type="button" class="link" onclick={() => void back()}>
            {messages.readerBackToWhere}
          </button>{/if}
        {#if behind}<button type="button" class="link" onclick={() => (moveBackAsk = true)}>
            {messages.readerMoveBack}
          </button>{/if}
        {#if client.status !== "saved"}
          <span class="sync" role="status">
            {client.status === "pending" ? messages.readerNotSavedYet : messages.readerNotSaved}
          </span>
        {/if}
        <a class="source" href={sourceCodeUrl} rel="noreferrer">{messages.sourceCode}</a>
      </div>
    </footer>

    <div class="sr" aria-live="polite">{announcement}</div>
  </div>

  <Panel id="toc" title={messages.readerContents} open={panel === "toc"} {docked} onclose={() => (panel = null)}>
    <TocPanel
      entries={toc}
      textLang={bookLang(book.language)}
      onsection={(id) => void goSection(id)}
      onunit={(l) => void goLocator(l)}
    />
  </Panel>
  <Panel id="search" title={messages.readerSearch} open={panel === "search"} {docked} onclose={() => (panel = null)}>
    <SearchPanel
      {search}
      {label}
      textLang={bookLang(book.language)}
      onsearch={(s) => void runSearch(s)}
      onpick={(h) => void pickHit(h)}
    />
  </Panel>
  <Panel
    id="notebook"
    title={messages.readerNotebook}
    open={panel === "notebook"}
    {docked}
    onclose={() => {
      panel = null;
      focusId = null;
      void paint();
    }}
  >
    <NotebookPanel
      store={notes}
      contentVersion={manifest.contentVersion}
      {focusId}
      ongo={(l) => void goAnnotation(l)}
      onreattach={startReattach}
    />
  </Panel>
  <dialog bind:this={noteDialog} class="mark" aria-labelledby="note-title" onclose={() => (noteFor = null)}>
    <h2 id="note-title">{messages.notebookNewNote}</h2>
    {#if noteFor}<blockquote class="note-quote">{noteFor.text}</blockquote>{/if}
    <label class="note-field">
      <span class="sr">{messages.notebookNoteLabel}</span>
      <textarea rows="5" maxlength="20000" bind:value={noteText}></textarea>
    </label>
    <div class="actions">
      <button type="button" class="primary" onclick={() => void saveNote()} disabled={!noteText.trim()}>
        {messages.notebookSave}
      </button>
      <button type="button" onclick={() => noteDialog?.close()}>{messages.notebookCancel}</button>
    </div>
  </dialog>
  <Panel
    id="settings"
    title={messages.readerSettings}
    open={panel === "settings"}
    {docked}
    onclose={() => (panel = null)}
    clear
  >
    <SettingsPanel
      {prefs}
      {hideTitles}
      spreadPossible={spreadPossible || prefs.mode === "paged"}
      onchange={(p) => void setPrefs(p)}
      onreset={() => void resetPrefs()}
    />
  </Panel>

  <dialog bind:this={markDialog} class="mark" aria-labelledby="mark-title" onclose={() => (markRead = null)}>
    <h2 id="mark-title">{messages.readerMarkReadTitle}</h2>
    <p>{messages.readerMarkReadBody}</p>
    <div class="actions">
      <button type="button" class="primary" onclick={() => answerMarkRead(true)}>{messages.readerMarkReadYes}</button>
      <button type="button" onclick={() => answerMarkRead(false)}>{messages.readerMarkReadNo}</button>
    </div>
  </dialog>

  <dialog
    bind:this={moveBackDialog}
    class="mark"
    aria-labelledby="move-back-title"
    onclose={() => (moveBackAsk = false)}
  >
    <h2 id="move-back-title">{messages.readerMoveBackTitle}</h2>
    <p>{messages.readerMoveBackBody}</p>
    <div class="actions">
      <button type="button" class="primary" onclick={() => void answerMoveBack(true)}>
        {messages.readerMoveBackYes}
      </button>
      <button type="button" onclick={() => void answerMoveBack(false)}>{messages.readerMoveBackNo}</button>
    </div>
  </dialog>
</div>

<style>
  .reader-theme {
    color: var(--text);
  }
  .skip {
    position: fixed;
    inset-inline-start: 0.5rem;
    inset-block-start: -4rem;
    padding: 0.5rem 1rem;
    background: var(--surface);
    color: var(--text);
    z-index: 10;
  }
  .skip:focus {
    inset-block-start: 0.5rem;
  }
  .stage-wrap:focus-visible {
    outline: 3px solid var(--focus);
    outline-offset: -3px;
  }
  .reader {
    position: fixed;
    inset: 0;
    display: grid;
    grid-template-rows: auto 1fr auto;
    background: var(--page);
    color: var(--text);
  }
  .top,
  .bottom {
    background: var(--surface);
    z-index: 2;
  }
  /* The bar wraps rather than clip: at 320 pixels or 400 percent zoom the tools take a row of their own
     (WEB-52 reflow). */
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.75rem;
    padding: max(0.25rem, env(safe-area-inset-top)) max(0.75rem, env(safe-area-inset-right)) 0.25rem
      max(0.75rem, env(safe-area-inset-left));
    border-block-end: 1px solid var(--border);
  }
  .back {
    white-space: nowrap;
    min-block-size: 2.75rem;
    display: inline-flex;
    align-items: center;
  }
  .titles {
    flex: 1 1 8rem;
    min-inline-size: 0;
    display: flex;
    flex-direction: column;
    line-height: 1.2;
  }
  .book-title,
  .section {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .book-title {
    font-weight: 600;
  }
  .section {
    font-size: 0.85rem;
    color: var(--muted);
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.25rem;
    margin-inline-start: auto;
  }
  button {
    font: inherit;
    min-block-size: 2.75rem;
    min-inline-size: 2.75rem;
    padding-inline: 0.6rem;
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: transparent;
    color: var(--text);
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  /* Expanded windows: an open panel docks beside the text, which reflows into the space left (WEB-51). */
  .reader.docked {
    inset-inline-end: var(--dock-width, 24rem);
  }
  .stage-wrap {
    grid-row: 2;
    position: relative;
    min-block-size: 0;
  }
  .stage {
    position: absolute;
    inset: 0;
  }
  .message {
    margin: 0;
    padding: 2rem;
    text-align: center;
  }
  .noscript {
    z-index: 4;
  }
  .overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    gap: 1rem;
    background: var(--page);
  }
  .bottom {
    padding: 0.25rem max(0.75rem, env(safe-area-inset-right)) max(0.25rem, env(safe-area-inset-bottom))
      max(0.75rem, env(safe-area-inset-left));
    border-block-start: 1px solid var(--border);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .scrub {
    flex: 1;
    display: flex;
  }
  .scrub input {
    inline-size: 100%;
    min-block-size: 2.75rem;
  }
  .turn {
    font-size: 1.4rem;
    line-height: 1;
  }
  .info {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 1rem;
    font-size: 0.85rem;
    color: var(--muted);
    min-block-size: 1.5rem;
  }
  .info .link {
    min-block-size: 2rem;
    font-size: 0.85rem;
  }
  .source {
    margin-inline-start: auto;
  }
  .notice {
    margin: 0.25rem 0;
  }
  .selection {
    position: absolute;
    inset-block-end: 0.75rem;
    inset-inline: 0;
    margin-inline: auto;
    inline-size: fit-content;
    max-inline-size: calc(100% - 1.5rem);
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.4rem 0.6rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.2);
    z-index: 3;
  }
  .selection .swatch {
    min-inline-size: 2.25rem;
    min-block-size: 2.25rem;
    border-radius: 50%;
    padding: 0;
  }
  .swatch.yellow {
    background: #fde68a;
  }
  .swatch.green {
    background: #bbf7d0;
  }
  .swatch.blue {
    background: #bfdbfe;
  }
  .swatch.pink {
    background: #fbcfe8;
  }
  .swatch.purple {
    background: #ddd6fe;
  }
  .nb-icon {
    display: none;
  }
  .badge {
    display: inline-block;
    margin-inline-start: 0.3rem;
    padding: 0 0.4rem;
    border-radius: 1rem;
    background: var(--accent);
    color: var(--on-accent);
    font-size: 0.75rem;
  }
  .note-quote {
    margin: 0 0 0.5rem;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    overflow: hidden;
    color: var(--muted);
  }
  .note-field textarea {
    inline-size: 100%;
    box-sizing: border-box;
    font: inherit;
    margin-block-end: 0.5rem;
  }
  .show-chrome {
    position: absolute;
    inset-block-start: 0;
    inset-inline: 0;
    block-size: 2.75rem;
    border: 0;
    background: transparent;
    opacity: 0;
  }
  .show-chrome:focus-visible {
    opacity: 1;
    outline: 2px solid var(--focus);
  }
  .mark {
    max-inline-size: min(28rem, calc(100% - 2rem));
    border: 1px solid var(--border);
    border-radius: 0.75rem;
    background: var(--surface);
    color: var(--text);
  }
  .mark .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .mark .primary {
    background: var(--accent);
    color: var(--on-accent);
  }
  .sr {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /* Phones: the text takes the whole screen; the chrome floats over it and hides while reading (WEB-19). */
  @media (max-width: 47.99rem) {
    .reader {
      grid-template-rows: 0 1fr 0;
    }
    .top,
    .bottom {
      position: fixed;
      inset-inline: 0;
      transition: transform 0.2s ease;
      box-shadow: 0 0 12px rgb(0 0 0 / 0.15);
    }
    .top {
      inset-block-start: 0;
    }
    .bottom {
      inset-block-end: 0;
    }
    .chrome-hidden .top {
      transform: translateY(-110%);
    }
    .chrome-hidden .bottom {
      transform: translateY(110%);
    }
    .tools button {
      padding-inline: 0.4rem;
    }
    /* Phones: the notebook button is an icon, so the toolbar fits a 375-pixel screen. */
    .nb-label {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .nb-icon {
      display: inline !important;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .top,
    .bottom {
      transition: none;
    }
  }
</style>
