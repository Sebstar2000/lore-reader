// SPDX-License-Identifier: MPL-2.0
// The engine message bridge (§6.5, ENG-4): the Engine API as JSON envelopes over a host channel, for native
// hosts (the Apple apps' WKWebView, later Android). The transport belongs to the host (apple-apps); this
// module owns the envelope, the operations and the payloads.
//
//   { v: 1, id, kind: "command" | "reply" | "event", type, payload }
//   reply payload: { ok: true, result } | { ok: false, code, message }
//
// Command payloads are the operation's arguments as a JSON array. The engine calls the host's loaders as
// commands in the reverse direction (`loadSection`, `loadAsset`). On start the engine sends a `handshake`
// command with its version and API version; the host replies with its platform and API version, and a
// major-version mismatch is refused with `unsupported` on both sides (APP-56). Either side may start first:
// the host sends a `hello` event when it connects, and an engine still waiting answers it with a new
// handshake, so a handshake sent before the host listened is not lost.
import {
  type Engine,
  ENGINE_API_VERSION,
  EngineError,
  type EngineErrorCode,
  type EngineEventName,
  type EngineEvents,
  type HostLoaders,
  type OpenOptions,
} from "./types.ts";

export const BRIDGE_VERSION = 1;

export interface Envelope {
  v: number;
  id: string;
  kind: "command" | "reply" | "event";
  type: string;
  payload: unknown;
}

type Reply = { ok: true; result: unknown } | { ok: false; code: string; message: string };

/** A host channel that carries strings both ways (WKWebView script messages, a MessagePort, a test pipe). */
export interface BridgePort {
  post(message: string): void;
  listen(handler: (message: string) => void): () => void;
}

/** Engine operations the bridge carries, in §6.1 order. */
export const BRIDGE_OPERATIONS = [
  "open",
  "close",
  "goTo",
  "next",
  "previous",
  "back",
  "forward",
  "getPosition",
  "locate",
  "rangeInfo",
  "decorate",
  "clearDecorations",
  "setSelection",
  "clearSelection",
  "setPreferences",
  "setReaderContext",
  "search",
  "cancelSearch",
  "progressModel",
  "capabilities",
  "nextDecoration",
  "readAlongLoad",
  "readAlongClock",
  "readAlongMode",
  "readAlongSpeak",
  "readAlongStop",
] as const;

export const BRIDGE_EVENTS: readonly EngineEventName[] = [
  "ready",
  "position",
  "layout",
  "selection",
  "selectionCleared",
  "tap",
  "decorationActivated",
  "noteRef",
  "linkActivated",
  "figureActivated",
  "sectionAnnounced",
  "searchHit",
  "searchDone",
  "key",
  "readAlongWord",
  "followChanged",
  "error",
];

const major = (v: unknown): string => String(v).split(".")[0] ?? "";

/** One side of the bridge: numbered commands with replies, and events. */
class Endpoint {
  private readonly port: BridgePort;
  private readonly side: string;
  private next = 1;
  private readonly pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  private readonly stop: () => void;
  onCommand: (type: string, payload: unknown) => Promise<unknown> = async () => {
    throw new EngineError("unsupported", "No commands are served here.");
  };
  onEvent: (type: string, payload: unknown) => void = () => {};

  constructor(port: BridgePort, side: string) {
    this.port = port;
    this.side = side;
    this.stop = port.listen((m) => this.receive(m));
  }

  close(): void {
    this.stop();
    for (const p of this.pending.values()) p.reject(new EngineError("unsupported", "The bridge closed."));
    this.pending.clear();
  }

  private send(e: Envelope): void {
    this.port.post(JSON.stringify(e));
  }

