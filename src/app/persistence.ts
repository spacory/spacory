import { applyPatch, compare, type Operation } from "fast-json-patch";
import { uid } from "../util/uid";
import { createHistory, type History } from "./history";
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
const RECOVERED_SHARED_PASSAGE_HISTORY_STORAGE_KEY =
  "spacory.history.passages.recovered.shared";

/** The live editor and PR previews share the autosave key and envelope. */
const HISTORY_FORMAT = 3;
const PREVIEW_HISTORY_FORMAT = 4;

type FixtureSave = { key: string; revision: string | null };
type HistoryMetadata = {
  fixtureRevision?: string;
  replacedFixtureSave?: FixtureSave;
  activePassageRecovery?: true;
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
      activePassageRecovery: raw.activePassageRecovery === true,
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
  startupSharedText?: string;
};
type DraftSource = (
  | { kind: "shared" }
  | { kind: "fixture"; text: string | null }
  | PassageDraft
) & { autosaveError?: "conflict" | "failed" };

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

function latestPassageHistory(
  storage: Storage,
  baseKey: string,
  {
    activeRecoveryOnly = false,
  }: {
    activeRecoveryOnly?: boolean;
  } = {},
) {
  try {
    const { slots } = passageSlots(storage, baseKey);
    for (const { key } of slots.reverse()) {
      const draft = readStoredHistory(storage, key);
      if (draft && (!activeRecoveryOnly || draft.activePassageRecovery))
        return { ...draft, key };
    }
  } catch {
    // Storage access is best-effort.
  }
  return null;
}

