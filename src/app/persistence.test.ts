import type { Operation } from "fast-json-patch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commit, createHistory, type History, redo, undo } from "./history";
import {
  clearPersistedHistory,
  FIXTURE_HISTORY_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
  loadPersistedDraft,
  loadPersistedHistory,
  PASSAGE_HISTORY_STORAGE_KEY,
  PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
  PREVIEW_PASSAGE_HISTORY_STORAGE_KEY,
  savePersistedHistory,
} from "./persistence";
import {
  createInitialPlan,
  type FreeFixture,
  type PassageItem,
  type Plan,
  type Staircase,
  type StairFlight,
  type WallFixture,
} from "./schema";

/** Minimal in-memory localStorage stand-in for the node test environment. */
function makeStorage(overrides: Partial<Storage> = {}): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => map.delete(k),
    setItem: (k, v) => {
      map.set(k, v);
    },
    ...overrides,
  };
}

function planNamed(name: string, wallX: number): Plan {
  const base = createInitialPlan();
  return {
    ...base,
    meta: { ...base.meta, name },
    walls: [
      { id: "w1", a: { x: 0, y: 0 }, b: { x: wallX, y: 0 }, thickness: 10 },
    ],
    items: [],
  };
}

const undoPatch: Operation[] = [
  { op: "replace", path: "/walls/0/b/x", value: 100 },
];
const redoPatch: Operation[] = [
  { op: "replace", path: "/walls/0/b/x", value: 300 },
];

function sampleHistory(): History {
  return {
    past: [undoPatch],
    present: planNamed("current", 200),
    future: [redoPatch],
  };
}

const electrical: FreeFixture = {
  id: "electrical",
  type: "electrical",
  width: 60,
  depth: 60,
  angle: 0,
  back: { x: 150, y: 120 },
};