  command(type: string, payload: unknown): Promise<unknown> {
    const id = `${this.side}${this.next++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ v: BRIDGE_VERSION, id, kind: "command", type, payload });
    });
  }

  /** The id of the last message sent. */
  get lastId(): string {
    return `${this.side}${this.next - 1}`;
  }

  /** Stops waiting for a command's reply; the reply, if one ever comes, is ignored. */
  forget(id: string): void {
    this.pending.delete(id);
  }

  event(type: string, payload: unknown): void {
    this.send({ v: BRIDGE_VERSION, id: `${this.side}${this.next++}`, kind: "event", type, payload });
  }

  private receive(message: string): void {
    let e: Envelope;
    try {
      e = JSON.parse(message) as Envelope;
    } catch {
      return;
    }
    if (!e || typeof e !== "object" || typeof e.id !== "string" || typeof e.type !== "string") return;
    if (e.v !== BRIDGE_VERSION) {
      if (e.kind === "command") {
        this.reply(e.id, e.type, {
          ok: false,
          code: "unsupported",
          message: `Bridge version ${e.v} is not supported.`,
        });
      }
      return;
    }
    if (e.kind === "reply") {
      const p = this.pending.get(e.id);
      if (!p) return;
      this.pending.delete(e.id);
      const r = e.payload as Reply;
      if (r?.ok) p.resolve(r.result);
      else p.reject(new EngineError((r?.code ?? "invalid-request") as EngineErrorCode, r?.message ?? "Failed."));
    } else if (e.kind === "event") {
      this.onEvent(e.type, e.payload);
    } else if (e.kind === "command") {
      this.onCommand(e.type, e.payload).then(
        (result) => this.reply(e.id, e.type, { ok: true, result: result ?? null }),
        (err: unknown) =>
          this.reply(e.id, e.type, {
            ok: false,
            code: err instanceof EngineError ? err.code : "invalid-request",
            message: err instanceof Error ? err.message : "Failed.",
          }),
      );
    }
  }

  private reply(id: string, type: string, payload: Reply): void {
    this.send({ v: BRIDGE_VERSION, id, kind: "reply", type, payload });
  }
}

/**
 * The engine side: serves an engine over a port. Returns a function that stops serving. The handshake goes
 * out at once; commands are refused with `unsupported` until it succeeds, and for good if it fails.
 */
export function serveEngine(engine: Engine, port: BridgePort, engineVersion: string): () => void {
  const end = new Endpoint(port, "e");
  let state: "waiting" | "ok" | "refused" = "waiting";
  let settle!: () => void;
  const handshake = new Promise<void>((r) => (settle = r));
  let sent: string | undefined;
  const shake = (): void => {
    // A handshake sent before the host listened is never answered; drop it rather than keep it pending.
    if (sent) end.forget(sent);
    const reply = end.command("handshake", [{ engineVersion, apiVersion: ENGINE_API_VERSION }]);
    sent = end.lastId;
    reply.then(
      (r) => {
        if (state !== "waiting") return;
        const host = r as { apiVersion?: string } | null;
        state = major(host?.apiVersion) === major(ENGINE_API_VERSION) ? "ok" : "refused";
        settle();
      },
      () => {
        if (state !== "waiting") return;
        state = "refused";
        settle();
      },
    );
  };
  end.onEvent = (type) => {
    if (type === "hello" && state === "waiting") shake();
  };
  shake();
  const loaders: HostLoaders = {
    loadSection: (id) => end.command("loadSection", [id]) as ReturnType<HostLoaders["loadSection"]>,
    loadAsset: (id) => end.command("loadAsset", [id]) as Promise<string>,
    // Over the bridge a font arrives as a URL on the host's own scheme (bytes are not JSON).
    loadFont: (key) => end.command("loadFont", [key]) as Promise<string>,
  };
  end.onCommand = async (type, payload) => {
    await handshake;
    if (state !== "ok") throw new EngineError("unsupported", "The host and engine API versions differ.");
    if (!(BRIDGE_OPERATIONS as readonly string[]).includes(type)) {
      throw new EngineError("invalid-request", `Unknown operation "${type}".`);
    }
    const args = Array.isArray(payload) ? payload : [];
    if (type === "open") {
      const options = { ...(args[0] as Omit<OpenOptions, "loaders">), loaders } as OpenOptions;
      return engine.open(options);
    }
    const fn = (engine as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[type]!;
    return fn.apply(engine, args);
  };
  const offs = BRIDGE_EVENTS.map((name) => engine.on(name, (p) => end.event(name, p)));
  return () => {
    for (const off of offs) off();
    end.close();
  };
}

export interface HostInfo {
  platform: string;
  apiVersion?: string;
  /** How long to wait for the engine's handshake before refusing calls with `unsupported`. Default 10 s. */
  handshakeTimeoutMs?: number;
}

/**
 * The host side: an Engine whose operations travel over a port. The host's loaders, given to `open`, answer
 * the engine's reverse commands.
 */
export function connectEngine(port: BridgePort, host: HostInfo): Engine & { disconnect(): void } {
  const end = new Endpoint(port, "h");
  const handlers = new Map<string, Set<(p: unknown) => void>>();
  let loaders: HostLoaders | null = null;
  let refused = false;
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => (resolveReady = r));
  const hostApi = host.apiVersion ?? ENGINE_API_VERSION;

  end.onCommand = async (type, payload) => {
    const args = Array.isArray(payload) ? payload : [];
    if (type === "handshake") {
      const engine = args[0] as { apiVersion?: string } | undefined;
      if (major(engine?.apiVersion) !== major(hostApi)) {
        refused = true;
        resolveReady();
        throw new EngineError("unsupported", "The engine's API version is not supported by this host.");
      }
      resolveReady();
      return { platform: host.platform, apiVersion: hostApi };
    }
    if (!loaders) throw new EngineError("not-open", "No book is open.");
    if (type === "loadSection") return loaders.loadSection(String(args[0]));
    if (type === "loadAsset") return loaders.loadAsset(String(args[0]));
    if (type === "loadFont") {
      if (!loaders.loadFont) throw new EngineError("unsupported", "This host bundles no fonts.");
      const font = await loaders.loadFont(String(args[0]));
      if (typeof font !== "string") throw new EngineError("unsupported", "Fonts cross the bridge as URLs.");
      return font;
    }
    throw new EngineError("invalid-request", `Unknown host command "${type}".`);
  };
  end.onEvent = (type, payload) => {
    for (const h of handlers.get(type) ?? []) {
      try {
        h(payload);
      } catch (e) {
        console.error(e);
      }
    }
  };

  const timer = setTimeout(() => {
    refused = true;
    resolveReady();
  }, host.handshakeTimeoutMs ?? 10_000);
  void ready.then(() => clearTimeout(timer));
  end.event("hello", { platform: host.platform, apiVersion: hostApi });

  const call = async (type: string, ...args: unknown[]): Promise<unknown> => {
    await ready;
    if (refused) throw new EngineError("unsupported", "The engine's API version is not supported by this host.");
    return end.command(type, args);
  };

  const engine = {
    open: async (options: OpenOptions) => {
      const { loaders: l, ...rest } = options;
      loaders = l;
      return call("open", rest);
    },
    close: () => call("close"),
    goTo: (t: unknown) => call("goTo", t),
    next: () => call("next"),
    previous: () => call("previous"),
    back: () => call("back"),
    forward: () => call("forward"),
    getPosition: () => call("getPosition"),
    progressModel: () => call("progressModel"),
    search: (q: unknown, o: unknown) => call("search", q, o ?? {}),
    cancelSearch: () => call("cancelSearch"),
    locate: (x: number, y: number) => call("locate", x, y),
    rangeInfo: (r: unknown) => call("rangeInfo", r),
    decorate: (g: unknown, items: unknown) => call("decorate", g, items),
    clearDecorations: (g: unknown) => call("clearDecorations", g),
    setSelection: (r: unknown) => call("setSelection", r),
    clearSelection: () => call("clearSelection"),
    setPreferences: (p: unknown) => call("setPreferences", p),
    setReaderContext: (c: unknown) => call("setReaderContext", c),
    capabilities: () => call("capabilities"),
    nextDecoration: (o: unknown) => call("nextDecoration", o ?? {}),
    readAlongLoad: (sectionId: unknown, entries: unknown) => call("readAlongLoad", sectionId, entries),
    readAlongClock: (c: unknown) => call("readAlongClock", c),
    readAlongMode: (m: unknown) => call("readAlongMode", m ?? {}),
    readAlongSpeak: (sp: unknown) => call("readAlongSpeak", sp ?? {}),
    readAlongStop: () => call("readAlongStop"),
    on<K extends EngineEventName>(event: K, handler: (payload: EngineEvents[K]) => void): () => void {
      let set = handlers.get(event);
      if (!set) handlers.set(event, (set = new Set()));
      set.add(handler as (p: unknown) => void);
      return () => set.delete(handler as (p: unknown) => void);
    },
    disconnect: () => {
      clearTimeout(timer);
      end.close();
    },
  };
  return engine as unknown as Engine & { disconnect(): void };
}
