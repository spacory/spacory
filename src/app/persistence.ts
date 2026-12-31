import { applyPatch, compare, type Operation } from "fast-json-patch";
import { uid } from "../util/uid";
import { type History, MAX_STEPS } from "./history";
import { coercePlan } from "./io";
import type { Plan } from "./schema";

/** localStorage key under which the undo history is autosaved. */
export const HISTORY_STORAGE_KEY = "spacory.history";
export const FIXTURE_HISTORY_STORAGE_KEY = "spacory.history.fixtures.live";
export const PREVIEW_FIXTURE_HISTORY_STORAGE_KEY = "spacory.history.fixtures";
export const PASSAGE_HISTORY_STORAGE_KEY = "spacory.history.passages.live";
export const PREVIEW_PASSAGE_HISTORY_STORAGE_KEY =
  "spacory.history.passages.preview";
const RECOVERED_PASSAGE_HISTORY_STORAGE_KEY =
  "spacory.history.passages.recovered";
const RECOVERED_SHARED_PASSAGE_HISTORY_STORAGE_KEY =
  "spacory.history.passages.recovered.shared";

/** The live editor and PR previews share the autosave key and envelope. */
const HISTORY_FORMAT = 3;
const PREVIEW_HISTORY_FORMAT = 4;

type FixtureSave = { key: string; revision: string | null };
type LegacySaveMetadata = {
  fixtureRevision?: string;
  replacedFixtureSave?: FixtureSave;
  liveOnly?: true;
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

function serializeHistory(
  history: History,
  metadata: LegacySaveMetadata,
): string {
  return JSON.stringify({
    format: HISTORY_FORMAT,
    toiletHistoryNormalized: true,
    // Recognize an active save even when a distinct legacy copy is added later.
    activePassageRecovery: true,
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
      fixtureRevision:
        typeof raw.fixtureRevision === "string" ? raw.fixtureRevision : null,
      replacedFixtureSave: raw.replacedFixtureSave as FixtureSave | undefined,
      activePassageRecovery: raw.activePassageRecovery === true,
      liveOnly: raw.liveOnly === true,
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
    if (typeof raw.present.meta?.updatedAt === "string")
      present.meta.updatedAt = raw.present.meta.updatedAt;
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
      key,
      history,
      source: raw.format === 2 ? history : source,
    };
  } catch {
    return null;
  }
}

type DraftSource = {
  key: string;
  text: string;
  sharedText?: string;
};
type PersistedDraft = { history: History; source: DraftSource };
type SaveResult =
  | { status: "saved"; draft: PersistedDraft }
  | { status: "stale"; draft: PersistedDraft }
  | { status: "failed" };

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
    let latest = null;
    for (const { key } of slots.reverse()) {
      const draft = readStoredHistory(storage, key);
      if (draft?.activePassageRecovery) return draft;
      latest ??= draft;
    }
    return activeRecoveryOnly ? null : latest;
  } catch {
    // Storage access is best-effort.
  }
  return null;
}

function readPassageDrafts(
  storage: Storage,
  preview: boolean,
  pendingIsolated: ReturnType<typeof readStoredHistory>,
  pendingShared: ReturnType<typeof readStoredHistory>,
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
    preferred,
    sharedText:
      preview && !active ? (pendingShared ?? recoveredShared)?.text : undefined,
  };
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

function activeRecordUnchanged(
  storage: Storage,
  key: string,
  source?: DraftSource | null,
): boolean {
  try {
    return (
      source?.key === key &&
      storage.getItem(key) === source.text &&
      storage.getItem(`${key}.1`) === null
    );
  } catch {
    return false;
  }
}

function knownSharedText(source?: DraftSource | null): string | undefined {
  // Recovering a shared copy the tab already saw leaves its fixture draft active.
  return source?.sharedText === source?.text ? undefined : source?.sharedText;
}

/** Rehydrate the current draft. Legacy keys are handled here, at the boundary. */
export function loadPersistedDraft(
  source?: DraftSource | null,
): PersistedDraft | null {
  const storage = getStorage();
  if (!storage) return null;
  const preview = isPreviewEditor();
  return activeRecordUnchanged(storage, passageHistoryKey(preview), source)
    ? null
    : readDraft(storage, preview, knownSharedText(source));
}

function readDraft(
  storage: Storage,
  preview: boolean,
  unchangedSharedText?: string,
): PersistedDraft | null {
  const key = fixtureHistoryKey(preview);
  const recoveryKey = preview
    ? RECOVERED_PASSAGE_HISTORY_STORAGE_KEY
    : passageHistoryKey(false);
  const isolated = readStoredHistory(storage, key);
  const sharedRecord = readStoredHistory(storage, HISTORY_STORAGE_KEY);
  const shared = preview && sharedRecord?.liveOnly ? null : sharedRecord;
  const sharedPassage = shared && !supportsLegacyOpenings(shared.source);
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
  const { preferred, sharedText } = readPassageDrafts(
    storage,
    preview,
    pendingIsolated ? isolated : null,
    pendingShared ? shared : null,
    unchangedSharedText,
  );
  if (preferred) return toDraft(preferred, sharedText);
  if (sharedPassage || !shared) return isolated && toDraft(isolated);

  if (
    !shared.liveOnly &&
    !historySupports(shared.source, "fixtures", hasLiveFixtures)
  ) {
    // A distinct fixture draft already occupies the destination.
    if (isolated && isolated.text !== shared.text) return toDraft(isolated);
    try {
      if (!isolated) storage.setItem(key, shared.text);
      removeHistory(storage, HISTORY_STORAGE_KEY, shared.text);
      return toDraft({ ...shared, key });
    } catch {
      return toDraft(shared);
    }
  }
  if (isolated) {
    const replaced = shared.replacedFixtureSave;
    if (replaced?.key !== key || replaced.revision !== isolated.fixtureRevision)
      return toDraft(isolated);
    removeHistory(storage, key, isolated.text);
  }
  return toDraft(shared);
}

