import { applyPatch, compare, type Operation } from "fast-json-patch";
import { uid } from "../util/uid";
import type { History } from "./history";
import { coercePlan } from "./io";
import type { Plan } from "./schema";

/** localStorage key under which the undo history is autosaved. */
export const HISTORY_STORAGE_KEY = "spacory.history";
export const FIXTURE_HISTORY_STORAGE_KEY = "spacory.history.fixtures.live";
export const PREVIEW_FIXTURE_HISTORY_STORAGE_KEY = "spacory.history.fixtures";
const PASSAGE_HISTORY_STORAGE_KEY = "spacory.history.passages.live";
const PREVIEW_PASSAGE_HISTORY_STORAGE_KEY = "spacory.history.passages.preview";
const RECOVERED_PASSAGE_HISTORY_STORAGE_KEY =
  "spacory.history.passages.recovered";

/** The live editor and PR previews share the autosave key and envelope. */
const HISTORY_FORMAT = 3;
const PREVIEW_HISTORY_FORMAT = 4;

type FixtureSave = { key: string; revision: string | null };
type HistoryMetadata = {
  fixtureRevision?: string;
  replacedFixtureSave?: FixtureSave;
};

function isPreviewEditor(): boolean {
  return /(?:^|\/)preview\/pr-\d+(?:\/|$)/.test(
    globalThis.location?.pathname ?? "",
  );
}

function fixtureHistoryKey(preview: boolean): string {
  return preview
    ? PREVIEW_FIXTURE_HISTORY_STORAGE_KEY
    : FIXTURE_HISTORY_STORAGE_KEY;
}

function passageHistoryKey(preview: boolean): string {
  return preview
    ? PREVIEW_PASSAGE_HISTORY_STORAGE_KEY
    : PASSAGE_HISTORY_STORAGE_KEY;
}

function fixtureRevision(): string {
  return globalThis.crypto?.randomUUID?.() ?? uid("save");
}

function serializeHistory(
  history: History,
  metadata: HistoryMetadata = {},
): string {
  return JSON.stringify({
    format: HISTORY_FORMAT,
    toiletHistoryNormalized: true,
    ...metadata,
    ...history,
  });
}

