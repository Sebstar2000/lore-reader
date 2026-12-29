// SPDX-License-Identifier: AGPL-3.0-only
// Shapes of the public API responses the web app reads (api/openapi.yaml).

export interface Me {
  id: string;
  username: string;
  displayName: string;
  role: "admin" | "member" | "supervised";
}

export interface Meta {
  displayName: string;
  serverVersion: string;
  signInMethods: ("passkey" | "password" | "oidc")[];
  aiConversationConfigured: boolean;
  sourceCodeUrl: string;
}

export interface FieldError {
  path: string;
  code: string;
}

/** An API error (RFC 9457 problem details with Lore's stable `code`). */
export interface Problem {
  status: number;
  code: string;
  title: string;
  detail?: string;
  fields?: FieldError[];
  /** From the `Retry-After` header: how long a refusal lasts (rate limits and the sign-in lock). */
  retryAfterSeconds?: number;
  /** On `import.duplicate`: the book you already have. */
  bookId?: string;
}

export type BoundaryPolicy = "progressive" | "per-unit" | "open";
export type ContributorRole = "author" | "translator" | "editor" | "illustrator";

export interface Rights {
  label: "user-supplied" | "public-domain";
  source?: string;
  sourceId?: string;
  note?: string;
}

export interface FieldProvenance {
  kind: "source" | "importer" | "detected" | "edited";
  userId?: string;
  at?: string;
}

/** Metadata fields shared by a book and a preflight report (library-and-import LIB-28). */
export interface BookMetadataFields {
  title: string;
  subtitle: string | null;
  sortTitle: string;
  language: string | null;
  description: string | null;
  publisher: string | null;
  originalPublished: string | null;
  editionDate: string | null;
  editionNote: string | null;
  subjects: string[];
  series: { name: string; index: number | null } | null;
  identifiers: { scheme: string; value: string }[];
  workId: string | null;
  provenance: Partial<Record<string, FieldProvenance>>;
}

export interface Book extends BookMetadataFields {
  id: string;
  contributors: { id: string; name: string; sortName: string; role: ContributorRole }[];
  rights: Rights;
  /** A model may remember this book, so readers are told once (FIC-9). */
  wellKnown: boolean;
  importedFrom: ImportedFrom | null;
  cover: { kind: "source" | "upload" | "generated"; url: string; hasSourceCover: boolean };
  profile: {
    profileId: string | null;
    label: string | null;
    facets: string[];
    policy: BoundaryPolicy;
    confidence: number;
    confirmed: boolean;
  };
  capability: { tier: "readable" | "searchable" | "full"; facets: Record<string, string> };
  contentVersion: string | null;
  sourceFormat: string | null;
  createdAt: string;
  updatedAt: string | null;
  revision: number;
  progress: { percent: number; lastReadAt: string } | null;
  ownedByMe: boolean;
  private: boolean;
  shelves: { id: string; kind: "library" | "personal" | "shared"; name: string }[];
  permissions: {
    edit: boolean;
    delete: boolean;
    downloadSource: boolean;
    moveToLibrary: boolean;
    makePrivate: boolean;
  };
}

/** Where a public-domain importer fetched a book and what it removed (LIB-55). */
export interface ImportedFrom {
  source: string;
  sourceBookId: string;
  sourceUrl: string;
  edition: string;
  retrievedAt: string;
  treatment: "stripped" | "unchanged";
  removed: string[];
}

export interface ImporterTerms {
  url: string;
  checked: string;
  summary: string;
}

/** A public-domain source as an admin sees it (SRV-45). */
export interface ImporterSource {
  id: string;
  displayName: string;
  enabled: boolean;
  terms: ImporterTerms;
  access: string;
  minRequestIntervalMs: number;
  boilerplate: string;
  rightsNote: string;
  catalog: { entries: number; refreshedAt: string | null; refreshing: boolean; lastError: string | null };
}

/** An enabled source as any reader sees it (WEB-17). */
export interface EnabledImporter {
  id: string;
  displayName: string;
  rightsNote: string;
  terms: ImporterTerms;
  catalog: { entries: number; refreshedAt: string | null };
}