function toDraft(
  { history, key, text }: { history: History; key: string; text: string },
  sharedText?: string,
): PersistedDraft {
  return { history, source: { key, text, sharedText } };
}

export function loadPersistedHistory(): History | null {
  return loadPersistedDraft()?.history ?? null;
}

function isPassageSlot(key: string, base: string): boolean {
  return key === base || key.startsWith(`${base}.`);
}

/** Replace one draft record. A stale proposal never reaches setItem. */
export function savePersistedHistory(
  history: History,
  source?: DraftSource | null,
): SaveResult {
  const storage = getStorage();
  if (!storage) return { status: "failed" };
  const preview = isPreviewEditor();
  const activeKey = passageHistoryKey(preview);
  try {
    let current = source;
    let loaded: PersistedDraft | null = null;
    if (!activeRecordUnchanged(storage, activeKey, source)) {
      const knownShared = knownSharedText(source);
      loaded = readDraft(storage, preview, knownShared);
      if (
        source !== undefined &&
        loaded &&
        (loaded.source.text !== source?.text ||
          (loaded.source.sharedText !== undefined &&
            loaded.source.sharedText !== source?.text &&
            loaded.source.sharedText !== knownShared))
      ) {
        // Fetch without the compatibility preference for the stale tab's
        // original draft when handing control back to the editor.
        return {
          status: "stale",
          draft: readDraft(storage, preview) ?? loaded,
        };
      }
      current = loaded?.source;
    }

    const currentKey = current?.key;
    const recovery =
      preview &&
      currentKey !== undefined &&
      isPassageSlot(currentKey, RECOVERED_PASSAGE_HISTORY_STORAGE_KEY) &&
      current?.text !== storage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY) &&
      current?.text !== storage.getItem(HISTORY_STORAGE_KEY);
    const key =
      currentKey && (isPassageSlot(currentKey, activeKey) || recovery)
        ? currentKey
        : activeKey;
    const draft = writeHistory(storage, key, history);
    if (draft) {
      if (
        current?.key === fixtureHistoryKey(preview) ||
        (current?.key === HISTORY_STORAGE_KEY &&
          readHistoryEnvelope(storage, current.key)?.liveOnly)
      )
        removeHistory(storage, current.key, current.text);
      return { status: "saved", draft };
    }

    // Older editors can overwrite legacy keys, so a passage draft needs a
    // protected destination even when it would fit in the source record.
    if (
      loaded &&
      (loaded.source.key === fixtureHistoryKey(preview) ||
        (!preview && loaded.source.key === HISTORY_STORAGE_KEY)) &&
      storage.getItem(loaded.source.key) === loaded.source.text &&
      supportsLegacyOpenings(loaded.history) &&
      supportsLegacyOpenings(history)
    ) {
      const replacement = writeHistory(storage, loaded.source.key, history);
      if (replacement) return { status: "saved", draft: replacement };
    }
    return { status: "failed" };
  } catch {
    return { status: "failed" };
  }
}

function writeHistory(
  storage: Storage,
  key: string,
  history: History,
): PersistedDraft | null {
  const metadata: LegacySaveMetadata = {};
  if (
    key === FIXTURE_HISTORY_STORAGE_KEY ||
    key === PREVIEW_FIXTURE_HISTORY_STORAGE_KEY
  ) {
    // An older shared save can mark a previous fixture revision as replaced.
    metadata.fixtureRevision = globalThis.crypto?.randomUUID?.() ?? uid("save");
  }
  if (key === HISTORY_STORAGE_KEY) {
    // A live edit made in place belongs to live even if the quota later lifts.
    metadata.liveOnly = true;
    metadata.replacedFixtureSave = readHistoryEnvelope(
      storage,
      key,
    )?.replacedFixtureSave;
  }
  const write = (candidate: History) => {
    try {
      const text = serializeHistory(candidate, metadata);
      storage.setItem(key, text);
      return toDraft({ history: candidate, key, text });
    } catch {
      return null;
    }
  };
  if (history.past.length > MAX_STEPS)
    history = { ...history, past: history.past.slice(-MAX_STEPS) };
  const full = write(history);
  if (full) return full;

  const fitSuffix = (
    candidate: History,
    stack: "past" | "future",
    saved: PersistedDraft | null = null,
  ) => {
    const steps = candidate[stack];
    let low = saved ? 1 : 0;
    // The full stack was already tried.
    let high = steps.length - 1;
    while (low <= high) {
      const count = Math.floor((low + high) / 2);
      const attempt = write({
        ...candidate,
        [stack]: steps.slice(steps.length - count),
      });
      if (attempt) {
        saved = attempt;
        low = count + 1;
      } else {
        high = count - 1;
      }
    }
    return saved;
  };

  // Both stacks store the nearest step at the end. Keep the longest Undo
  // suffix first, then use any remaining space for the nearest Redo steps.
  const undoOnly = { ...history, future: [] };
  const withUndo =
    (history.future.length ? write(undoOnly) : null) ??
    fitSuffix(undoOnly, "past");
  if (!withUndo || !history.future.length) return withUndo;

  const withRedo = { ...withUndo.history, future: history.future };
  return (
    (withUndo.history.past.length < history.past.length
      ? write(withRedo)
      : null) ?? fitSuffix(withRedo, "future", withUndo)
  );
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
      readHistoryEnvelope(
        storage,
        RECOVERED_SHARED_PASSAGE_HISTORY_STORAGE_KEY,
      ) ||
      readHistoryEnvelope(storage, HISTORY_STORAGE_KEY)?.liveOnly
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
