<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The conversation dock (WEB-26 to WEB-35): a voice answers from what the reader has read. It lives in a
     reader panel, so it docks beside the text on desktops and is a full-height sheet on phones (WEB-26). The
     header shows the simulation label, the boundary in reader terms and its mode (WEB-30); turns stream with
     stop and retry and are announced once when done (WEB-28); citations open a peek with "Go to passage"
     (WEB-29); turns from later in the book collapse behind a warning (WEB-31); labels show paraphrase,
     outside knowledge and safety replies (WEB-32); the list resumes, renames, deletes and exports
     (WEB-35). The client sends ids, words, ranges and the page on screen, never history or a boundary. -->
<script lang="ts">
  import { tick, untrack } from "svelte";
  import type { Locator } from "@lore/api";
  import { messages } from "#lib/messages.ts";
  import { problemMessage } from "#lib/problem.ts";
  import {
    conversationApi as api,
    type BoundaryMode,
    type Citation,
    type Conversation,
    type Header,
    type Label,
    continuePath,
    newId,
    regeneratePath,
    resumePath,
    type Speaker,
    type StreamEvent,
    streamTurn,
    type Transcript,
    type Turn,
    turnPath,
    type Visible,
    type Voice,
  } from "./client.ts";
  import { layout, type Piece } from "./render.ts";

  interface Props {
    bookId: string;
    /** The panel is open: load on first open. */
    open: boolean;
    /** Book content language attributes, for quoted book text (WEB-54). */
    textLang: Record<string, string>;
    /** The page on screen now (BND-1). */
    visible: () => Visible | null;
    /** Counts the times the reader's place went back: what is shown from later than there goes (WEB-31, B5). */
    turnedBack: number;
    /** A passage the reader chose to ask about, until it is sent or dismissed. */
    selection: { range: { start: Locator; end: Locator }; text: string } | null;
    onselectionused: () => void;
    /** The essay, entry or other unit the reader asks about, until dismissed (philosophy-and-essays §4.1). */
    unit?: { id: string; name: string } | null;
    onunitdone?: () => void;
    /** Nothing was sent: the passage goes back to the message it was attached to. */
    onselectionkept: (s: { range: { start: Locator; end: Locator }; text: string }) => void;
    /** Words to explain at once, in the book's own conversation of explanations (CONV-47, WEB-59). */
    explain?: { range: { start: Locator; end: Locator }; text: string } | null;
    onexplaining?: () => void;
    /** Start a new conversation with this voice (the book when left out) and these words, once. */
    begin: { voiceId: string | null; draft: string } | null;
    onbegun: () => void;
    /** Go to a cited passage (WEB-29): the reader moves there and highlights it briefly. */
    ongo: (range: { start: Locator; end: Locator }) => void;
  }
  let {
    bookId,
    open,
    textLang,
    visible,
    turnedBack,
    selection,
    onselectionused,
    onselectionkept,
    unit = null,
    onunitdone,
    explain = null,
    onexplaining,
    begin,
    onbegun,
    ongo,
  }: Props = $props();

  let view = $state<"chat" | "list">("chat");
  let loaded = $state(false);
  /** The first load has finished. */
  let ready = $state(false);
  let voices = $state<Voice[]>([]);
  let voiceId = $state("");
  let stance = $state("conversation");
  /** Answer from the unit asked about alone. */
  let onlyUnit = $state(false);
  /** Keep arguments from outside the book out of the answers. */
  let textOnly = $state(false);
  let header = $state<Header | null>(null);
  /** The mode chosen before the first message: the new conversation is created with it (B8). */
  let newMode = $state<BoundaryMode>("follow");
  /** Voices whose simulation note this reader has now seen (CONV-34: shown the first time). */
  let noticeShown = $state<string | null>(null);
  let conversations = $state<Conversation[]>([]);
  let transcript = $state<Transcript | null>(null);
  let laterShown = $state(false);
  let draft = $state("");
  let busy = $state(false);
  let streamingId = $state<string | null>(null);
  /** Stop was pressed: it is sent as soon as the server has said which reply it is writing. */
  let stopping = $state(false);
  /** The server has named the reply being written. */
  let started = false;
  let error = $state("");
  let announcement = $state("");
  let peek = $state<Citation | null>(null);
  let confirm = $state<"whole" | "later" | "delete" | null>(null);
  let deleting = $state<Conversation | null>(null);
  let renaming = $state<string | null>(null);
  let renameText = $state("");
  let dismissedBanner = $state(false);
  let turnList = $state<HTMLOListElement | undefined>();
  let confirmDialog = $state<HTMLDialogElement | undefined>();
  let peekDialog = $state<HTMLDialogElement | undefined>();

  const voice = $derived(voices.find((v) => v.id === voiceId) ?? null);
  const conv = $derived(transcript?.conversation ?? null);
  /** Who the reader is talking with: the open conversation's own voice, or the one picked for a new one. */
  const speaker = $derived.by(
    (): Pick<Speaker, "displayName" | "stances" | "outsideStances" | "translators" | "realPersonLabel"> | null =>
      transcript ? (transcript.voices[0] ?? null) : voice,
  );
  const byAuthor = $derived((conv?.participants[0]?.identity.kind ?? voice?.identityKind) === "author");
  const quick = $derived(
    [
      { stance: "steelman", label: messages.convStrongest, ask: messages.convStrongestAsk },
      { stance: "sparring", label: messages.convChallenge, ask: messages.convChallengeAsk },
    ].filter((q) => (transcript ? !away && !!speaker?.stances.includes(q.stance) : !!voiceFor(q.stance))),
  );
  const shownHeader = $derived(transcript?.header ?? header);
  /** The open conversation's voice may not speak now: not met at the reader's place, or switched off. */
  const away = $derived(!!transcript && !speaker?.displayName);
  /** Said before anything is sent: the way of talking, or a one-press ask on a passage, may go past the book. */
  const mayGoOutside = $derived(
    !away &&
      (!!speaker?.outsideStances.includes(stance) ||
        (!!selection &&
          quick.some((q) => (transcript ? speaker : voiceFor(q.stance))?.outsideStances.includes(q.stance)))),
  );
  const speakerName = $derived(
    transcript
      ? (speaker?.displayName ?? transcript.voices[0]?.recordedName ?? messages.convVoiceOff)
      : messages.convTitle,
  );
  /** The listed voice in play: the open conversation's, or the one picked for a new one. */
  const active = $derived(transcript ? (voices.find((v) => v.id === transcript?.voices[0]?.voiceId) ?? null) : voice);
  /** A model may remember this book (FIC-9): shown until the reader leaves, and only ever once. */
  let memoryNotice = $state(false);

  let wasOpen = false;
  $effect(() => {
    if (open === wasOpen) return;
    wasOpen = open;
    if (!open) return;
    // Opened again: the reader may have met someone, or gone back, since (CONV-7).
    const same = leftToPassage;
    leftToPassage = false;
    if (loaded) void untrack(() => (same ? refresh() : comeBack()));
    else void untrack(() => load());
  });
  let wentBack = 0;
  $effect(() => {
    if (turnedBack === wentBack) return;
    wentBack = turnedBack;
    // Consent to show later turns was for the place the reader has left (CONV-31).
    laterShown = false;
    untrack(() => {
      // Nothing can be reloaded over an answer being written, so everything folds away until it ends: the
      // reload then says what belongs here.
      if (busy) for (const t of transcript?.turns ?? []) t.collapsed = true;
      if (open && loaded) void refresh();
    });
  });
  $effect(() => {
    // Wait for the voices and the last conversation, so opening it cannot replace the new one.
    if (open && begin && ready) untrack(() => void beginWith(begin));
  });
  $effect(() => {
    // One reply at a time here: an explanation asked for while another is written waits for it.
    if (open && explain && ready && !busy) untrack(() => void explainNow(explain));
  });
  let lastSelection: typeof selection = null;
  $effect(() => {
    // One chosen while an answer is being written is dealt with once it has finished.
    if (busy || !ready || selection === lastSelection) return;
    lastSelection = selection;
    // A passage to ask about belongs in a conversation, not among the explanations.
    if (selection) untrack(() => void leaveExplanations());
  });
  $effect(() => {
    // Another voice may not talk the way the last one did.
    if (!transcript && voice && !voice.stances.includes(stance)) stance = voice.defaultStance;
  });
  $effect(() => {
    if (confirm && confirmDialog && !confirmDialog.open) confirmDialog.showModal();
  });
  $effect(() => {
    if (peek && peekDialog && !peekDialog.open) peekDialog.showModal();
  });

  async function load(): Promise<void> {
    loaded = true;
    await Promise.all([refreshVoices(), refreshList()]);
    if (!begin && !explain) await openLatest();
    ready = true;
  }

  /** The latest conversation, never the explanations: a word looked up does not take a talk's place. */
  async function openLatest(): Promise<void> {
    const latest = conversations.find((c) => c.purpose === "chat");
    if (latest) await openConversation(latest.id);
  }

  /** The reader went from here to a passage: what was open is what they come back to. */
  let leftToPassage = false;
  async function comeBack(): Promise<void> {
    if (!explain && (await leaveExplanations())) return;
    await refresh();
  }

  /** From the explanations to the latest conversation, or a new one; false when something else was open. */
  async function leaveExplanations(): Promise<boolean> {
    if (busy || conv?.purpose !== "explain") return false;
    startNew();
    const run = opening;
    await refreshList();
    // Something else may have been opened meanwhile: a card's conversation, or an explanation.
    if (run === opening && !begin && !explain) await openLatest();
    return true;
  }

  /** Explains the words in one press: the question is the words themselves, and the server writes it. */
  async function explainNow(what: NonNullable<typeof explain>): Promise<void> {
    /** The request is over: asked, refused, or left for something else the reader opened. */
    const over = (): void => {
      if (explain === what) onexplaining?.();
    };
    const run = ++opening;
    view = "chat";
    error = "";
    transcript = null;
    laterShown = false;
    const c = await api.explanations(bookId, visible());
    if (run !== opening) return over();
    // The panel was closed, or other words were chosen since: only the latest request still wanted is sent.
    if (explain !== what) return;
    if (!c.ok) {
      error = problemMessage(c.problem);
      return over();
    }
    await openConversation(c.data.conversation.id);
    // The transcript could not be had, or the reader opened another conversation.
    if (conv?.id !== c.data.conversation.id) return over();
    if (explain !== what) return;
    // An earlier explanation is still being written (the page was reloaded, or another device asked): this one
    // stays asked for, and comes when that has finished.
    if (busy) return;
    over();
    const range = { bookId, start: what.range.start, end: what.range.end };
    const reader = optimistic("reader", "", {
      explain: true,
      stance: "tutor",
      selection: { bookId, range: what.range, exact: what.text, orphaned: false },
    });
    await deliver(reader, "tutor", { explain: true, selection: range });
  }

  /** Only the latest answer counts: one from a page already left must not land over a newer one (B5). */
  let voicesRun = 0;
  let listRun = 0;
  async function refreshVoices(): Promise<void> {
    const run = ++voicesRun;
    const v = await api.voices(bookId, newMode, visible());
    if (run !== voicesRun) return;
    if (!v.ok) {
      error = problemMessage(v.problem);
      return;
    }
    voices = v.data.voices;
    header = v.data.header;
    if (!voices.some((x) => x.id === voiceId)) pick((voices.find((x) => x.available) ?? voices[0])?.id ?? "");
    if (v.data.memoryNotice) {
      memoryNotice = true;
      void api.noticeSeen(v.data.memoryNotice.id);
    }
  }

  /**
   * Everything here again for where the reader is now: who can be talked to, the open conversation and the
   * list, each of which can hold something from later in the book (B5). A reply being written ends with the
   * same reload.
   */
  async function refresh(): Promise<void> {
    await Promise.all([refreshVoices(), refreshList(), ...(busy ? [] : [reload()])]);
  }

  /** Choose the voice for a new conversation, with its own way of talking. */
  function pick(id: string): void {
    voiceId = id;
    stance = voices.find((v) => v.id === id)?.defaultStance ?? "conversation";
  }

  /** From a card elsewhere in the reader: a new conversation, ready to send. */
  async function beginWith(b: { voiceId: string | null; draft: string }): Promise<void> {
    onbegun();
    if (busy) return;
    opening++;
    transcript = null;
    laterShown = false;
    newMode = "follow";
    view = "chat";
    error = "";
    draft = b.draft;
    // The card may name someone met since the voices were last listed.
    await refreshVoices();
    pick((voices.find((v) => v.id === b.voiceId) ?? voices.find((v) => v.identityKind === "book"))?.id ?? "");
  }

  async function refreshList(): Promise<void> {
    const run = ++listRun;
    const l = await api.list(bookId, visible());
    if (l.ok && run === listRun) conversations = l.data.items;
  }

  let opening = 0;
  async function openConversation(id: string, stay = false): Promise<void> {
    const run = ++opening;
    // Consent to show later turns is for one conversation at one place in the book (CONV-31).
    if (conv?.id !== id) laterShown = false;
    const t = await api.transcript(id, visible(), laterShown);
    // Another was asked for since, or this conversation closed: this one is for a place already left.
    if (run !== opening) return;
    if (!t.ok) {
      // One already open and not to be had again here is not left on screen as it was (B12).
      if (conv?.id === id) transcript = null;
      error = problemMessage(t.problem);
      return;
    }
    transcript = t.data;
    stance = t.data.voices[0]?.stance ?? stance;
    dismissedBanner = false;
    if (!stay) view = "chat";
    error = "";
    if (t.data.active && t.data.active !== streamingId) void follow(t.data.active);
  }

  /** Follows a reply still being written, from its first event, as when it was asked (CONV-16). */
  async function follow(turnId: string): Promise<void> {
    if (!transcript || busy) return;
    const reply = transcript.turns.find((x) => x.id === turnId);
    if (!reply) return;
    const id = transcript.conversation.id;
    reply.text = "";
    reply.citations = [];
    reply.labels = [];
    streamingId = turnId;
    await run(resumePath(id, turnId, 0), undefined, { reader: null, reply }, "GET");
  }

  async function reload(): Promise<void> {
    if (conv) await openConversation(conv.id, true);
  }

  function startNew(): void {
    opening++;
    transcript = null;
    laterShown = false;
    newMode = "follow";
    stance = voice?.defaultStance ?? "conversation";
    view = "chat";
    error = "";
    void refreshVoices();
  }

  /** The voice that can take a stance for a new conversation: the one picked, else the first that offers it. */
  function voiceFor(s: string): Voice | undefined {
    return [voice, ...voices].find((v) => v?.available && v.stances.includes(s)) ?? undefined;
  }

  /** "Strongest case" and "Challenge" on a passage: the question and the way of talking in one press. */
  async function askAs(s: string, text: string): Promise<void> {
    if (busy) return;
    if (!transcript) voiceId = voiceFor(s)?.id ?? voiceId;
    const before = draft;
    stance = s;
    draft = text;
    await send();
    if (!draft) draft = before;
  }

  /** The turn being written, kept up to date from the stream until the stored transcript replaces it. */
  function live(): Turn | null {
    return transcript?.turns.find((t) => t.id === streamingId) ?? null;
  }

  function onEvent(e: StreamEvent, pending: { reader: Turn; reply: Turn }): void {
    if (!transcript) return;
    const d = e.data;
    const reply = (): Turn => {
      const t = transcript!.turns.find((x) => x.id === pending.reply.id || x.id === streamingId);
      return t ?? pending.reply;
    };
    switch (e.event) {
      case "boundary":
        transcript.header = d["header"] as Header;
        if (typeof d["readerTurnId"] === "string") pending.reader.id = d["readerTurnId"];
        break;
      case "voice":
        if (d["phase"] === "start" && typeof d["turnId"] === "string") {
          const r = reply();
          r.id = d["turnId"];
          streamingId = r.id;
          started = true;
          if (stopping) void sendStop();
          if (typeof d["stance"] === "string") r.stance = d["stance"];
        }
        break;
      case "text":
        reply().text = (reply().text ?? "") + String(d["text"] ?? "");
        reply().rewriting = false;
        break;
      case "citation":
        reply().citations = [...reply().citations, d as unknown as Citation];
        break;
      case "label": {
        const l = d as unknown as Label & { participantId?: string; turnId?: string };
        const label: Label = { kind: l.kind, from: l.from, to: l.to };
        if (l.handle !== undefined) label.handle = l.handle;
        if (l.date !== undefined) label.date = l.date;
        reply().labels = [...reply().labels, label];
        break;
      }
      case "reset":
        // A check took the answer back to write it again: say so, rather than let it simply vanish.
        if (d["reason"] !== "replay" && reply().text) reply().rewriting = true;
        reply().text = "";
        reply().citations = [];
        reply().labels = [];
        break;
      case "safety": {
        const t = reply();
        t.safety = {
          kind: String(d["kind"]),
          message: String(d["message"] ?? ""),
          resources: String(d["resources"] ?? ""),
          reason: String(d["reason"] ?? ""),
        };
        if (d["kind"] === "crisis") t.author = "lore";
        break;
      }
      case "error":
        reply().error = { code: String(d["code"]), message: String(d["message"] ?? ""), retry: d["retry"] === true };
        break;
    }
  }

  async function run(
    path: string,
    body: unknown,
    pending: { reader: Turn | null; reply: Turn },
    method: "GET" | "POST" = "POST",
  ): Promise<void> {
    busy = true;
    stopping = false;
    started = false;
    error = "";
    const id = transcript?.conversation.id ?? "";
    const r = await streamTurn(
      path,
      body,
      (e) => onEvent(e, { reader: pending.reader ?? pending.reply, reply: pending.reply }),
      { method, resume: (turnId, after) => resumePath(id, turnId, after) },
    );
    busy = false;
    const done = live() ?? pending.reply;
    streamingId = null;
    if (!r.ok) {
      error = problemMessage(r.problem);
      // Nothing was stored: take the optimistic turns away and give the words back.
      if (transcript) transcript.turns = transcript.turns.filter((t) => t !== pending.reader && t !== pending.reply);
      if (pending.reader && !pending.reader.explain) {
        draft = pending.reader.text ?? "";
        const s = pending.reader.selection;
        if (s?.range) onselectionkept({ range: s.range, text: s.exact });
      }
      return;
    }
    // Announced once, and only when the reply has really ended (WEB-28); a lost stream says so.
    if (!r.data.ended) error = messages.convStreamLost;
    announcement =
      !r.data.ended || done.status === "failed" || done.error
        ? messages.convReplyFailed
        : messages.convReplyDone(speakerName);
    await reload();
    await refreshList();
  }

  /**
   * Brings the latest question to the top of the panel, so its answer shows under it and not behind the
   * message box. Once the answer is there it does so again, unless the reader has scrolled since (`from`).
   */
  async function showLatest(from: number | null): Promise<number | null> {
    await tick();
    const row = [...(turnList?.querySelectorAll<HTMLElement>(".turn.reader") ?? [])].at(-1);
    let panel = row?.parentElement ?? null;
    while (panel && getComputedStyle(panel).overflowY !== "auto") panel = panel.parentElement;
    if (!row || !panel) return null;
    if (from === null || Math.abs(panel.scrollTop - from) < 2)
      panel.scrollTop += row.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    return panel.scrollTop;
  }

  function optimistic(author: Turn["author"], text: string, extra: Partial<Turn> = {}): Turn {
    return {
      id: newId("local"),
      author,
      participantId: null,
      replyTo: null,
      variantIndex: 0,
      selected: true,
      status: author === "reader" ? "complete" : "streaming",
      stance,
      explain: false,
      unitFocus: null,
      collapsed: false,
      text,
      selection: null,
      citations: [],
      labels: [],
      boundaryMode: "follow",
      simulationLabel: author === "voice" ? messages.convSimulation : null,
      createdAt: new Date().toISOString(),
      ...extra,
    };
  }

  async function send(): Promise<void> {
    const text = draft.trim();
    if (!text || busy) return;
    if (!transcript) {
      if (!voice) return;
      const c = await api.create(bookId, voice.id, stance, newMode, visible());
      if (!c.ok) {
        error = problemMessage(c.problem);
        return;
      }
      const p = c.data.conversation.participants[0]!;
      const { displayName, stances, outsideStances, translators, realPersonLabel } = voice;
      transcript = {
        conversation: c.data.conversation,
        header: c.data.header,
        voices: [
          {
            participantId: p.id,
            voiceId: p.voiceId,
            stance,
            displayName,
            stances,
            outsideStances,
            translators,
            realPersonLabel,
          },
        ],
        turns: [],
        banners: [],
        active: null,
      };
    }
    const sel = selection;
    const about = unit;
    const only = onlyUnit;
    const reader = optimistic("reader", text, {
      ...(sel ? { selection: { bookId, range: sel.range, exact: sel.text, orphaned: false } } : {}),
      ...(about
        ? { unitFocus: { bookId, only, unit: { id: about.id, kind: "part", label: null, title: about.name } } }
        : {}),
    });
    draft = "";
    if (sel) onselectionused();
    await deliver(reader, stance, {
      text,
      stance,
      ...(about ? { unitFocus: { bookId, unitId: about.id, only } } : {}),
      ...(sel ? { selection: { bookId, start: sel.range.start, end: sel.range.end } } : {}),
    });
  }

  /** Sends one turn into the open conversation and follows its reply. */
  async function deliver(reader: Turn, as: string, body: Record<string, unknown>): Promise<void> {
    if (!transcript) return;
    const reply = optimistic("voice", "", { stance: as });
    transcript.turns = [...transcript.turns, reader, reply];
    streamingId = reply.id;
    busy = true;
    const placed = await showLatest(null);
    const v = visible();
    await run(
      turnPath(transcript.conversation.id),
      { clientTurnId: newId("t"), ...body, ...(textOnly ? { textOnly } : {}), ...(v ? { position: v } : {}) },
      { reader, reply },
    );
    await showLatest(placed);
  }

  async function regenerate(t: Turn): Promise<void> {
    if (!transcript || busy) return;
    const reply = optimistic("voice", "", { replyTo: t.replyTo, variantIndex: t.variantIndex + 1, stance: t.stance });
    transcript.turns = [
      ...transcript.turns.map((x) => (x.replyTo === t.replyTo ? { ...x, selected: false } : x)),
      reply,
    ];
    streamingId = reply.id;
    const v = visible();
    await run(regeneratePath(transcript.conversation.id, t.id), v ? { position: v } : {}, { reader: null, reply });
  }

  /** Continues an answer that was cut off (CONV-46): the same reply grows. */
  async function continueReply(t: Turn): Promise<void> {
    if (!transcript || busy) return;
    t.status = "streaming";
    streamingId = t.id;
    const v = visible();
    await run(continuePath(transcript.conversation.id, t.id), v ? { position: v } : {}, { reader: null, reply: t });
  }

  async function stop(): Promise<void> {
    if (stopping) return;
    stopping = true;
    if (started) await sendStop();
  }

  async function sendStop(): Promise<void> {
    const id = streamingId;
    if (!conv || !id) return;
    const r = await api.stop(conv.id, id);
    if (r.ok && r.data.stopped) return;
    // Not stopped: it had just ended, which shows in a moment, or it is still being written.
    await new Promise((done) => setTimeout(done, 1000));
    if (!busy || streamingId !== id) return;
    stopping = false;
    error = messages.convStopFailed;
  }

  async function selectVariant(t: Turn): Promise<void> {
    if (!conv) return;
    const r = await api.select(conv.id, t.id);
    if (!r.ok) error = problemMessage(r.problem);
    await reload();
  }

  async function deleteExchange(readerTurn: Turn): Promise<void> {
    if (!conv) return;
    const r = await api.deleteExchange(conv.id, readerTurn.id);
    if (!r.ok) error = problemMessage(r.problem);
    await reload();
  }

  async function setMode(mode: BoundaryMode, confirmed = false): Promise<void> {
    const allowed = shownHeader?.overrides.find((o) => o.mode === mode);
    if (allowed?.confirm && !confirmed) {
      pendingMode = mode;
      confirm = "whole";
      return;
    }
    laterShown = false;
    if (!conv) {
      newMode = mode;
      await refreshVoices();
      return;
    }
    const r = await api.update(conv.id, conv.revision, { boundaryMode: mode }, visible());
    if (!r.ok) error = problemMessage(r.problem);
    await reload();
  }
  let pendingMode: BoundaryMode = "whole";

  /** The note was shown: it stays for this visit and is not shown again for this voice (CONV-34). */
  function seen(v: Voice): void {
    if (v.noticeSeen) return;
    v.noticeSeen = true;
    noticeShown = v.id;
    void api.noticeSeen(v.id);
  }

  async function rename(c: Conversation): Promise<void> {
    const title = renameText.trim();
    if (!title) return;
    const r = await api.update(c.id, c.revision, { title }, visible());
    if (!r.ok) error = problemMessage(r.problem);
    renaming = null;
    await refreshList();
    if (conv?.id === c.id) await reload();
  }

  async function remove(c: Conversation): Promise<void> {
    const r = await api.remove(c.id);
    if (!r.ok) error = problemMessage(r.problem);
    if (conv?.id === c.id) transcript = null;
    await refreshList();
  }

  async function confirmed(): Promise<void> {
    const what = confirm;
    confirm = null;
    confirmDialog?.close();
    if (what === "whole") await setMode(pendingMode, true);
    if (what === "later") {
      laterShown = true;
      await reload();
    }
    if (what === "delete" && deleting) await remove(deleting);
    deleting = null;
  }

  /** Turns in order, with runs of collapsed turns folded into one row (WEB-31). */
  type Row = { kind: "turn"; turn: Turn; variants: Turn[] } | { kind: "later"; count: number };
  const rows = $derived.by((): Row[] => {
    const out: Row[] = [];
    const turns = transcript?.turns ?? [];
    for (const t of turns) {
      if (t.author !== "reader" && !t.selected) continue;
      if (t.collapsed && !laterShown) {
        const last = out.at(-1);
        if (last?.kind === "later") last.count++;
        else out.push({ kind: "later", count: 1 });
        continue;
      }
      const variants =
        t.author === "voice" && t.replyTo ? turns.filter((x) => x.replyTo === t.replyTo && x.author === "voice") : [];
      out.push({ kind: "turn", turn: t, variants });
    }
    return out;
  });
  const latestReader = $derived([...(transcript?.turns ?? [])].reverse().find((t) => t.author === "reader") ?? null);
  const latestReply = $derived(
    [...(transcript?.turns ?? [])]
      .reverse()
      .find((t) => t.author === "voice" && t.selected && t.replyTo === latestReader?.id) ?? null,
  );

  /** An explanation that was refused leaves its conversation empty: nothing to open, so it is not listed. */
  const listed = $derived(
    conversations.filter((c) => c.purpose === "chat" || c.preview?.later || c.preview?.text != null),
  );
  const titleOf = (c: Conversation): string =>
    c.title || (c.purpose === "explain" ? messages.convExplanations : messages.convUntitled);

  function cite(t: Turn, handle: number): Citation | undefined {
    return t.citations.find((c) => c.handle === handle);
  }

  const unitTitle = (u: { kind: string; label: string | null; title: string | null }): string =>
    messages.unitName(u.kind, u.label, u.title);
  /** A way of talking that must be named on an answer and in the header (PHIL-8). */
  const stanceLabel = (s: string | null | undefined): string =>
    s && s !== "conversation" ? (messages.convStances[s] ?? s) : "";
  const stanceHint = $derived((byAuthor && messages.convStanceHintAuthor[stance]) || messages.convStanceHint[stance]);

  function labelTitle(p: Extract<Piece, { kind: "span" }>): string {
    if (p.label.kind === "paraphrase") return messages.convParaphrase;
    if (p.label.kind === "outside-knowledge") return messages.convOutside(p.label.date);
    if (p.label.kind === "quotation-verified") return messages.convVerified;
    return "";
  }

  function keydown(e: KeyboardEvent): void {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    }
  }