function readPassageDrafts<T extends { text: string }>(
  storage: Storage,
  preview: boolean,
  pendingIsolated: T | null,
  pendingShared: T | null,
  unchangedSharedText?: string,
) {
  const active =
    latestPassageHistory(storage, passageHistoryKey(preview)) ??
    (preview
      ? (latestPassageHistory(storage, RECOVERED_PASSAGE_HISTORY_STORAGE_KEY, {
          activeRecoveryOnly: true,
        }) ??
        latestPassageHistory(
          storage,
          RECOVERED_SHARED_PASSAGE_HISTORY_STORAGE_KEY,
          {
            activeRecoveryOnly: true,
          },
        ))
      : null);
  const recoveredShared = preview
    ? latestPassageHistory(
        storage,
        RECOVERED_SHARED_PASSAGE_HISTORY_STORAGE_KEY,
      )
    : null;
  const preferred =
    active ??
    pendingIsolated ??
    (preview
      ? ((recoveredShared?.text === unchangedSharedText
          ? null
          : recoveredShared) ??
        latestPassageHistory(storage, RECOVERED_PASSAGE_HISTORY_STORAGE_KEY) ??
        pendingShared)
      : null);
  return {
    active,
    preferred,
    sharedText: preview ? (pendingShared ?? recoveredShared)?.text : undefined,
  };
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
  const recoveryKey = preview
    ? RECOVERED_PASSAGE_HISTORY_STORAGE_KEY
    : passageHistoryKey(false);
  const isolated = readStoredHistory(storage, key);
  const shared = readStoredHistory(storage, HISTORY_STORAGE_KEY);
  const sharedPassage = shared && !supportsLegacyOpenings(shared.source);
  // Keep the source in the destination key so shared recovery can take
  // precedence even when quota lets it finish before fixture recovery.
  const pendingIsolated =
    isolated &&
    !supportsLegacyOpenings(isolated.source) &&
    !recoverPassages(storage, key, isolated.text, recoveryKey);
  const pendingShared =
    sharedPassage &&
    !recoverPassages(
      storage,
      HISTORY_STORAGE_KEY,
      shared.text,
      RECOVERED_SHARED_PASSAGE_HISTORY_STORAGE_KEY,
    );
  const { preferred: passage, sharedText } = readPassageDrafts(
    storage,
    preview,
    pendingIsolated ? isolated : null,
    pendingShared ? shared : null,
  );
  if (passage)
    return {
      history: passage.history,
      source: {
        kind: "passage",
        text: passage.text,
        ...(sharedText !== undefined ? { startupSharedText: sharedText } : {}),
      },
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
  active: { key: string; activePassageRecovery: boolean } | null,
  recoveryFallbackKey?: string,
): string | null {
  try {
    const key = active?.key ?? passageSlots(storage, passageKey).nextKey;
    const recoveryMetadata = { activePassageRecovery: true } as const;
    const destinations = [
      {
        key,
        metadata: active?.activePassageRecovery ? recoveryMetadata : undefined,
      },
    ];
    if (recoveryFallbackKey)
      destinations.push({
        key: recoveryFallbackKey,
        metadata: recoveryMetadata,
      });
    return writeHistory(storage, history, ...destinations);
  } catch {
    return null;
  }
}

/** Best-effort write of the undo history to localStorage. */
export function savePersistedHistory(
  history: History,
  source?: DraftSource,
): DraftSource | undefined {
  const failedSource =
    source && ({ ...source, autosaveError: "failed" } as const);
  const storage = getStorage();
  if (!storage) return failedSource;
  const preview = isPreviewEditor();
  const passageKey = passageHistoryKey(preview);
  const isolatedKey = fixtureHistoryKey(preview);
  const recoveryKey = preview
    ? RECOVERED_PASSAGE_HISTORY_STORAGE_KEY
    : passageKey;

  // Older tabs can write either legacy slot after this tab has loaded.
  let shared = readHistoryEnvelope(storage, HISTORY_STORAGE_KEY);
  let isolated = readHistoryEnvelope(storage, isolatedKey);
  const sharedPassage = shared && containsLegacyPassage(shared);
  const isolatedPassage = isolated && containsLegacyPassage(isolated);
  const pendingIsolated =
    isolated &&
    isolatedPassage &&
    !recoverPassages(storage, isolatedKey, isolated.text, recoveryKey);
  const pendingShared =
    shared &&
    sharedPassage &&
    !recoverPassages(
      storage,
      HISTORY_STORAGE_KEY,
      shared.text,
      RECOVERED_SHARED_PASSAGE_HISTORY_STORAGE_KEY,
    );
  if (sharedPassage && !pendingShared)
    shared = readHistoryEnvelope(storage, HISTORY_STORAGE_KEY);
  if (isolatedPassage && !pendingIsolated)
    isolated = readHistoryEnvelope(storage, isolatedKey);

  // Moving the shared draft this tab saw at startup preserves its identity.
  const unchangedSharedText =
    source?.kind === "passage" && source.startupSharedText !== source.text
      ? source.startupSharedText
      : undefined;
  const { active, preferred, sharedText } = readPassageDrafts(
    storage,
    preview,
    pendingIsolated ? isolated : null,
    pendingShared ? shared : null,
    unchangedSharedText,
  );
  const saveAsPassage =
    source?.kind === "passage" || !supportsLegacyOpenings(history);
  // A shared or fixture save would also be hidden when the user reloads.
  if (
    preferred &&
    (source || saveAsPassage) &&
    (source?.kind !== "passage" || source.text !== preferred.text)
  )
    return {
      ...(source ?? { kind: "passage", text: null }),
      autosaveError: "conflict",
    };

  if (saveAsPassage) {
    const draft: PassageDraft =
      source?.kind === "passage" ? source : { kind: "passage", text: null };
    const failedDraft = { ...draft, autosaveError: "failed" } as const;
    // A pending fixture can still be preferred while recovery is incomplete.
    // Check the shared identity before letting that fixture become active.
    if (
      preview &&
      !active &&
      sharedText !== undefined &&
      sharedText !== draft.text &&
      sharedText !== unchangedSharedText
    )
      return { ...draft, autosaveError: "conflict" };
    if (
      (preview && pendingShared && draft.text === shared?.text) ||
      (pendingIsolated && draft.text === isolated?.text)
    )
      return failedDraft;
    // Keep a migration copy when legacy cleanup has yet to remove its source.
    const reusable =
      preferred &&
      "key" in preferred &&
      preferred.text !== isolated?.text &&
      (!preview || preferred.text !== shared?.text)
        ? preferred
        : null;
    const text = savePassageDraft(
      storage,
      passageKey,
      history,
      reusable === active ? active : null,
      reusable !== active ? reusable?.key : undefined,
    );
    return text === null ? failedDraft : { kind: "passage", text };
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
    return failedSource;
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
  const text = writeHistory(storage, history, {
    key: share ? HISTORY_STORAGE_KEY : isolatedKey,
    metadata,
  });
  if (text === null) return failedSource;
  if (!share) return { kind: "fixture", text };
  if (replaced) removeHistory(storage, isolatedKey, replaced.text);
  return { kind: "shared" };
}

function writeHistory(
  storage: Storage,
  history: History,
  ...destinations: { key: string; metadata?: HistoryMetadata }[]
): string | null {
  // Try every safe destination with the full timeline before dropping history.
  for (const candidate of [history, createHistory(history.present)]) {
    for (const { key, metadata } of destinations) {
      try {
        const text = serializeHistory(candidate, metadata);
        storage.setItem(key, text);
        return text;
      } catch {
        // A smaller payload or another destination may fit.
      }
    }
  }
  return null;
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
      readHistoryEnvelope(storage, RECOVERED_PASSAGE_HISTORY_STORAGE_KEY) ||
      readHistoryEnvelope(storage, RECOVERED_SHARED_PASSAGE_HISTORY_STORAGE_KEY)
    )
  ) {
    removeHistory(storage, HISTORY_STORAGE_KEY);
  }
  removeHistory(storage, key);
  clearPassageSlots(storage, passageKey);
  if (preview) {
    clearPassageSlots(storage, RECOVERED_PASSAGE_HISTORY_STORAGE_KEY);
    clearPassageSlots(storage, RECOVERED_SHARED_PASSAGE_HISTORY_STORAGE_KEY);
  }
}

function clearPassageSlots(storage: Storage, baseKey: string) {
  try {
    for (const { key, text } of passageSlots(storage, baseKey).slots.reverse())
      removeHistory(storage, key, text);
  } catch {
    // Storage access is best-effort.
  }
}