export interface CatalogEntry {
  id: string;
  title: string;
  authors: string;
  language: string;
  issued: string;
  subjects: string;
  bookId: string | null;
}

export interface ImporterJob {
  id: string;
  source: string;
  sourceBookId: string;
  title: string | null;
  status: "queued" | "fetching" | "imported" | "failed";
  visibility: "library" | "private";
  importId: string | null;
  error: { code: string; message: string } | null;
  existingBookId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** A knowledge facet's state for one book (ingestion §6.4): from `GET /api/v1/books/{id}/capability`. */
export interface FacetStatus {
  state: "pending" | "running" | "ready" | "failed" | "stale";
  reason: string | null;
  readyThrough: number | null;
  staleReasons: string[];
  jobId: string | null;
}

export interface FacetCapability {
  tier: "readable" | "searchable" | "full";
  facets: Record<string, FacetStatus>;
}

export interface ProfileInfo {
  id: string;
  label: string;
  policy: BoundaryPolicy;
}

export interface PreflightSection {
  key: string;
  ordinal: number;
  title: string | null;
  level: number;
  proposedRole: string;
  confidence: number;
  reason: string;
  aiCheck: "agreed" | "changed" | "unsure" | null;
  role: string;
  words: number;
  blocks: number;
  preselectedExclusion: string | null;
  excluded: boolean;
  mergeWithPrevious: boolean;
  splitAt: string | null;
  splitPoints: { blockKey: string; text: string }[];
}

export interface PreflightReport {
  revision: number;
  source: {
    format: string;
    fileName: string;
    size: number;
    sha256: string;
    converter: { id: string; version: string };
    duplicates: string[];
  };
  metadata: BookMetadataFields & { contributors: { name: string; role: ContributorRole; sortName?: string }[] };
  cover: {
    source: { id: string; width: number; height: number } | null;
    current: "source" | "upload" | "generated" | null;
    chosen: "source" | "generated" | "keep";
  };
  rights: Rights;
  profile: {
    profileId: string | null;
    facets: string[];
    policy: BoundaryPolicy;
    confidence: number;
    signals: { name: string; kind: string; weight: number; profileId: string }[];
    note: string;
    chosen: { profileId: string | null; facets: string[]; policy: BoundaryPolicy };
    available: ProfileInfo[];
  };
  sections: PreflightSection[];
  structure: {
    units: number;
    note: string;
    /** False when the reader rejected the detected units. */
    accepted: boolean;
    list: { startKey: string; kind: string; label: string | null; startSeq: number; endSeq: number; text: string }[];
    facets: { facet: string; applied: boolean; confidence: number; note: string }[];
  };
  aiCheck: {
    model: string;
    calls: number;
    sections: number;
    changed: number;
    bookKind: string | null;
    stopped: string | null;
  } | null;
  txt: {
    encoding: string;
    wrapWidth: number;
    paragraphs: number;
    headings: { text: string; pattern: string; line: number }[];
  } | null;
  warnings: { code: string; message: string; section?: string }[];
  contentVersion: string;
  stats: Record<string, number>;
  reimport: {
    fromVersion: string;
    sections: Record<string, number>;
    blocks: Record<string, number>;
    anchors: Record<string, number>;
  } | null;
}

export interface ImportRecord {
  id: string;
  kind: "upload" | "reconvert";
  status: "received" | "converting" | "awaiting-confirmation" | "confirmed" | "failed" | "cancelled" | "expired";
  fileName: string;
  format: string;
  size: number;
  targetBookId: string | null;
  createdAt: string;
  expiresAt: string;
  error: { code: string; message: string } | null;
  report: PreflightReport | null;
  result: { bookId: string; contentVersion: string } | null;
}

export interface Notice {
  id: string;
  kind: string;
  message: string;
  createdAt: string;
}

// ---- AI admin (M28a: WEB-45, WEB-46, WEB-47 in part) -------------------------------------------------

export type AiRole = "chat" | "extract" | "embed" | "judge" | "tts" | "align";

export interface AiProvider {
  id: string;
  name: string;
  baseUrl: string;
  noStore: boolean;
  enabled: boolean;
  dataAck: { by: string | null; at: string } | null;
  /** Whether a key is saved, never the key itself (AI-29, P5). */
  secret: { set: boolean; needsReentry: boolean; setAt: string | null };
}

export interface AiTarget {
  providerId: string | null;
  modelId: string;
}

export interface AiBinding extends AiTarget {
  role: AiRole;
  settings: Record<string, unknown>;
  fallbacks: AiTarget[];
  enabled: boolean;
  updatedAt: string;
}

export interface AiModel {
  id: string;
  adapter: "openai-compatible" | "in-process";
  model: string;
  roles: AiRole[];
  prices: { input: number | null; output: number | null };
  data: {
    trainsOnInputs: "no" | "opt-out" | "yes" | "unknown";
    retention: string | null;
    checkedAt: string | null;
    notes?: string;
  };
}

export interface AiBudget {
  currency: string;
  limit: number;
  spent: number;
  reserved: number;
  enabled: boolean;
  periodStart: string;
  resetsAt: string;
}

export interface AiSettings {
  providers: AiProvider[];
  bindings: AiBinding[];
  /** Whether each role can be called now, and why not (the API's availability check). */
  roles: Record<AiRole, { ok: boolean; reason?: string }>;
  /** The model to offer for a role with none chosen, and the provider that can serve it, if set up. */
  suggested: Partial<Record<AiRole, { providerId: string | null; modelId: string }>>;
  budget: AiBudget;
  warnings: string[];
}

export interface AiTestResult {
  role: AiRole;
  ok: boolean;
  latencyMs: number;
  model: string | null;
  structuredOk: boolean | null;
  cost: number | null;
  error: { code: string; message: string } | null;
}

export interface Range {
  low: number;
  high: number;
}

export interface IngestionJob {
  id: string;
  kind: string;
  bookId: string;
  facet: string;
  state: "estimated" | "queued" | "running" | "succeeded" | "failed" | "cancelled";
  estimate: {
    calls: Range;
    tokensIn: Range;
    tokensOut: Range;
    money: Range & { currency: string };
    durationSeconds: Range;
    unknownPrices: AiRole[];
    notConfigured: AiRole[];
    perPass: { pass: string; role: AiRole }[];
  } | null;
  actual: { micros: number };
  autoApproved: boolean;
  ceilingMicros: number | null;
  error: { code: string; message: string; retryable: boolean } | null;
  progress: { done: number; total: number; cached: number };
  createdAt: string;
  finishedAt: string | null;
}

export interface ApprovalPreview {
  jobId: string;
  revision: string;
  destinations: {
    role: AiRole;
    fallback: boolean;
    providerId: string | null;
    provider: string | null;
    modelId: string;
    model: string;
    local: boolean;
  }[];
}

// ---- content and voice policy (SRV-43 to SRV-46, WEB-48) ----

export interface ContentPolicy {
  disabledProfiles: string[];
  disabledIdentities: string[];
  disabledStances: string[];
  livingFirstPerson: boolean;
  outsideKnowledge: boolean;
  outsideInArguments: boolean;
  outsideInExplanations: boolean;
  crisisResources: string;
  options: { profiles: { id: string; label: string }[]; identities: string[]; stances: string[] };
}

export interface BookPolicy {
  bookId: string;
  title: string;
  profileId: string | null;
  policy: {
    profileDisabled: boolean;
    disabledIdentities: string[];
    disabledStances: string[];
    livingFirstPersonOff: boolean;
    accusedEnabled: boolean;
    perpetratorEnabled: boolean;
  };
}

export interface PolicyClassification {
  realPerson: string;
  policyRole: string | null;
  /** What merged records of the same person said; each restriction holds until they are classified again. */
  also?: { realPerson: string; policyRole: string | null }[];
  source: "admin" | "default";
}
export type PolicyPerson = PolicyClassification & { id: string; name: string; kind: string };
export type PolicyContributor = PolicyClassification & { contributorId: string; name: string; role: string };