const passage: PassageItem = {
  id: "passage",
  type: "passage",
  thickness: 18,
  wallAttach: { wallId: "w1", offset: 10, length: 60 },
  props: {},
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("savePersistedHistory / loadPersistedHistory", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeStorage());
  });

  it("round-trips present plan and patch stacks", () => {
    savePersistedHistory(sampleHistory());
    const loaded = loadPersistedHistory();

    expect(loaded?.present.meta.name).toBe("current");
    expect(loaded?.present.walls).toEqual(sampleHistory().present.walls);
    expect(loaded?.past).toEqual([undoPatch]);
    expect(loaded?.future).toEqual([redoPatch]);
  });

  it("writes the current format to one live draft record", () => {
    savePersistedHistory(sampleHistory());
    const saved = JSON.parse(
      localStorage.getItem(PASSAGE_HISTORY_STORAGE_KEY)!,
    );
    expect(saved.format).toBe(3);
    expect(saved.present.walls).toEqual(sampleHistory().present.walls);
    expect(saved.past).toEqual([undoPatch]);
    expect(saved.future).toEqual([redoPatch]);
  });

  it("keeps the active live draft ahead of a distinct legacy recovery copy", () => {
    savePersistedHistory(sampleHistory());
    const loaded = loadPersistedDraft()!;
    const legacy = JSON.stringify({
      format: 3,
      ...createHistory({
        ...planNamed("Legacy fixture", 300),
        items: [passage],
      }),
    });
    localStorage.setItem(FIXTURE_HISTORY_STORAGE_KEY, legacy);

    expect(loadPersistedHistory()?.present.meta.name).toBe("current");
    expect(localStorage.getItem(`${PASSAGE_HISTORY_STORAGE_KEY}.1`)).toBe(
      legacy,
    );
    expect(localStorage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).toBeNull();

    const resized = commit(loaded.history, planNamed("Resized live", 500));
    expect(savePersistedHistory(resized, loaded.source).status).toBe("saved");
    expect(loadPersistedHistory()?.present.meta.name).toBe("Resized live");
    expect(localStorage.getItem(`${PASSAGE_HISTORY_STORAGE_KEY}.1`)).toBe(
      legacy,
    );
  });

  it("replaces a live legacy fixture autosave under quota and migrates it when space frees up", async () => {
    vi.stubGlobal("location", { pathname: "/spacory/" });
    const storage = localStorage;
    const fixture = {
      ...planNamed("Live fixture draft", 420),
      fixtures: [electrical],
    };
    const legacy = JSON.stringify({
      format: 3,
      fixtureRevision: "newer-fixture",
      ...commit(createHistory(planNamed("x".repeat(2048), 300)), fixture),
    });
    // The shared draft replaced an older fixture record without a revision.
    const distinct = JSON.stringify({
      format: 3,
      replacedFixtureSave: { key: FIXTURE_HISTORY_STORAGE_KEY, revision: null },
      ...createHistory(planNamed("Distinct shared draft", 300)),
    });
    const filler = "other";
    storage.setItem(FIXTURE_HISTORY_STORAGE_KEY, legacy);
    storage.setItem(HISTORY_STORAGE_KEY, distinct);
    storage.setItem(filler, "x".repeat(4096));

    const storedSize = (except?: string) => {
      let size = 0;
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)!;
        if (key !== except) size += key.length + storage.getItem(key)!.length;
      }
      return size;
    };
    const quota = storedSize();
    const setItem = storage.setItem;
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (storedSize(key) + key.length + value.length > quota)
        throw new DOMException("Full", "QuotaExceededError");
      setItem(key, value);
    });

    vi.resetModules();
    const { useApp } = await import("./store");
    const editor = useApp.getState();
    expect(editor.plan.walls[0].b.x).toBe(420);
    editor.selectWall("w1");
    editor.setSelectedWallLength(650, "a");

    expect(useApp.getState().autosaveError).toBeNull();
    expect(useApp.getState().plan.walls[0].b.x).toBe(650);
    expect(storage.getItem(PASSAGE_HISTORY_STORAGE_KEY)).toBeNull();
    const saved = storage.getItem(FIXTURE_HISTORY_STORAGE_KEY);
    expect(saved).not.toBe(legacy);
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(distinct);
    expect(loadPersistedHistory()!.past).toHaveLength(1);

    vi.resetModules();
    const { useApp: reloaded } = await import("./store");
    const lastSaved = reloaded.getState().plan;
    expect(lastSaved.walls[0].b.x).toBe(650);
    expect(lastSaved.fixtures).toEqual([electrical]);

    // Even the plan alone is too large for a replacement at this quota.
    expect(
      reloaded.getState().addWall({
        id: "x".repeat(4096),
        a: { x: 0, y: 200 },
        b: { x: 200, y: 200 },
        thickness: 10,
      }).ok,
    ).toBe(false);
    expect(reloaded.getState().autosaveError).toBe("failed");
    expect(reloaded.getState().plan).toBe(lastSaved);
    expect(storage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).toBe(saved);
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(distinct);

    storage.removeItem(filler);
    reloaded.getState().undo();
    expect(reloaded.getState().plan.walls[0].b.x).toBe(420);
    expect(reloaded.getState().autosaveError).toBeNull();
    expect(storage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(PASSAGE_HISTORY_STORAGE_KEY)).not.toBeNull();
    reloaded.getState().redo();
    expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(650);
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(distinct);
  });

  it("replaces a legacy preview fixture draft under quota without exposing it to live", () => {
    const livePath = "/spacory/";
    const previewPath = "/spacory/preview/pr-206/";
    vi.stubGlobal("location", { pathname: previewPath });
    const key = PREVIEW_FIXTURE_HISTORY_STORAGE_KEY;
    const initial = {
      ...planNamed("Legacy draft", 420),
      fixtures: [electrical],
    };
    const storage = localStorage;
    const legacy = JSON.stringify({ format: 3, ...createHistory(initial) });
    storage.setItem(key, legacy);

    // The resized draft fits as a replacement with no room for a second record.
    const setItem = storage.setItem;
    const quota = legacy.length + 256;
    const write = vi
      .spyOn(storage, "setItem")
      .mockImplementation((target, value) => {
        const previous = storage.getItem(target)?.length ?? 0;
        if (value.length + storage.getItem(key)!.length - previous > quota)
          throw new DOMException("Full", "QuotaExceededError");
        setItem(target, value);
      });

    const loaded = loadPersistedDraft()!;
    expect(loaded.source.key).toBe(key);
    const next = commit(loaded.history, {
      ...initial,
      walls: planNamed("", 650).walls,
    });
    expect(savePersistedHistory(next, loaded.source).status).toBe("saved");
    const saved = storage.getItem(key);
    expect(saved).not.toBe(legacy);
    expect(storage.getItem(PREVIEW_PASSAGE_HISTORY_STORAGE_KEY)).toBeNull();
    const reloaded = loadPersistedHistory()!;
    expect(reloaded.present.walls[0].b.x).toBe(650);
    expect(reloaded.present.fixtures).toEqual([electrical]);
    expect(undo(reloaded).present.walls[0].b.x).toBe(420);

    write.mockRestore();
    vi.stubGlobal("location", { pathname: livePath });
    expect(loadPersistedHistory()).toBeNull();
    clearPersistedHistory();
    expect(storage.getItem(key)).toBe(saved);

    vi.stubGlobal("location", { pathname: previewPath });
    const current = loadPersistedDraft()!;
    expect(
      savePersistedHistory(undo(current.history), current.source).status,
    ).toBe("saved");
    expect(storage.getItem(key)).toBeNull();
    expect(storage.getItem(PREVIEW_PASSAGE_HISTORY_STORAGE_KEY)).not.toBeNull();
    expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(420);
  });

  it.each([
    "reload",
    "next edit",
  ])("retries interrupted fixture cleanup on %s before it consumes quota", (trigger) => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-206/" });
    const storage = localStorage;
    const fixtureKey = PREVIEW_FIXTURE_HISTORY_STORAGE_KEY;
    const activeKey = PREVIEW_PASSAGE_HISTORY_STORAGE_KEY;
    const legacy = JSON.stringify({
      format: 3,
      ...createHistory({
        ...planNamed("Legacy fixture", 420),
        fixtures: [electrical],
      }),
    });
    storage.setItem(fixtureKey, legacy);

    const removeItem = storage.removeItem;
    const cleanup = vi
      .spyOn(storage, "removeItem")
      .mockImplementation((key) => {
        if (key === fixtureKey) throw new Error("Interrupted after writing");
        removeItem(key);
      });
    const loaded = loadPersistedDraft()!;
    const saved = savePersistedHistory(
      commit(loaded.history, {
        ...loaded.history.present,
        walls: planNamed("", 650).walls,
      }),
      loaded.source,
    );
    if (saved.status !== "saved") throw new Error("Protected save failed");
    expect(storage.getItem(fixtureKey)).toBe(legacy);

    // A successful edit while cleanup is still blocked must carry the
    // fingerprint forward, including when the same tab skips rehydration.
    const resized = commit(saved.draft.history, {
      ...saved.draft.history.present,
      walls: planNamed("", 800).walls,
    });
    const later = savePersistedHistory(resized, saved.draft.source);
    if (later.status !== "saved") throw new Error("Protected edit failed");
    expect(storage.getItem(fixtureKey)).toBe(legacy);

    const quota = legacy.length + storage.getItem(activeKey)!.length;
    const setItem = storage.setItem;
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (value.length + (storage.getItem(fixtureKey)?.length ?? 0) > quota)
        throw new DOMException("Full", "QuotaExceededError");
      setItem(key, value);
    });
    cleanup.mockRestore();
    const current = trigger === "reload" ? loadPersistedDraft()! : later.draft;
    if (trigger === "reload") expect(storage.getItem(fixtureKey)).toBeNull();
    const renamed = commit(current.history, {
      ...current.history.present,
      meta: { ...current.history.present.meta, name: "x".repeat(300) },
    });
    expect(savePersistedHistory(renamed, current.source).status).toBe("saved");
    expect(storage.getItem(fixtureKey)).toBeNull();
    expect(loadPersistedHistory()).toEqual(renamed);
  });

  it("preserves a different legacy fixture record after interrupted live cleanup", () => {
    const storage = localStorage;
    const fixtureKey = FIXTURE_HISTORY_STORAGE_KEY;
    const fixtureRecord = (name: string, length: number) =>
      JSON.stringify({
        format: 3,
        ...createHistory({
          ...planNamed(name, length),
          fixtures: [electrical],
        }),
      });
    storage.setItem(fixtureKey, fixtureRecord("Legacy fixture", 420));
    const cleanup = vi
      .spyOn(storage, "removeItem")
      .mockImplementationOnce(() => {
        throw new Error("Interrupted after writing");
      });
    const loaded = loadPersistedDraft()!;
    const renamed = commit(loaded.history, planNamed("Saved live draft", 650));
    expect(savePersistedHistory(renamed, loaded.source).status).toBe("saved");
    expect(cleanup).toHaveBeenCalledWith(fixtureKey);

    const distinct = fixtureRecord("Distinct fixture draft", 500);
    storage.setItem(fixtureKey, distinct);
    const active = loadPersistedDraft()!;
    expect(active.history).toEqual(renamed);
    expect(
      savePersistedHistory(undo(active.history), active.source).status,
    ).toBe("saved");
    expect(storage.getItem(fixtureKey)).toBe(distinct);
    storage.removeItem(PASSAGE_HISTORY_STORAGE_KEY);
    expect(loadPersistedHistory()?.present.meta.name).toBe(
      "Distinct fixture draft",
    );
  });

  it("keeps a legacy shared draft intact when live cannot save to an isolated key", () => {
    const storage = localStorage;
    const initial = {
      ...planNamed("Legacy shared draft", 420),
      fixtures: [electrical],
    };
    const legacy = JSON.stringify({ format: 3, ...createHistory(initial) });
    storage.setItem(HISTORY_STORAGE_KEY, legacy);

    // A replacement in the shared key would fit, but neither a temporary
    // fixture copy nor the protected save can fit alongside the shared draft.
    const setItem = storage.setItem;
    const quota = legacy.length + 256;
    const write = vi
      .spyOn(storage, "setItem")
      .mockImplementation((key, value) => {
        const previous = storage.getItem(key)?.length ?? 0;
        if (legacy.length - previous + value.length > quota)
          throw new DOMException("Full", "QuotaExceededError");
        setItem(key, value);
      });

    const loaded = loadPersistedDraft()!;
    expect(loaded.source.key).toBe(HISTORY_STORAGE_KEY);
    const next = commit(loaded.history, {
      ...loaded.history.present,
      walls: planNamed("", 650).walls,
    });
    expect(savePersistedHistory(next, loaded.source)).toEqual({
      status: "failed",
    });
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(legacy);
    expect(storage.length).toBe(1);
    expect(loadPersistedHistory()).toEqual(loaded.history);

    write.mockRestore();
    expect(savePersistedHistory(next, loaded.source).status).toBe("saved");
    const saved = storage.getItem(PASSAGE_HISTORY_STORAGE_KEY);
    expect(saved).not.toBeNull();

    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-206/" });
    loadPersistedHistory();
    expect(storage.getItem(PASSAGE_HISTORY_STORAGE_KEY)).toBe(saved);
    vi.stubGlobal("location", { pathname: "/spacory/" });
    expect(loadPersistedHistory()).toEqual(next);
  });

  it.each([
    [false, FIXTURE_HISTORY_STORAGE_KEY, PASSAGE_HISTORY_STORAGE_KEY],
    [
      true,
      PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
      PREVIEW_PASSAGE_HISTORY_STORAGE_KEY,
    ],
  ] as const)("requires protected storage for passages in every history direction (preview: %s)", (preview, key, activeKey) => {
    vi.stubGlobal("location", {
      pathname: preview ? "/spacory/preview/pr-206/" : "/spacory/",
    });
    const initial = {
      ...planNamed("Legacy fixture draft", 420),
      fixtures: [electrical],
    };
    const legacy = JSON.stringify({ format: 3, ...createHistory(initial) });
    const storage = localStorage;
    storage.setItem(key, legacy);
    const loaded = loadPersistedDraft()!;
    const setItem = storage.setItem;
    const write = vi
      .spyOn(storage, "setItem")
      .mockImplementation((target, value) => {
        if (storage.getItem(target) === null)
          throw new DOMException("Full", "QuotaExceededError");
        setItem(target, value);
      });
    const placed = commit(loaded.history, { ...initial, items: [passage] });
    const removed = commit(placed, initial);
    const undone = undo(placed);
    for (const history of [placed, removed, undone]) {
      expect(savePersistedHistory(history, loaded.source).status).toBe(
        "failed",
      );
      expect(storage.getItem(key)).toBe(legacy);
    }

    write.mockRestore();
    expect(savePersistedHistory(placed, loaded.source).status).toBe("saved");
    expect(storage.getItem(activeKey)).not.toBeNull();
    // An old tab can still write its fixture key after the retry.
    storage.setItem(key, legacy);
    expect(loadPersistedHistory()?.present.items).toEqual([passage]);
  });

  it("preserves the patch order when saving a legacy format 4 draft", () => {
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 4, ...sampleHistory() }),
    );
    const loaded = loadPersistedHistory()!;
    expect(loaded.present.walls).toEqual(sampleHistory().present.walls);
    expect(undo(loaded).present.walls[0].b.x).toBe(100);
    expect(redo(loaded).present.walls[0].b.x).toBe(300);
    savePersistedHistory(loaded);
    const shared = JSON.parse(
      localStorage.getItem(PASSAGE_HISTORY_STORAGE_KEY)!,
    );
    expect(shared.format).toBe(3);
    expect(shared.past).toEqual([undoPatch]);
    expect(shared.future).toEqual([redoPatch]);
  });

  it("saves preview-only Redo in the preview record and retains the live draft", () => {
    const shared = sampleHistory();
    savePersistedHistory(shared);
    const liveSave = localStorage.getItem(PASSAGE_HISTORY_STORAGE_KEY);
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const undone = undo(
      commit(shared, {
        ...shared.present,
        fixtures: [electrical],
      }),
    );
    savePersistedHistory(undone);

    expect(localStorage.getItem(PASSAGE_HISTORY_STORAGE_KEY)).toBe(liveSave);
    expect(
      localStorage.getItem(PREVIEW_PASSAGE_HISTORY_STORAGE_KEY),
    ).not.toBeNull();
    const reloaded = loadPersistedHistory()!;
    expect(reloaded.future).toEqual(undone.future);
    expect(redo(reloaded).present.fixtures).toEqual([electrical]);
    savePersistedHistory(createHistory(reloaded.present));
    expect(localStorage.length).toBe(2);
    expect(loadPersistedHistory()?.future).toEqual([]);
  });

  it.each([
    "current plan",
    "undo",
    "redo",
  ])("keeps a preview passage in the %s out of the live save", (location) => {
    const shared = sampleHistory();
    savePersistedHistory(shared);
    const liveSave = localStorage.getItem(HISTORY_STORAGE_KEY);
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const placed = commit(shared, { ...shared.present, items: [passage] });
    const history =
      location === "undo"
        ? commit(placed, shared.present)
        : location === "redo"
          ? undo(placed)
          : placed;
    savePersistedHistory(history);
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(liveSave);
    // An older same-origin preview only knows the fixture draft key.
    const olderPreview = JSON.stringify({
      format: 3,
      ...createHistory(planNamed("Older preview edit", 450)),
    });
    localStorage.setItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY, olderPreview);
    const saved = loadPersistedHistory()!;
    const withPassage =
      location === "undo"
        ? undo(saved)
        : location === "redo"
          ? redo(saved)
          : saved;
    expect(withPassage.present.items).toEqual([passage]);
    expect(localStorage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY)).toBe(
      olderPreview,
    );

    vi.stubGlobal("location", { pathname: "/spacory/" });
    const live = loadPersistedHistory()!;
    expect(live.present.items).toEqual([]);
    expect(live.past).toEqual(shared.past);
    expect(live.future).toEqual(shared.future);
  });

  it("recovers a shared passage redo for the preview when live already has a fixture draft", () => {
    const storage = localStorage;
    const live = createHistory({
      ...planNamed("Live fixture draft", 500),
      fixtures: [electrical],
    });
    savePersistedHistory(live);
    const liveSave = localStorage.getItem(FIXTURE_HISTORY_STORAGE_KEY);
    const preview = createHistory(planNamed("Previous passage preview", 300));
    const undone = undo(
      commit(preview, { ...preview.present, items: [passage] }),
    );
    const legacy = JSON.stringify({ format: 3, ...undone });
    storage.setItem(HISTORY_STORAGE_KEY, legacy);

    const write = vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
      throw new Error("QuotaExceededError");
    });
    const liveDraft = {
      meta: { name: "Live fixture draft" },
      fixtures: [electrical],
    };
    expect(loadPersistedHistory()?.present).toMatchObject(liveDraft);
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(legacy);
    write.mockRestore();
    expect(loadPersistedHistory()?.present).toMatchObject(liveDraft);
    expect(localStorage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).toBe(liveSave);
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBeNull();
    savePersistedHistory(createHistory(planNamed("New live plan", 600)));

    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const { history: recovered, source } = loadPersistedDraft()!;
    expect(recovered.present.meta.name).toBe("Previous passage preview");
    expect(redo(recovered).present.items).toEqual([passage]);

    const replacement = createHistory(planNamed("New preview plan", 420));
    const shared = localStorage.getItem(HISTORY_STORAGE_KEY);
    savePersistedHistory(replacement, source);
    expect(loadPersistedHistory()?.present.meta.name).toBe("New preview plan");
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(shared);
  });

  it.each([
    "passage",
    "fixture",
  ] as const)("updates an existing live %s draft when there is no quota to recover an older preview", (kind) => {
    vi.stubGlobal("location", { pathname: "/spacory/" });
    const storage = localStorage;
    const live = planNamed("Live draft", 500);
    savePersistedHistory(
      createHistory(
        kind === "passage"
          ? { ...live, items: [passage] }
          : { ...live, fixtures: [electrical] },
      ),
    );
    const loaded = loadPersistedDraft()!;
    const preview = createHistory({
      ...planNamed("Legacy preview", 300),
      items: [passage],
    });
    const legacy = JSON.stringify({ format: 3, ...preview });
    storage.setItem(HISTORY_STORAGE_KEY, legacy);
    const setItem = storage.setItem;
    const write = vi
      .spyOn(storage, "setItem")
      .mockImplementation((key, value) => {
        if (storage.getItem(key) === null)
          throw new Error("QuotaExceededError");
        setItem(key, value);
      });

    const resized = {
      ...planNamed("Live wall edit", 650),
      items: loaded.history.present.items,
    };
    savePersistedHistory(
      kind === "passage"
        ? commit(loaded.history, resized)
        : createHistory(resized),
      loaded.source,
    );

    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(legacy);
    expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(650);
    write.mockRestore();
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    expect(loadPersistedHistory()?.present.meta.name).toBe("Legacy preview");
  });

  it("keeps the newer passage draft active when a stale passage tab edits a wall", () => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const first = createHistory({
      ...planNamed("Preview", 200),
      items: [passage],
    });
    savePersistedHistory(first);
    const stale = loadPersistedDraft()!;
    const current = loadPersistedDraft()!;
    const second: PassageItem = {
      ...passage,
      id: "second-passage",
      wallAttach: { ...passage.wallAttach, offset: 90 },
    };
    savePersistedHistory(
      commit(current.history, {
        ...current.history.present,
        items: [passage, second],
      }),
      current.source,
    );
    const edited = { ...planNamed("Stale wall edit", 230), items: [passage] };

    const blocked = savePersistedHistory(
      commit(stale.history, edited),
      stale.source,
    );

    const latest = loadPersistedHistory()!;
    expect(latest.present.items).toEqual([passage, second]);
    expect(latest.present.walls[0].b.x).toBe(200);
    expect(blocked).toMatchObject({
      status: "stale",
      draft: { history: latest },
    });
    savePersistedHistory(commit(stale.history, edited), stale.source);
    expect(loadPersistedHistory()?.present.items).toEqual([passage, second]);
  });

  it("moves a legacy isolated passage save before an older preview can replace it", () => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const preview = createHistory({
      ...planNamed("Previous isolated preview", 300),
      items: [passage],
    });
    localStorage.setItem(
      PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...preview }),
    );
    expect(loadPersistedHistory()?.present.items).toEqual([passage]);
    localStorage.setItem(
      PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...sampleHistory() }),
    );
    expect(loadPersistedHistory()?.present.items).toEqual([passage]);
  });

  it("retains the recovered preview destination after a failed migration and a wall edit that clears Redo", () => {
    const storage = localStorage;
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const base = createHistory(planNamed("Preview", 300));
    const legacy = undo(commit(base, { ...base.present, items: [passage] }));
    storage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...legacy }),
    );
    const write = vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
      throw new Error("QuotaExceededError");
    });
    const loaded = loadPersistedDraft()!;
    expect(redo(loaded.history).present.items).toEqual([passage]);
    write.mockRestore();

    savePersistedHistory(
      commit(loaded.history, planNamed("Resized preview wall", 420)),
      loaded.source,
    );

    expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(420);
    expect(loadPersistedHistory()?.future).toEqual([]);
    vi.stubGlobal("location", { pathname: "/spacory/" });
    expect(loadPersistedHistory()).toBeNull();
  });

  it("rehydrates the latest recovered save from a still-open legacy preview", () => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    for (const width of [300, 420]) {
      const base = createHistory(planNamed("Legacy preview", width));
      const saved = commit(base, { ...base.present, items: [passage] });
      localStorage.setItem(
        HISTORY_STORAGE_KEY,
        JSON.stringify({ format: 3, ...saved }),
      );
      expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(width);
      expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBeNull();
    }
  });

  it.each([
    "full history fits in the recovered slot",
    "only the current plan fits in the recovered slot",
    "the active recovery marker puts the current plan over quota",
  ] as const)("autosaves a recovered fixture under quota when %s", async (condition) => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const storage = localStorage;
    const shared = JSON.stringify({
      format: 3,
      ...createHistory({
        ...planNamed(`Shared preview ${"x".repeat(4096)}`, 300),
        items: [passage],
      }),
    });
    const fixture = JSON.stringify({
      format: 3,
      ...createHistory({
        ...planNamed("Fixture preview", 420),
        items: [passage],
      }),
    });
    const quota = shared.length + 2 * fixture.length + 256;
    const setItem = storage.setItem;
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      let size = value.length;
      for (let i = 0; i < storage.length; i++) {
        const existing = storage.key(i)!;
        if (existing !== key) size += storage.getItem(existing)!.length;
      }
      if (size > quota) throw new Error("QuotaExceededError");
      setItem(key, value);
    });
    storage.setItem(HISTORY_STORAGE_KEY, shared);
    storage.setItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY, fixture);

    const loaded = loadPersistedDraft();
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(shared);
    expect(storage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY)).toBeNull();
    expect(loaded?.history.present.walls[0].b.x).toBe(420);
    expect(loaded?.source).toEqual({
      key: "spacory.history.passages.recovered",
      text: fixture,
      sharedText: shared,
    });

    vi.resetModules();
    const { useApp } = await import("./store");
    const editor = useApp.getState();
    expect(editor.plan.walls[0].b.x).toBe(420);
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(shared);

    editor.beginLiveDrag();
    editor.moveWallEndpointLive({ wallId: "w1", end: "b" }, { x: 1000, y: 0 });

    // Fill the same storage budget after recovery so it has just enough space
    // for the designated payload. Keep the cap and filler through reload.
    const currentOnly = {
      format: 3,
      toiletHistoryNormalized: true,
      ...createHistory(useApp.getState().plan),
    };
    const currentOnlySize = JSON.stringify(currentOnly).length;
    const activeCurrentOnlySize = JSON.stringify({
      ...currentOnly,
      activePassageRecovery: true,
    }).length;
    const available = {
      "full history fits in the recovered slot":
        fixture.length + currentOnlySize,
      "only the current plan fits in the recovered slot": activeCurrentOnlySize,
      "the active recovery marker puts the current plan over quota":
        currentOnlySize,
    }[condition];
    storage.setItem("other", "x".repeat(quota - shared.length - available));

    editor.commitPlan();

    vi.resetModules();
    const { useApp: reloaded } = await import("./store");
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(shared);

    if (
      condition ===
      "the active recovery marker puts the current plan over quota"
    ) {
      expect(reloaded.getState().plan.walls[0].b.x).toBe(420);
      expect(storage.getItem("spacory.history.passages.recovered")).toBe(
        fixture,
      );
      expect(useApp.getState().autosaveError).toBe("failed");
      expect(useApp.getState().plan.walls[0].b.x).toBe(420);

      storage.removeItem("other");
      editor.beginLiveDrag();
      editor.moveWallEndpointLive(
        { wallId: "w1", end: "b" },
        { x: 1000, y: 0 },
      );
      editor.commitPlan();
      expect(useApp.getState().autosaveError).toBeNull();
      expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(1000);
    } else {
      expect(reloaded.getState().plan.walls[0].b.x).toBe(1000);
      reloaded.getState().undo();
      expect(reloaded.getState().plan.walls[0].b.x).toBe(
        condition === "full history fits in the recovered slot" ? 420 : 1000,
      );
      expect(useApp.getState().autosaveError).toBeFalsy();
    }
  });

  it("keeps an in-place autosave active as distinct legacy drafts are recovered", () => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const storage = localStorage;
    const fixture = { ...planNamed("Fixture preview", 420), items: [passage] };
    storage.setItem(
      PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...createHistory(fixture) }),
    );
    const loaded = loadPersistedDraft()!;
    const setItem = storage.setItem;
    const write = vi
      .spyOn(storage, "setItem")
      .mockImplementation((key, value) => {
        if (key === "spacory.history.passages.preview")
          throw new Error("QuotaExceededError");
        setItem(key, value);
      });
    savePersistedHistory(
      commit(loaded.history, { ...fixture, walls: planNamed("", 1000).walls }),
      loaded.source,
    );
    write.mockRestore();

    const shared = JSON.stringify({
      format: 3,
      ...createHistory({
        ...planNamed("Legacy shared", 300),
        items: [passage],
      }),
    });
    const isolated = JSON.stringify({
      format: 3,
      ...createHistory({
        ...planNamed("Legacy fixture", 500),
        items: [passage],
      }),
    });
    storage.setItem(HISTORY_STORAGE_KEY, shared);
    storage.setItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY, isolated);

    const active = loadPersistedDraft()!;
    expect(active.history.present.walls[0].b.x).toBe(1000);
    savePersistedHistory(
      commit(active.history, { ...fixture, walls: planNamed("", 1100).walls }),
      active.source,
    );
    expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(1100);
    const recovered = [
      storage.getItem("spacory.history.passages.recovered.1"),
      storage.getItem("spacory.history.passages.recovered.shared"),
    ];
    expect(recovered).toContain(shared);
    expect(recovered).toContain(isolated);
  });

  it.each([
    "one step",
    "shared copy first",
    "fixture copy first",
  ] as const)("prefers the shared draft after recovery in %s", (order) => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const storage = localStorage;
    const legacy = (name: string, width: number) =>
      JSON.stringify({
        format: 3,
        ...createHistory({ ...planNamed(name, width), items: [passage] }),
      });
    const fixture = legacy(`Fixture ${"x".repeat(4096)}`, 420);
    const shared = legacy("Newer shared", 950);
    storage.setItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY, fixture);
    storage.setItem(HISTORY_STORAGE_KEY, shared);

    if (order !== "one step") {
      const fixtureBlocked = order === "shared copy first";
      const blocked = fixtureBlocked ? fixture : shared;
      const blockedKey = fixtureBlocked
        ? PREVIEW_FIXTURE_HISTORY_STORAGE_KEY
        : HISTORY_STORAGE_KEY;
      const copiedKey = fixtureBlocked
        ? HISTORY_STORAGE_KEY
        : PREVIEW_FIXTURE_HISTORY_STORAGE_KEY;
      const setItem = storage.setItem;
      const write = vi
        .spyOn(storage, "setItem")
        .mockImplementation((key, value) => {
          if (value === blocked) throw new Error("QuotaExceededError");
          setItem(key, value);
        });
      loadPersistedDraft();
      expect(storage.getItem(blockedKey)).toBe(blocked);
      expect(storage.getItem(copiedKey)).toBeNull();
      write.mockRestore();
    }

    expect(loadPersistedDraft()?.history.present.walls[0].b.x).toBe(950);
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY)).toBeNull();
    const drafts = Array.from({ length: storage.length }, (_, i) =>
      storage.getItem(storage.key(i)!),
    );
    expect(drafts).toHaveLength(2);
    expect(drafts).toEqual(expect.arrayContaining([fixture, shared]));
  });

  it.each([
    HISTORY_STORAGE_KEY,
    PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
  ])("retries cleanup of %s without writing another recovery copy", (key) => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const storage = localStorage;
    const legacy = JSON.stringify({
      format: 3,
      ...createHistory({
        ...planNamed("Fixture preview", 420),
        items: [passage],
      }),
    });
    storage.setItem(key, legacy);
    const recoveryKey =
      key === HISTORY_STORAGE_KEY
        ? "spacory.history.passages.recovered.shared"
        : "spacory.history.passages.recovered";
    vi.spyOn(storage, "removeItem").mockImplementationOnce(() => {
      throw new Error("Cleanup failed");
    });
    const write = vi.spyOn(storage, "setItem");

    expect(loadPersistedHistory()?.present.meta.name).toBe("Fixture preview");
    expect(storage.getItem(key)).toBe(legacy);
    expect(storage.getItem(recoveryKey)).toBe(legacy);

    expect(loadPersistedHistory()?.present.meta.name).toBe("Fixture preview");
    expect(storage.getItem(key)).toBeNull();
    expect(write).toHaveBeenCalledExactlyOnceWith(recoveryKey, legacy);
  });

  it.each([
    HISTORY_STORAGE_KEY,
    PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
  ])("recovers a legacy passage from %s without replacing the active preview", (key) => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const active = createHistory({
      ...planNamed("Active preview", 420),
      items: [passage],
    });
    savePersistedHistory(active);
    const loaded = loadPersistedDraft()!;
    const legacy = createHistory({
      ...planNamed("Legacy preview", 300),
      items: [passage],
    });
    const savedLegacy = JSON.stringify({ format: 3, ...legacy });
    localStorage.setItem(key, savedLegacy);

    expect(loadPersistedHistory()?.present.meta.name).toBe("Active preview");
    expect(localStorage.getItem(key)).toBeNull();
    const recoveryKey =
      key === HISTORY_STORAGE_KEY
        ? "spacory.history.passages.recovered.shared"
        : "spacory.history.passages.recovered";
    expect(localStorage.getItem(recoveryKey)).toBe(savedLegacy);

    const saved = savePersistedHistory(
      commit(loaded.history, planNamed("Resized active preview", 480)),
      loaded.source,
    );
    expect(saved.status).toBe("saved");
    expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(480);
  });

  it("migrates a passage saved to the legacy fixture slot after a preview tab opened", () => {
    const shared = sampleHistory();
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...shared }),
    );
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const loaded = loadPersistedDraft()!;
    const legacy = commit(shared, { ...shared.present, items: [passage] });
    localStorage.setItem(
      PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...legacy }),
    );

    savePersistedHistory(
      commit(loaded.history, planNamed("Wall edit", 480)),
      loaded.source,
    );

    expect(loadPersistedHistory()?.present.items).toEqual([passage]);
    expect(
      localStorage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY),
    ).toBeNull();
  });

  it.each([
    ["shared", HISTORY_STORAGE_KEY],
    ["fixture", PREVIEW_FIXTURE_HISTORY_STORAGE_KEY],
  ] as const)("reports a conflict when a stale %s tab edits a wall after another tab adds a passage", (kind, key) => {
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-201/" });
    const initial = sampleHistory();
    const draft =
      kind === "fixture"
        ? commit(initial, { ...initial.present, fixtures: [electrical] })
        : initial;
    localStorage.setItem(key, JSON.stringify({ format: 3, ...draft }));
    const original = localStorage.getItem(key);
    const passageTab = loadPersistedDraft()!;
    const wallTab = loadPersistedDraft()!;
    expect(wallTab.source.key).toBe(key);
    savePersistedHistory(
      commit(passageTab.history, {
        ...passageTab.history.present,
        items: [passage],
      }),
      passageTab.source,
    );
    const wallEdit = commit(wallTab.history, planNamed("Wall edit", 480));
    const blocked = savePersistedHistory(wallEdit, wallTab.source);
    expect(blocked.status).toBe("stale");
    expect(savePersistedHistory(wallEdit, wallTab.source)).toEqual(blocked);

    expect(loadPersistedHistory()?.present.items).toEqual([passage]);
    expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(200);
    expect(localStorage.getItem(key)).toBe(
      kind === "fixture" ? null : original,
    );
  });

  it("keeps later live edits across the upgrade while a preview can resume its fixture draft", () => {
    const shared = sampleHistory();
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...shared }),
    );
    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-170/" });
    const draft = undo(
      commit(shared, { ...shared.present, fixtures: [electrical] }),
    );
    localStorage.setItem(
      PREVIEW_FIXTURE_HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...draft }),
    );
    const isolated = localStorage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY);
    expect(isolated).not.toBeNull();
    vi.stubGlobal("location", { pathname: "/spacory/" });
    const liveEdit = commit(shared, planNamed("Extended live wall", 460));
    // The deployed live editor writes format 3 without preview metadata.
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...liveEdit }),
    );
    const live = loadPersistedHistory()!;
    expect(live.present.walls[0].b.x).toBe(460);
    savePersistedHistory(
      commit(live, {
        ...live.present,
        meta: { ...live.present.meta, name: "Renamed live plan" },
      }),
    );
    const liveSave = localStorage.getItem(PASSAGE_HISTORY_STORAGE_KEY);
    expect(localStorage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY)).toBe(
      isolated,
    );

    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-170/" });
    const resumed = loadPersistedHistory()!;
    expect(redo(resumed).present.fixtures).toEqual([electrical]);
    savePersistedHistory(
      commit(resumed, {
        ...resumed.present,
        meta: { ...resumed.present.meta, name: "Renamed preview plan" },
      }),
    );
    expect(loadPersistedHistory()?.present.meta.name).toBe(
      "Renamed preview plan",
    );
    expect(localStorage.getItem(PASSAGE_HISTORY_STORAGE_KEY)).toBe(liveSave);
    clearPersistedHistory();
    expect(
      localStorage.getItem(PREVIEW_FIXTURE_HISTORY_STORAGE_KEY),
    ).toBeNull();
    expect(localStorage.getItem(PASSAGE_HISTORY_STORAGE_KEY)).toBe(liveSave);
  });

  it("honors a committed shared save when deleting the replaced fixture history is interrupted", () => {
    const storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
    const removeItem = vi.spyOn(storage, "removeItem");
    const isolated = createHistory({
      ...planNamed("Earlier fixture plan", 200),
      fixtures: [electrical],
    });
    const stale = JSON.stringify({
      format: 3,
      fixtureRevision: "old-fixture",
      ...isolated,
    });
    storage.setItem(FIXTURE_HISTORY_STORAGE_KEY, stale);
    expect(stale).not.toBeNull();
    removeItem.mockImplementation(() => {
      throw new Error("Interrupted after writing");
    });

    const replacement = createHistory(planNamed("Replacement", 410));
    storage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 3,
        replacedFixtureSave: {
          key: FIXTURE_HISTORY_STORAGE_KEY,
          revision: "old-fixture",
        },
        ...replacement,
      }),
    );
    expect(storage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).toBe(stale);
    const restored = loadPersistedHistory()!;
    expect(restored.present.walls[0].b.x).toBe(410);
    expect(restored.present.fixtures).toBeUndefined();
    expect(storage.getItem(FIXTURE_HISTORY_STORAGE_KEY)).toBe(stale);

    const newerDraft = commit(restored, {
      ...restored.present,
      fixtures: [electrical],
    });
    savePersistedHistory(newerDraft);
    expect(loadPersistedHistory()?.present.fixtures).toEqual([electrical]);
    expect(loadPersistedHistory()?.present.walls[0].b.x).toBe(410);
  });

  it.each([
    3, 4,
  ])("moves a format %d autosave with preview-only Redo out of the shared key", (format) => {
    const shared = sampleHistory();
    const undone = undo(
      commit(shared, { ...shared.present, fixtures: [electrical] }),
    );
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format, ...undone }),
    );
    const reloaded = loadPersistedHistory()!;
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBeNull();
    expect(reloaded.past).toEqual(undone.past);
    expect(redo(reloaded).present.fixtures).toEqual([electrical]);
    expect(loadPersistedHistory()?.future).toEqual(undone.future);
  });

  it("keeps nested fixture edits in both history directions in the same live record", () => {
    const wallSink: WallFixture = {
      id: "sink",
      type: "sink",
      depth: 60,
      side: 1,
      wallAttach: { wallId: "w1", offset: 75, length: 60 },
    };
    const independentSink = {
      ...electrical,
      id: wallSink.id,
      type: wallSink.type,
    };
    const plan = { ...planNamed("Sink", 300), fixtures: [wallSink] };
    const safe = commit(createHistory(plan), {
      ...plan,
      fixtures: [
        { ...wallSink, wallAttach: { ...wallSink.wallAttach, offset: 95 } },
      ],
    });
    savePersistedHistory(safe);
    expect(localStorage.getItem(PASSAGE_HISTORY_STORAGE_KEY)).not.toBeNull();
    expect(loadPersistedHistory()?.past).toEqual(safe.past);

    const detached = commit(safe, { ...plan, fixtures: [independentSink] });
    for (const unsafe of [detached, undo(detached), commit(detached, plan)]) {
      savePersistedHistory(unsafe);
      expect(localStorage.length).toBe(1);
      const restored = loadPersistedHistory();
      expect(restored?.past).toEqual(unsafe.past);
      expect(restored?.future).toEqual(unsafe.future);
    }
  });

  it("restores fixed toilet geometry from preview data and its saved undo patches", () => {
    const plan = planNamed("Bathroom", 300);
    const fixed: WallFixture = {
      id: "toilet",
      type: "toilet",
      depth: 70,
      side: 1,
      wallAttach: { wallId: "w1", offset: 100, length: 40 },
    };
    const legacy = {
      ...fixed,
      depth: 80,
      wallAttach: { ...fixed.wallAttach, offset: 85, length: 70 },
    };
    const edited = {
      ...legacy,
      depth: 90,
      wallAttach: { ...legacy.wallAttach, offset: 75, length: 90 },
    };
    const first = commit(createHistory(plan), { ...plan, fixtures: [legacy] });
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 3,
        ...commit(first, { ...plan, fixtures: [edited] }),
      }),
    );

    const restored = loadPersistedHistory()!;
    expect(restored.present.fixtures).toEqual([fixed]);
    const previous = undo(restored);
    expect(previous.present.fixtures).toEqual([fixed]);
    expect(redo(previous).present.fixtures).toEqual([fixed]);
  });

  it("preserves toilet centers in both directions across a preview autosave reload", () => {
    const plan = planNamed("Bathroom", 300);
    const toilet: WallFixture = {
      id: "toilet",
      type: "toilet",
      depth: 80,
      side: 1,
      wallAttach: { wallId: "w1", offset: 115, length: 70 },
    };
    const present = { ...plan, fixtures: [toilet] };
    const moveTo = (offset: number): Operation[] => [
      { op: "replace", path: "/fixtures/0/wallAttach/offset", value: offset },
    ];
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 3,
        present,
        past: [moveTo(85)],
        future: [moveTo(145)],
      }),
    );

    const restored = loadPersistedHistory()!;
    const fixedAt = (offset: number) => [
      {
        ...toilet,
        depth: 70,
        wallAttach: { ...toilet.wallAttach, offset, length: 40 },
      },
    ];
    expect(restored.present.fixtures).toEqual(fixedAt(130));
    const undone = undo(restored);
    expect(undone.present.fixtures).toEqual(fixedAt(100));
    savePersistedHistory(undone);
    const reloaded = loadPersistedHistory()!;
    expect(redo(reloaded).present.fixtures).toEqual(fixedAt(130));
    expect(redo(redo(reloaded)).present.fixtures).toEqual(fixedAt(160));
  });

  it("migrates a deleted toilet and its earlier moves even when the current plan has none", () => {
    const plan = planNamed("Bathroom", 300);
    const toilet: WallFixture = {
      id: "toilet",
      type: "toilet",
      depth: 80,
      side: 1,
      wallAttach: { wallId: "w1", offset: 85, length: 70 },
    };
    const placed = commit(createHistory(plan), { ...plan, fixtures: [toilet] });
    const moved = commit(placed, {
      ...plan,
      fixtures: [
        { ...toilet, wallAttach: { ...toilet.wallAttach, offset: 115 } },
      ],
    });
    const deleted = commit(moved, { ...plan, fixtures: [] });
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 3, ...deleted }),
    );
    const restored = loadPersistedHistory()!;
    const beforeDelete = undo(restored);
    expect(beforeDelete.present.fixtures?.[0]).toMatchObject({
      depth: 70,
      wallAttach: { offset: 130, length: 40 },
    });
    expect(undo(beforeDelete).present.fixtures?.[0]).toMatchObject({
      depth: 70,
      wallAttach: { offset: 100, length: 40 },
    });
    expect(redo(beforeDelete).present.fixtures).toEqual([]);
  });

  it.each([
    "walls",
    "openings",
    "multiple entity kinds",
  ])("replaces an invalid autosave with the next valid edit when IDs repeat in %s", (fixture) => {
    const saved = sampleHistory();
    const [host] = saved.present.walls;
    const window = {
      id: "window",
      type: "window" as const,
      wallAttach: { wallId: host.id, offset: 30, length: 80 },
      thickness: 18,
      props: {},
    };
    if (fixture === "walls") {
      saved.present.walls.push({
        ...host,
        a: { x: 0, y: 300 },
        b: { x: 200, y: 300 },
      });
    } else if (fixture === "openings") {
      saved.present.items = [window, { ...window }];
    } else {
      saved.present.items = [{ ...window, id: host.id }];
    }
    savePersistedHistory(saved);
    expect(loadPersistedHistory()).toBeNull();

    const newWork = createHistory(planNamed("new work", 400));
    savePersistedHistory(newWork);
    expect(localStorage.length).toBe(1);
    expect(loadPersistedHistory()?.present.walls).toEqual(
      newWork.present.walls,
    );
  });

  it("restores stairs and reapplies creation and direction patches across reloads", () => {
    const plan = createInitialPlan();
    const flight: StairFlight = {
      id: "main-flight",
      a: { x: 30, y: 40 },
      b: { x: 250, y: 30 },
      width: 95,
      treadCount: 12,
      upTo: "b",
    };
    const placed = commit(createHistory(plan), { ...plan, stairs: [flight] });
    const reversed = commit(placed, {
      ...placed.present,
      stairs: [{ ...flight, upTo: "a" }],
    });
    savePersistedHistory(reversed);
    const restored = loadPersistedHistory()!;
    expect(restored.present.stairs).toEqual([{ ...flight, upTo: "a" }]);
    const beforeReverse = undo(restored);
    expect(beforeReverse.present.stairs).toEqual([flight]);
    const beforePlacement = undo(beforeReverse);
    expect(beforePlacement.present).not.toHaveProperty("stairs");
    savePersistedHistory(beforePlacement);
    expect(redo(redo(loadPersistedHistory()!)).present.stairs).toEqual(
      restored.present.stairs,
    );
  });

  it("replays legacy field patches before and after extending a reloaded stair", () => {
    const plan = createInitialPlan();
    const flight: StairFlight = {
      id: "original",
      a: { x: 0, y: 0 },
      b: { x: 280, y: 0 },
      width: 80,
      treadCount: 10,
      upTo: "b",
    };
    const placed = commit(createHistory(plan), { ...plan, stairs: [flight] });
    const resized = commit(placed, {
      ...placed.present,
      stairs: [{ ...flight, b: { x: 336, y: 0 }, treadCount: 12 }],
    });
    const reversed = commit(resized, {
      ...resized.present,
      stairs: [{ ...resized.present.stairs![0], upTo: "a" }],
    });
    savePersistedHistory(undo(reversed));
    const legacy = loadPersistedHistory()!;
    expect(legacy.past.at(-1)?.map(({ path }) => path)).toEqual(
      expect.arrayContaining(["/stairs/0/b/x", "/stairs/0/treadCount"]),
    );
    expect(legacy.future.at(-1)).toContainEqual({
      op: "replace",
      path: "/stairs/0/upTo",
      value: "a",
    });
    const restored = redo(legacy);
    expect(restored.present.stairs).toEqual(reversed.present.stairs);
    const connected: Staircase = {
      ...restored.present.stairs![0],
      after: [
        {
          treadCount: 11,
          landing: { turn: 180, side: 1, depth: 140, offset: 120 },
        },
      ],
    };
    const extended = commit(restored, {
      ...restored.present,
      stairs: [connected],
    });
    savePersistedHistory(extended);
    const reloaded = loadPersistedHistory()!;
    expect(reloaded.present.stairs).toEqual([connected]);
    const old = undo(undo(undo(reloaded)));
    expect(old.present.stairs).toEqual([flight]);
    savePersistedHistory(old);
    expect(redo(redo(redo(loadPersistedHistory()!))).present.stairs).toEqual([
      connected,
    ]);
  });

  it("rejects an invalid flight in a restored history patch", () => {
    const plan = createInitialPlan();
    savePersistedHistory({
      present: plan,
      past: [],
      future: [
        [
          {
            op: "add",
            path: "/stairs",
            value: [
              {
                id: "invalid",
                a: { x: 0, y: 0 },
                b: { x: 0, y: 0 },
                width: 100,
                treadCount: 12,
                upTo: "b",
              },
            ],
          },
        ],
      ],
    });
    const restored = loadPersistedHistory()!;
    const attempted = redo(restored);
    expect(attempted.present).toBe(restored.present);
    expect(attempted.future).toEqual([]);
  });

  it("writes under the documented key", () => {
    savePersistedHistory(sampleHistory());
    expect(localStorage.getItem(PASSAGE_HISTORY_STORAGE_KEY)).not.toBeNull();
  });

  it("returns null when nothing is stored", () => {
    expect(loadPersistedHistory()).toBeNull();
  });

  it("returns null for a corrupt payload", () => {
    localStorage.setItem(HISTORY_STORAGE_KEY, "{ not json");
    expect(loadPersistedHistory()).toBeNull();
  });

  it("returns null for an unknown format version", () => {
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({ format: 1, past: [], present: {}, future: [] }),
    );
    expect(loadPersistedHistory()).toBeNull();
  });

  it("drops malformed patch stacks but keeps a valid present", () => {
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 2,
        past: "not-an-array",
        present: planNamed("kept", 50),
        future: [{ not: "a patch array" }],
      }),
    );
    const loaded = loadPersistedHistory();
    expect(loaded?.present.meta.name).toBe("kept");
    expect(loaded?.past).toEqual([]);
    expect(loaded?.future).toEqual([]);
  });

  it("migrates an earlier sink draft without restoring its obsolete patches", () => {
    const previewSink = {
      id: "draft",
      type: "sink",
      width: 60,
      depth: 50,
      rotation: 45,
      position: { x: 100, y: 20 },
    };
    const present = planNamed("kept", 200);
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 2,
        present: { ...present, fixtures: [previewSink] },
        past: [[{ op: "remove", path: "/fixtures" }]],
        future: [[{ op: "replace", path: "/fixtures/0/rotation", value: 90 }]],
      }),
    );
    const restored = loadPersistedHistory();
    expect(restored?.present.walls).toEqual(present.walls);
    expect(restored?.present.fixtures).toEqual([
      {
        id: "draft",
        type: "sink",
        wallAttach: { wallId: "w1", offset: 70, length: 60 },
        side: 1,
        depth: 50,
      },
    ]);
    expect(restored?.past).toEqual([]);
    expect(restored?.future).toEqual([]);

    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
        format: 2,
        ...sampleHistory(),
      }),
    );
    expect(loadPersistedHistory()?.past).toEqual([undoPatch]);
    expect(loadPersistedHistory()?.future).toEqual([redoPatch]);
  });

  it("clears the stored history", () => {
    savePersistedHistory(sampleHistory());
    clearPersistedHistory();
    expect(loadPersistedHistory()).toBeNull();
  });
});