function getStorage(): Storage | null {
  try {
    // Accessing localStorage can throw (disabled cookies, sandboxed iframes).
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** Accept only well-formed arrays of JSON-Patch operation arrays. */
function asPatchList(value: unknown): Operation[][] {
  if (!Array.isArray(value)) return [];
  return value.every((step) => Array.isArray(step))
    ? (value as Operation[][])
    : [];
}

function hasLiveFixtures(fixtures: Plan["fixtures"]): boolean {
  return (
    fixtures === undefined ||
    (Array.isArray(fixtures) &&
      fixtures.every(
        (fixture) =>
          fixture?.type === "sink" &&
          "wallAttach" in fixture &&
          typeof fixture.wallAttach?.wallId === "string",
      ))
  );
}

function historySupports<T extends "items" | "fixtures">(
  { present, past, future }: History,
  field: T,
  supports: (value: Plan[T]) => boolean,
): boolean {
  if (!supports(present[field])) return false;
  const root = `/${field}`;
  const touchesField = (path: unknown) =>
    path === "" ||
    path === root ||
    (typeof path === "string" && path.startsWith(`${root}/`));

  // Replay just the relevant subtree, including whole-document patches.
  return [past, future].every((stack) => {
    let plan = { [field]: present[field] } as Pick<Plan, T>;
    try {
      for (let i = stack.length - 1; i >= 0; i--) {
        const patches = stack[i].filter(
          (op) =>
            touchesField(op?.path) ||
            (op && "from" in op && touchesField(op.from)),
        );
        if (!patches.length) continue;
        plan = applyPatch(plan, patches, true, false).newDocument;
        if (!plan || !supports(plan[field])) return false;
      }
    } catch {
      return false;
    }
    return true;
  });
}

function supportsLegacyOpenings(history: History): boolean {
  return historySupports(
    history,
    "items",
    (items) =>
      Array.isArray(items) &&
      items.every((item) => item?.type === "door" || item?.type === "window"),
  );
}

function containsToilet(fixtures: unknown): boolean {
  const entries = Array.isArray(fixtures) ? fixtures : [fixtures];
  return entries.some((entry) => entry?.type === "toilet");
}

function patchRestoresToilet(patch: Operation[]): boolean {
  return patch.some((op) => {
    if (!op || typeof op.path !== "string" || !("value" in op)) return false;
    if (op.path === "" && op.value && typeof op.value === "object")
      return "fixtures" in op.value && containsToilet(op.value.fixtures);
    if (op.path !== "/fixtures" && !op.path.startsWith("/fixtures/"))
      return false;
    return (
      containsToilet(op.value) ||
      (op.path.endsWith("/type") && op.value === "toilet")
    );
  });
}

function migrateToiletStack(
  original: Plan,
  normalized: Plan,
  stack: Operation[][],
): Operation[][] {
  const migrated: Operation[][] = [];
  // Replay from the saved plan first. Offset-only patches refer to the
  // original width, so applying them to a normalized toilet shifts its center.
  for (let i = stack.length - 1; i >= 0; i--) {
    try {
      original = applyPatch(original, stack[i], true, false).newDocument;
      const next = coercePlan(original);
      if (typeof original.meta?.updatedAt === "string")
        next.meta.updatedAt = original.meta.updatedAt;
      migrated.push(compare(normalized, next));
      normalized = next;
    } catch {
      // Older steps in this direction depend on the failed patch.
      break;
    }
  }
  return migrated.reverse();
}

function readHistoryEnvelope(storage: Storage, key: string) {
  try {
    const text = storage.getItem(key);
    if (!text) return null;
    const raw = JSON.parse(text);
    if (
      raw?.format !== HISTORY_FORMAT &&
      raw?.format !== PREVIEW_HISTORY_FORMAT &&
      raw?.format !== 2
    )
      return null;
    return {
      text,
      raw,
      format: raw.format,
      fixtureRevision:
        typeof raw.fixtureRevision === "string" ? raw.fixtureRevision : null,
      replacedFixtureSave: raw.replacedFixtureSave as FixtureSave | undefined,
    };
  } catch {
    return null;
  }
}

function readStoredHistory(storage: Storage, key: string) {
  const envelope = readHistoryEnvelope(storage, key);
  if (!envelope) return null;
  const { raw, ...metadata } = envelope;
  try {
    const past = asPatchList(raw.past);
    const future = asPatchList(raw.future);
    // An old draft's fixture patches refer to free-standing geometry. Loading
    // them after migrating the current plan could recreate invalid fixtures.
    const draftTimeline =
      raw.format === 2 &&
      ((Array.isArray(raw.present?.fixtures) &&
        raw.present.fixtures.length > 0) ||
        [...past, ...future].some((step) =>
          step.some(
            (op) =>
              typeof op?.path === "string" &&
              (op.path === "/fixtures" || op.path.startsWith("/fixtures/")),
          ),
        ));
    const present = coercePlan(raw.present);
    const history: History = { present, past, future };
    const source: History = { present: raw.present, past, future };
    if (draftTimeline) {
      history.past = [];
      history.future = [];
    }
    if (
      raw.format === HISTORY_FORMAT &&
      raw.toiletHistoryNormalized !== true &&
      (containsToilet(raw.present.fixtures) ||
        past.some(patchRestoresToilet) ||
        future.some(patchRestoresToilet))
    ) {
      history.past = migrateToiletStack(raw.present, present, past);
      history.future = migrateToiletStack(raw.present, present, future);
    }
    return {
      ...metadata,
      history,
      source: raw.format === 2 ? history : source,
    };
  } catch {
    return null;
  }
}

type HistoryEnvelope = NonNullable<ReturnType<typeof readHistoryEnvelope>>;
type PassageDraft = {
  kind: "passage";
  text: string | null;
  conflicted?: true;
};
type DraftSource =
  | { kind: "shared" }
  | { kind: "fixture"; text: string | null }
  | PassageDraft;

type PersistedDraft = { history: History; source: DraftSource };

function passageSlots(storage: Storage, baseKey: string) {
  const slots: { key: string; text: string }[] = [];
  let key = baseKey;
  for (let index = 1; ; index++) {
    const text = storage.getItem(key);
    if (text === null) return { slots, nextKey: key };
    slots.push({ key, text });
    key = `${baseKey}.${index}`;
  }
}

function latestPassageHistory(storage: Storage, baseKey: string) {
  try {
    const { slots } = passageSlots(storage, baseKey);
    for (const { key } of slots.reverse()) {
      const draft = readStoredHistory(storage, key);
      if (draft) return draft;
    }
  } catch {
    // Storage access is best-effort.
  }
  return null;
}

function containsLegacyPassage(draft: HistoryEnvelope | null): boolean {
  if (!draft || !Array.isArray(draft.raw.present?.items)) return false;
  return !supportsLegacyOpenings({
    present: draft.raw.present,
    past: asPatchList(draft.raw.past),
    future: asPatchList(draft.raw.future),
  });
}

function recoverPassages(
  storage: Storage,
  sourceKey: string,
  text: string,
  destination: string,
): boolean {
  try {
    const { slots, nextKey } = passageSlots(storage, destination);
    // A previous attempt may have copied the draft before cleanup failed.
    if (!slots.some((slot) => slot.text === text))
      storage.setItem(nextKey, text);
    removeHistory(storage, sourceKey, text);
    return true;
  } catch {
    return false;
  }
}

/** Rehydrate a draft and keep its passage storage identity for later edits. */
export function loadPersistedDraft(): PersistedDraft | null {
  const storage = getStorage();
  if (!storage) return null;
  const preview = isPreviewEditor();
  const key = fixtureHistoryKey(preview);
  const passageKey = passageHistoryKey(preview);
  const isolated = readStoredHistory(storage, key);
  const shared = readStoredHistory(storage, HISTORY_STORAGE_KEY);
  const sharedPassage = shared && !supportsLegacyOpenings(shared.source);
  const pendingShared =
    sharedPassage &&
    !recoverPassages(
      storage,
      HISTORY_STORAGE_KEY,
      shared.text,
      passageHistoryKey(true),
    );
  const pendingIsolated =
    isolated &&
    !supportsLegacyOpenings(isolated.source) &&
    !recoverPassages(storage, key, isolated.text, passageKey);
  const passage =
    latestPassageHistory(storage, passageKey) ??
    (pendingIsolated ? isolated : null) ??
    (preview && pendingShared ? shared : null) ??
    (preview
      ? latestPassageHistory(storage, RECOVERED_PASSAGE_HISTORY_STORAGE_KEY)
      : null);
  if (passage)
    return {
      history: passage.history,
      source: { kind: "passage", text: passage.text },
    };
  const fixture = isolated
    ? {
        history: isolated.history,
        source: { kind: "fixture" as const, text: isolated.text },
      }
    : null;
  if (sharedPassage || !shared) return fixture;

  if (!historySupports(shared.source, "fixtures", hasLiveFixtures)) {
    const history = fixture?.history ?? shared.history;
    let text = fixture?.source.text ?? null;
    try {
      if (!fixture) {
        const copy = serializeHistory(history, {
          fixtureRevision: fixtureRevision(),
        });
        storage.setItem(key, copy);
        text = copy;
      }
      if (storage.getItem(HISTORY_STORAGE_KEY) === shared.text)
        storage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      // Keep the older save in place if its copy could not be stored.
    }
    return { history, source: { kind: "fixture", text } };
  }
  if (isolated) {
    const replaced = shared.replacedFixtureSave;
    if (replaced?.key !== key || replaced.revision !== isolated.fixtureRevision)
      return fixture;
    // The shared write committed the replacement even if deleting the old
    // fixture save was interrupted.
    removeHistory(storage, key, isolated.text);
  }
  if (shared.format === PREVIEW_HISTORY_FORMAT) {
    try {
      if (storage.getItem(HISTORY_STORAGE_KEY) === shared.text)
        storage.setItem(
          HISTORY_STORAGE_KEY,
          serializeHistory(shared.history, {
            replacedFixtureSave: shared.replacedFixtureSave,
          }),
        );
    } catch {
      // The preview can still load format 4 if rewriting it fails.
    }
  }
  return { history: shared.history, source: { kind: "shared" } };
}

export function loadPersistedHistory(): History | null {
  return loadPersistedDraft()?.history ?? null;
}

function savePassageDraft(
  storage: Storage,
  passageKey: string,
  history: History,
  draft: PassageDraft,
  shared: HistoryEnvelope | null,
  isolated: HistoryEnvelope | null,
): PassageDraft {
  try {
    const { slots, nextKey } = passageSlots(storage, passageKey);
    const last = slots.at(-1);
    const latest =
      last?.text === draft.text
        ? last
        : slots.findLast(({ key }) => readStoredHistory(storage, key));
    // Appending a save from a stale tab would make it the draft reloaded by
    // every tab. Keep the newer draft active and let the stale tab export.
    if (latest && latest.text !== draft.text)
      return { ...draft, conflicted: true };

    // An interrupted cleanup can leave the legacy source in place. Keep
    // the migration copy so a later retry can recognize it.
    const reuse =
      latest && latest.text !== shared?.text && latest.text !== isolated?.text;
    const text = writeHistory(storage, reuse ? latest.key : nextKey, history);
    return text === null ? draft : { kind: "passage", text };
  } catch {
    return draft;
  }
}

/** Best-effort write of the undo history to localStorage. */
export function savePersistedHistory(
  history: History,
  source?: DraftSource,
): DraftSource | undefined {
  const storage = getStorage();
  if (!storage) return source;
  const preview = isPreviewEditor();
  const passageKey = passageHistoryKey(preview);
  const isolatedKey = fixtureHistoryKey(preview);

  // Older tabs can write either legacy slot after this tab has loaded.
  let shared = readHistoryEnvelope(storage, HISTORY_STORAGE_KEY);
  let isolated = readHistoryEnvelope(storage, isolatedKey);
  const sharedPassage = shared && containsLegacyPassage(shared);
  const isolatedPassage = isolated && containsLegacyPassage(isolated);
  const pendingShared =
    shared &&
    sharedPassage &&
    !recoverPassages(
      storage,
      HISTORY_STORAGE_KEY,
      shared.text,
      passageHistoryKey(true),
    );
  const pendingIsolated =
    isolated &&
    isolatedPassage &&
    !recoverPassages(storage, isolatedKey, isolated.text, passageKey);
  if (sharedPassage && !pendingShared)
    shared = readHistoryEnvelope(storage, HISTORY_STORAGE_KEY);
  if (isolatedPassage && !pendingIsolated)
    isolated = readHistoryEnvelope(storage, isolatedKey);

  if (source?.kind === "passage" || !supportsLegacyOpenings(history)) {
    const draft: PassageDraft =
      source?.kind === "passage" ? source : { kind: "passage", text: null };
    if (
      (preview && pendingShared && draft.text === shared?.text) ||
      (pendingIsolated && draft.text === isolated?.text)
    )
      return draft;
    return savePassageDraft(
      storage,
      passageKey,
      history,
      draft,
      preview ? shared : null,
      isolated,
    );
  }

  // Use the fixture slot if a legacy passage still occupies the shared slot.
  // Leave a different tab's fixture draft intact when falling back.
  const share =
    !pendingShared &&
    !(preview && (source ? source.kind === "fixture" : isolated)) &&
    historySupports(history, "fixtures", hasLiveFixtures);
  if (
    !share &&
    (pendingIsolated ||
      (pendingShared && isolated && source?.kind === "shared"))
  )
    return source;
  const replaced =
    isolated &&
    !pendingIsolated &&
    (!source || (source.kind === "fixture" && source.text === isolated.text))
      ? isolated
      : null;
  const metadata: HistoryMetadata = share
    ? {
        replacedFixtureSave: replaced
          ? { key: isolatedKey, revision: replaced.fixtureRevision }
          : shared?.replacedFixtureSave?.key === isolatedKey ||
              (!isolated &&
                readHistoryEnvelope(storage, fixtureHistoryKey(!preview)))
            ? shared?.replacedFixtureSave
            : undefined,
      }
    : { fixtureRevision: fixtureRevision() };
  const text = writeHistory(
    storage,
    share ? HISTORY_STORAGE_KEY : isolatedKey,
    history,
    metadata,
  );
  if (text === null) return source;
  if (!share) return { kind: "fixture", text };
  if (replaced) removeHistory(storage, isolatedKey, replaced.text);
  return { kind: "shared" };
}

function writeHistory(
  storage: Storage,
  key: string,
  history: History,
  metadata?: HistoryMetadata,
): string | null {
  const write = (h: History) => {
    const text = serializeHistory(h, metadata);
    storage.setItem(key, text);
    return text;
  };
  try {
    return write(history);
  } catch {
    try {
      // Quota exceeded: drop undo/redo stacks, keep the current plan.
      return write({ past: [], present: history.present, future: [] });
    } catch {
      // Storage genuinely unavailable — autosave is best-effort.
      return null;
    }
  }
}

function removeHistory(storage: Storage, key: string, expected?: string) {
  try {
    if (expected === undefined || storage.getItem(key) === expected)
      storage.removeItem(key);
  } catch {
    // ignore
  }
}

/** Remove the autosaved history (e.g. for a future "new document" action). */
export function clearPersistedHistory(): void {
  const storage = getStorage();
  if (!storage) return;
  const preview = isPreviewEditor();
  const key = fixtureHistoryKey(preview);
  const passageKey = passageHistoryKey(preview);
  if (
    !preview ||
    !(
      readHistoryEnvelope(storage, key) ||
      readHistoryEnvelope(storage, passageKey) ||
      readHistoryEnvelope(storage, RECOVERED_PASSAGE_HISTORY_STORAGE_KEY)
    )
  ) {
    removeHistory(storage, HISTORY_STORAGE_KEY);
  }
  removeHistory(storage, key);
  clearPassageSlots(storage, passageKey);
  if (preview)
    clearPassageSlots(storage, RECOVERED_PASSAGE_HISTORY_STORAGE_KEY);
}

function clearPassageSlots(storage: Storage, baseKey: string) {
  try {
    for (const { key, text } of passageSlots(storage, baseKey).slots.reverse())
      removeHistory(storage, key, text);
  } catch {
    // Storage access is best-effort.
  }
}