</script>

{#snippet inline(nodes: import("#lib/markdown.ts").Inline[])}
  {#each nodes as n, i (i)}
    {#if n.kind === "text"}{n.text}{:else if n.kind === "em"}<em>{@render inline(n.children)}</em>{:else}<strong>
        {@render inline(n.children)}
      </strong>{/if}
  {/each}
{/snippet}

{#snippet pieces(t: Turn, list: Piece[])}
  {#each list as p, i (i)}
    {#if p.kind === "text"}{@render inline(p.inline)}{:else if p.kind === "cite"}{@const c = cite(
        t,
        p.handle,
      )}{#if c}<button
          type="button"
          class="cite"
          class:ahead={c.labels.includes("ahead")}
          aria-label={c.unit
            ? messages.convCiteUnitLabel(p.handle, unitTitle(c.unit))
            : messages.convCiteLabel(p.handle)}
          onclick={() => (peek = c)}
        >
          {p.handle}
        </button>{/if}{:else}<span class="label {p.label.kind}" title={labelTitle(p)}>
        {@render pieces(t, p.children)}{#if p.label.kind !== "quotation-verified"}<span class="sr">
            {messages.convLabelNote(labelTitle(p))}
          </span>{/if}
      </span>{/if}
  {/each}
{/snippet}

<div class="conversation">
  {#if view === "list"}
    <div class="bar">
      <button type="button" onclick={() => (view = "chat")}>{messages.convBack}</button>
      <button type="button" onclick={startNew}>{messages.convNew}</button>
    </div>
    {#if listed.length === 0}
      <p class="muted">{messages.convEmptyList}</p>
    {:else}
      <ul class="list">
        {#each listed as c (c.id)}
          <li>
            {#if renaming === c.id}
              <form
                onsubmit={(e) => {
                  e.preventDefault();
                  void rename(c);
                }}
              >
                <label>
                  <span class="sr">{messages.convRenameLabel}</span>
                  <input type="text" maxlength="200" bind:value={renameText} />
                </label>
                <button type="submit">{messages.convSave}</button>
                <button type="button" onclick={() => (renaming = null)}>{messages.convCancel}</button>
              </form>
            {:else}
              <button type="button" class="open" onclick={() => void openConversation(c.id)}>
                <span class="name">{titleOf(c)}</span>
                <span class="preview" {...c.preview?.later ? {} : textLang}>
                  {c.preview?.later ? messages.convPreviewLater : (c.preview?.text ?? "")}
                </span>
              </button>
              <div class="actions">
                <button
                  type="button"
                  onclick={() => {
                    renaming = c.id;
                    renameText = c.title || (c.purpose === "explain" ? messages.convExplanations : "");
                  }}
                >
                  {messages.convRename}
                </button>
                <a href={api.exportUrl(c.id, "markdown")} download>{messages.convExportMarkdown}</a>
                <a href={api.exportUrl(c.id, "json")} download>{messages.convExportJson}</a>
                <button
                  type="button"
                  class="danger"
                  onclick={() => {
                    deleting = c;
                    confirm = "delete";
                  }}
                >
                  {messages.convDelete}
                </button>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {:else}
    <div class="head">
      <p class="sim">{messages.convSimulation}</p>
      {#if transcript && speaker?.displayName}
        <p class="speaker">
          <span translate="no">{speaker.displayName}</span>
          {#if stanceLabel(stance)}<span class="stance">{stanceLabel(stance)}</span>{/if}
        </p>
      {/if}
      {#if speaker?.realPersonLabel}<p class="muted">{speaker.realPersonLabel}</p>{/if}
      {#if speaker?.translators.length}<p class="muted">{messages.convTranslator(speaker.translators)}</p>{/if}
      {#if shownHeader}
        <p class="where">{shownHeader.books.map((b) => b.label).join(" · ")}</p>
        {#if shownHeader.books.some((b) => b.pageUsableTo)}<p class="muted">{messages.convPageClipped}</p>{/if}
        <label class="mode">
          <span>{messages.convMode}</span>
          <select
            value={shownHeader.mode}
            onchange={(e) => void setMode((e.currentTarget as HTMLSelectElement).value as BoundaryMode)}
          >
            {#each shownHeader.overrides as o (o.mode)}
              <option value={o.mode}>{messages.convModes[o.mode] ?? o.mode}</option>
            {/each}
          </select>
        </label>
      {/if}
      <div class="bar">
        <button type="button" onclick={() => void refreshList().then(() => (view = "list"))}>
          {messages.convList}
        </button>
        {#if transcript}<button type="button" onclick={startNew}>{messages.convNew}</button>{/if}
      </div>
    </div>

    {#if memoryNotice}<p class="note" role="note">{messages.convMemoryNote}</p>{/if}
    <details class="help">
      <summary>{messages.convHelp}</summary>
      {#each messages.convHelpText as p, i (i)}<p>{p}</p>{/each}
    </details>

    {#if !transcript}
      {#if voices.length > 0}
        <div class="picker">
          {#if voices.length > 1}
            <label>
              <span>{messages.convVoice}</span>
              <select value={voiceId} onchange={(e) => pick(e.currentTarget.value)}>
                {#each voices as v (v.id)}
                  <option value={v.id}>
                    {v.identityKind === "book" ? messages.convVoiceBook(v.displayName) : v.displayName}
                  </option>
                {/each}
              </select>
            </label>
          {/if}
          {#if voice?.identityKind === "character"}<p class="muted">{messages.convCharacterNote}</p>{/if}
        </div>
        {#if voice && (!voice.noticeSeen || noticeShown === voice.id)}
          <p class="note" {@attach () => void seen(voice)}>{messages.convSimulationNote}</p>
        {/if}
        {#if voice?.unavailableReason === "no-provider"}<p class="warn" role="status">{messages.convNoProvider}</p>{/if}
        {#if voice?.unavailableReason === "not-searchable"}
          <p class="warn" role="status">{messages.convNotSearchable}</p>
        {:else if voice?.degraded.includes("lexical-only")}<p class="muted">{messages.convLexical}</p>{/if}
        {#if voice?.degraded.includes("passages-only")}<p class="muted">{messages.convPassagesOnly}</p>{/if}
      {/if}
    {:else}
      {#if active && (!active.noticeSeen || noticeShown === active.id)}
        <p class="note" {@attach () => void seen(active)}>{messages.convSimulationNote}</p>
      {/if}
      {#if away}
        <div class="note" role="status">
          <p>{messages.convVoiceGone}</p>
          <button type="button" onclick={() => void beginWith({ voiceId: null, draft: "" })}>
            {messages.convAskBook}
          </button>
        </div>
      {/if}
      {#if transcript.banners.length && !dismissedBanner}
        {#each transcript.banners as b, i (i)}
          {#if b.kind === "gone-back"}
            <div class="banner" role="status">
              <p>{messages.convGoneBack(b.label, b.hidden ?? 0)}</p>
              <button type="button" onclick={() => (dismissedBanner = true)}>{messages.convContinueHere}</button>
              {#if shownHeader?.overrides.some((o) => o.mode === "furthest")}
                <button type="button" onclick={() => void setMode("furthest")}>{messages.convUseFurthest}</button>
              {/if}
            </div>
          {/if}
        {/each}
      {/if}
      <ol class="turns" bind:this={turnList}>
        {#each rows as row, i (row.kind === "turn" ? row.turn.id : `later-${i}`)}
          {#if row.kind === "later"}
            <li class="later">
              <span>{messages.convLater(row.count)}</span>
              <button type="button" onclick={() => (confirm = "later")}>{messages.convLaterShow}</button>
            </li>
          {:else}
            {@const t = row.turn}
            <li class="turn {t.author}" class:collapsed={t.collapsed}>
              <p class="who">
                {t.author === "reader" ? messages.convYou : t.author === "lore" ? messages.convLore : speakerName}
                {#if t.author === "voice"}<span class="sim-tag">{messages.convSimulation}</span>{/if}
                {#if t.author === "voice" && stanceLabel(t.stance)}
                  <span class="stance">{stanceLabel(t.stance)}</span>
                {/if}
                {#if t.author === "voice" && !byAuthor && speaker?.realPersonLabel}
                  <span class="portrayal">{speaker.realPersonLabel}</span>
                {/if}
              </p>
              {#if t.unitFocus?.unit}
                <p class="muted" {...textLang}>
                  {t.unitFocus.only
                    ? messages.convAboutOnlyUnit(unitTitle(t.unitFocus.unit))
                    : messages.convAboutUnit(unitTitle(t.unitFocus.unit))}
                </p>
              {/if}
              {#if t.selection && !(t.explain && t.text)}
                <blockquote class="quote" {...textLang} aria-label={messages.convAboutPassage}>
                  {t.selection.exact}
                </blockquote>
              {/if}
              {#if t.safety && t.safety.kind === "crisis"}
                <div class="safety">
                  <p class="from">{messages.convCrisisFrom}</p>
                  <p>{t.text || t.safety.message}</p>
                </div>
              {:else if t.status === "withheld" || t.safety?.kind === "withheld"}
                <p class="safety">
                  {(t.withheldReason ?? t.safety?.reason) === "ungrounded"
                    ? messages.convUngrounded
                    : messages.convWithheld}
                </p>
              {:else if t.text}
                <div class="text" {...t.author === "voice" ? textLang : {}}>
                  {#each layout(t.text, t.labels) as para, j (j)}<p>{@render pieces(t, para)}</p>{/each}
                </div>
              {:else if t.id === streamingId}
                <p class="muted" role="status">{t.rewriting ? messages.convRewriting : messages.convThinking}</p>
              {/if}
              {#if t.author === "voice" && messages.convStatus[t.status]}
                <p class="status">{messages.convStatus[t.status]}</p>
              {/if}
              {#if t.author === "voice" && !busy && row.variants.length > 1}
                {@const k = row.variants.findIndex((x) => x.id === t.id)}
                <div class="variants">
                  <button
                    type="button"
                    disabled={k <= 0}
                    aria-label={messages.convPrevVariant}
                    onclick={() => void selectVariant(row.variants[k - 1]!)}
                  >
                    {messages.convPrevIcon}
                  </button>
                  <span>{messages.convVariant(k + 1, row.variants.length)}</span>
                  <button
                    type="button"
                    disabled={k >= row.variants.length - 1}
                    aria-label={messages.convNextVariant}
                    onclick={() => void selectVariant(row.variants[k + 1]!)}
                  >
                    {messages.convNextIcon}
                  </button>
                </div>
              {/if}
              {#if t === latestReply && !busy && !t.collapsed}
                <div class="turn-actions">
                  {#if t.status === "truncated" && t.text}
                    <button type="button" onclick={() => void continueReply(t)}>{messages.convContinue}</button>
                  {/if}
                  <button type="button" onclick={() => void regenerate(t)}>
                    {t.status === "complete" || t.status === "truncated" ? messages.convAnother : messages.convRetry}
                  </button>
                  {#if latestReader}
                    <button type="button" onclick={() => void deleteExchange(latestReader)}>
                      {messages.convDeleteExchange}
                    </button>
                  {/if}
                </div>
              {/if}
            </li>
          {/if}
        {/each}
      </ol>
    {/if}

    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if explain && busy}<p class="muted" role="status">{messages.convExplainWait}</p>{/if}

    <form
      class="composer"
      onsubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {#if selection}
        <div class="attached">
          <blockquote class="quote" {...textLang}>{selection.text}</blockquote>
          <button type="button" aria-label={messages.convCancel} onclick={onselectionused}>
            {messages.convRemoveIcon}
          </button>
        </div>
        {#if quick.length && !busy}
          <div class="bar">
            {#each quick as q (q.stance)}
              <button type="button" onclick={() => void askAs(q.stance, q.ask)}>{q.label}</button>
            {/each}
          </div>
        {/if}
      {/if}
      {#if unit}
        <div class="attached">
          <div class="about">
            <span {...textLang}>{messages.convAboutUnit(unit.name)}</span>
            <label class="only">
              <input type="checkbox" bind:checked={onlyUnit} />
              {messages.convOnlyUnit}
            </label>
          </div>
          <button type="button" aria-label={messages.convRemoveUnit} onclick={() => onunitdone?.()}>
            {messages.convRemoveIcon}
          </button>
        </div>
      {/if}
      {#if speaker && speaker.stances.length > 1}
        <div class="picker">
          <label>
            <span>{messages.convStance}</span>
            <select bind:value={stance} disabled={busy}>
              {#each speaker.stances as s (s)}<option value={s}>{messages.convStances[s] ?? s}</option>{/each}
            </select>
          </label>
          {#if stanceHint}<p class="muted hint">{stanceHint}</p>{/if}
        </div>
      {/if}
      {#if mayGoOutside}
        <div class="outside">
          <p class="muted hint">
            {textOnly
              ? messages.convOutsideOff
              : conv?.purpose === "explain"
                ? messages.convOutsideExplain
                : messages.convOutsideOn}
          </p>
          <label class="only">
            <input type="checkbox" bind:checked={textOnly} disabled={busy} />
            {messages.convTextOnly}
          </label>
        </div>
      {/if}
      <label>
        <span class="sr">{messages.convMessageLabel}</span>
        <textarea
          rows="3"
          maxlength="4000"
          placeholder={messages.convPlaceholder}
          bind:value={draft}
          onkeydown={keydown}></textarea>
      </label>
      {#if busy}
        <button type="button" disabled={stopping} onclick={() => void stop()}>
          {stopping ? messages.convStopping : messages.convStop}
        </button>
      {:else}
        <button type="submit" class="primary" disabled={!draft.trim() || (transcript ? away : !voice?.available)}>
          {messages.convSend}
        </button>
      {/if}
    </form>
  {/if}
  <div class="sr" aria-live="polite">{announcement}</div>
</div>

<dialog
  bind:this={confirmDialog}
  class="confirm"
  aria-labelledby="conv-confirm"
  onclose={() => {
    confirm = null;
    deleting = null;
  }}
>
  <p id="conv-confirm">
    {confirm === "whole"
      ? messages.convWholeConfirm
      : confirm === "later"
        ? messages.convLaterWarn
        : messages.convDeleteConfirm}
  </p>
  <div class="actions">
    <button type="button" class="primary" onclick={() => void confirmed()}>
      {confirm === "whole" ? messages.convWholeYes : confirm === "later" ? messages.convLaterYes : messages.convDelete}
    </button>
    <button type="button" onclick={() => confirmDialog?.close()}>{messages.convCancel}</button>
  </div>
</dialog>

<dialog bind:this={peekDialog} class="peek" aria-labelledby="conv-peek" onclose={() => (peek = null)}>
  {#if peek}
    <h3 id="conv-peek">{messages.convPeekTitle(peek.handle)}</h3>
    {#if peek.unit}<p class="tag" {...textLang}>{unitTitle(peek.unit)}</p>{/if}
    {#if peek.labels.includes("ahead")}<p class="tag">{messages.convAhead}</p>{/if}
    {#if peek.labels.includes("not-started")}<p class="tag">{messages.convNotStarted}</p>{/if}
    {#if peek.orphaned}<p class="muted">{messages.convOrphaned}</p>{/if}
    <blockquote class="quote" {...textLang}>{peek.text}</blockquote>
    <div class="actions">
      {#if peek.range}
        {@const range = peek.range}
        <button
          type="button"
          class="primary"
          onclick={() => {
            peekDialog?.close();
            ongo(range);
            // Beside the text the panel stays open, and nothing was left.
            leftToPassage = !open;
          }}
        >
          {messages.convGoToPassage}
        </button>
      {/if}
      <button type="button" onclick={() => peekDialog?.close()}>{messages.convClosePeek}</button>
    </div>
  {/if}
</dialog>

<style>
  .conversation {
    display: grid;
    gap: 0.75rem;
  }
  .head {
    display: grid;
    gap: 0.35rem;
    border-block-end: 1px solid var(--border);
    padding-block-end: 0.5rem;
  }
  .sim,
  .sim-tag {
    font-size: 0.75rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    margin: 0;
  }
  .sim-tag {
    margin-inline-start: 0.5rem;
  }
  .where,
  .speaker {
    margin: 0;
    font-weight: 600;
  }
  .stance {
    margin-inline-start: 0.5rem;
    padding-inline: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 1rem;
    font-size: 0.75rem;
    font-weight: 600;
    white-space: nowrap;
  }
  .hint {
    margin: 0;
  }
  .about {
    flex: 1;
    display: grid;
    gap: 0.25rem;
  }
  .only {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    font-size: 0.9rem;
  }
  .mode,
  .picker label {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    font-size: 0.9rem;
  }
  .bar,
  .actions,
  .turn-actions,
  .variants {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .picker {
    display: grid;
    gap: 0.5rem;
  }
  .help {
    font-size: 0.9rem;
    color: var(--muted);
  }
  .portrayal {
    margin-inline-start: 0.5rem;
    font-weight: 400;
  }
  .note,
  .muted {
    color: var(--muted);
    font-size: 0.9rem;
  }
  .warn,
  .error {
    color: var(--danger, var(--text));
    font-weight: 600;
  }
  .banner {
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    padding: 0.5rem 0.75rem;
    display: grid;
    gap: 0.4rem;
  }
  .banner p {
    margin: 0;
  }
  .turns,
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.9rem;
  }
  .turn .who {
    margin: 0 0 0.2rem;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--muted);
  }
  .turn.reader .text,
  .turn.reader > p:not(.who) {
    background: var(--surface-2, transparent);
  }
  .turn.collapsed {
    opacity: 0.75;
  }
  .text p {
    margin: 0 0 0.5rem;
  }
  .quote {
    margin: 0.25rem 0;
    padding-inline-start: 0.6rem;
    border-inline-start: 3px solid var(--border);
    font-style: italic;
  }
  .cite {
    font-size: 0.75em;
    vertical-align: super;
    padding: 0 0.25em;
    margin-inline: 0.1em;
    min-inline-size: 1.4em;
    border-radius: 0.3em;
  }
  .cite.ahead {
    outline: 1px dashed var(--muted);
  }
  .label.paraphrase {
    text-decoration: underline dotted;
  }
  .label.outside-knowledge {
    display: block;
    margin-block: 0.4rem;
    padding: 0.3rem 0.5rem;
    border: 1px dashed var(--border);
    border-radius: 0.4rem;
    font-size: 0.92em;
  }
  .label.outside-knowledge::before {
    content: attr(title);
    display: block;
    font-size: 0.75rem;
    color: var(--muted);
  }
  .safety {
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    padding: 0.5rem 0.75rem;
  }
  .safety .from {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--muted);
    margin: 0;
  }
  .status {
    font-size: 0.85rem;
    color: var(--muted);
    margin: 0;
  }
  .later {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    justify-content: space-between;
    border: 1px dashed var(--border);
    border-radius: 0.5rem;
    padding: 0.4rem 0.6rem;
    color: var(--muted);
  }
  .composer {
    display: grid;
    gap: 0.4rem;
    position: sticky;
    inset-block-end: 0;
    background: var(--surface, inherit);
    padding-block: 0.5rem 1rem;
  }
  .composer textarea {
    inline-size: 100%;
    box-sizing: border-box;
    font: inherit;
  }
  .attached {
    display: flex;
    gap: 0.5rem;
    align-items: start;
  }
  .attached .quote {
    flex: 1;
    max-block-size: 6rem;
    overflow: auto;
  }
  .list {
    margin-block-end: 1.5rem;
  }
  .list li {
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    padding: 0.5rem 0.6rem;
    display: grid;
    gap: 0.35rem;
  }
  .list .open {
    display: grid;
    text-align: start;
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .list .name {
    font-weight: 600;
  }
  .list .preview {
    color: var(--muted);
    font-size: 0.85rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    font-size: 0.8rem;
    font-weight: 600;
    margin: 0;
  }
  dialog.peek,
  dialog.confirm {
    max-inline-size: min(32rem, 92vw);
    border: 1px solid var(--border);
    border-radius: 0.6rem;
    background: var(--surface, Canvas);
    color: var(--text, CanvasText);
  }
  .sr {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