describe("graceful degradation", () => {
  it("does nothing and returns null when localStorage is unavailable", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => savePersistedHistory(sampleHistory())).not.toThrow();
    expect(loadPersistedHistory()).toBeNull();
  });

  it("keeps the most recent Undo patches that fit after a replacement", () => {
    const original = [100, 200, 300, 400].reduce(
      (history, x) => commit(history, planNamed("Resized", x)),
      createHistory(planNamed("Resized", 50)),
    );
    const storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
    savePersistedHistory(original);
    const loaded = loadPersistedDraft()!;
    const next = commit(loaded.history, planNamed("Resized", 500));
    const setItem = storage.setItem;
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (JSON.parse(value).past.length > 2)
        throw new DOMException("Full", "QuotaExceededError");
      setItem(key, value);
    });
    expect(savePersistedHistory(next, loaded.source).status).toBe("saved");
    expect(storage.length).toBe(1);
    const reloaded = loadPersistedHistory()!;
    expect(reloaded.present.walls[0].b.x).toBe(500);
    expect(reloaded.past).toEqual(next.past.slice(-2));
    expect(undo(undo(reloaded)).present.walls[0].b.x).toBe(300);
  });

  it.each([
    true,
    false,
  ])("keeps the nearest Redo under quota only when the nearest Undo does not fit (Undo fits: %s)", (undoFits) => {
    const current = planNamed("Current", 200);
    const longName = "x".repeat(4096);
    const before = planNamed(undoFits ? "Before" : longName, 100);
    const after = planNamed(undoFits ? longName : "After", 300);
    const original = commit(commit(createHistory(before), current), after);
    const storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
    savePersistedHistory(original);
    const loaded = loadPersistedDraft()!;
    const next = undo(loaded.history);
    const envelope = JSON.parse(loaded.source.text);
    const quota = JSON.stringify({ ...envelope, ...next, past: [] }).length;
    const setItem = storage.setItem;
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (value.length > quota)
        throw new DOMException("Full", "QuotaExceededError");
      setItem(key, value);
    });

    expect(savePersistedHistory(next, loaded.source).status).toBe("saved");
    const reloaded = loadPersistedHistory()!;
    expect(reloaded.present.walls[0].b.x).toBe(200);
    expect(reloaded.past).toEqual(undoFits ? next.past : []);
    expect(reloaded.future).toEqual(undoFits ? [] : next.future);
    expect(
      (undoFits ? undo(reloaded) : redo(reloaded)).present.walls[0].b.x,
    ).toBe(undoFits ? 100 : 300);
  });
});

it("keeps the measurement-system timeline usable after a refresh", () => {
  vi.stubGlobal("localStorage", makeStorage());
  const metric = planNamed("systems", 250.123);
  const imperial: Plan = {
    ...metric,
    meta: { ...metric.meta, measurementSystem: "imperial" },
  };
  savePersistedHistory(commit(createHistory(metric), imperial));
  const refreshed = loadPersistedHistory()!;
  expect(refreshed.present.meta.measurementSystem).toBe("imperial");
  const undone = undo(refreshed);
  expect(undone.present.meta.measurementSystem).toBe("metric");
  expect(undone.present.walls).toEqual(metric.walls);
  expect(redo(undone).present.meta.measurementSystem).toBe("imperial");
});
