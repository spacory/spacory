import type { Operation } from "fast-json-patch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  commit,
  createHistory,
  type History,
  MAX_STEPS,
  redo,
  undo,
} from "./history";
import {
  HISTORY_STORAGE_KEY,
  loadPersistedDraft,
  loadPersistedHistory,
  savePersistedHistory,
} from "./persistence";
import {
  createInitialPlan,
  type FreeFixture,
  type Plan,
  type Staircase,
  type StairFlight,
  type WallFixture,
} from "./schema";

/** Minimal in-memory localStorage stand-in for the node test environment. */
function makeStorage(): Storage {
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("savePersistedHistory / loadPersistedHistory", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeStorage());
  });

  it("round-trips present plan and patch stacks", () => {
    savePersistedHistory(sampleHistory(), null);
    const loaded = loadPersistedHistory();

    expect(loaded?.present.meta.name).toBe("current");
    expect(loaded?.present.walls).toEqual(sampleHistory().present.walls);
    expect(loaded?.past).toEqual([undoPatch]);
    expect(loaded?.future).toEqual([redoPatch]);
  });

  it("uses a fresh live record and ignores autosaves from earlier versions", () => {
    const oldKeys = [
      "spacory.history",
      "spacory.history.fixtures.live",
      "spacory.history.passages.live",
    ];
    const oldDraft = JSON.stringify({ format: 3, ...sampleHistory() });
    for (const key of oldKeys) localStorage.setItem(key, oldDraft);
    expect(loadPersistedDraft()).toBeNull();

    const history = createHistory(planNamed("Fresh draft", 400));
    const saved = savePersistedHistory(history, null);
    expect(saved.status).toBe("saved");
    expect(loadPersistedHistory()).toEqual(history);
    expect(localStorage.length).toBe(oldKeys.length + 1);
    for (const key of oldKeys) expect(localStorage.getItem(key)).toBe(oldDraft);
  });

  it("uses separate records for live and preview drafts", () => {
    vi.stubGlobal("location", { pathname: "/spacory/" });
    const live = createHistory(planNamed("Live", 200));
    expect(savePersistedHistory(live, null).status).toBe("saved");

    vi.stubGlobal("location", { pathname: "/spacory/preview/pr-206/" });
    expect(loadPersistedDraft()).toBeNull();
    const preview = commit(
      createHistory(planNamed("Preview", 300)),
      planNamed("Preview", 400),
    );
    expect(savePersistedHistory(preview, null).status).toBe("saved");
    expect(loadPersistedHistory()).toEqual(preview);

    vi.stubGlobal("location", { pathname: "/spacory/" });
    expect(loadPersistedHistory()).toEqual(live);
    expect(localStorage.length).toBe(2);
  });

  it("returns the newer draft before a stale tab can write", () => {
    savePersistedHistory(sampleHistory(), null);
    const old = loadPersistedDraft()!;
    expect(loadPersistedDraft(old.text)).toBeNull();

    const newer = commit(old.history, planNamed("Second tab", 300));
    expect(savePersistedHistory(newer, old.text).status).toBe("saved");
    const stale = commit(old.history, planNamed("First tab", 400));
    const write = vi.spyOn(localStorage, "setItem");
    const current = loadPersistedDraft(old.text)!;
    expect(savePersistedHistory(stale, old.text)).toEqual({
      status: "stale",
      draft: current,
    });
    expect(savePersistedHistory(stale, null)).toEqual({
      status: "stale",
      draft: current,
    });
    expect(write).not.toHaveBeenCalled();

    const retry = commit(current.history, planNamed("Retried edit", 400));
    expect(savePersistedHistory(retry, current.text).status).toBe("saved");
    expect(loadPersistedHistory()).toEqual(retry);
  });

  it("caps both stored stacks at the newest steps", () => {
    const history = sampleHistory();
    const past = Array.from(
      { length: MAX_STEPS + 1 },
      (_, index): Operation[] => [
        { op: "replace", path: "/walls/0/b/x", value: index + 1 },
      ],
    );
    history.past = past;
    history.future = past;
    expect(savePersistedHistory(history, null).status).toBe("saved");
    const text = localStorage.getItem(HISTORY_STORAGE_KEY)!;
    expect(JSON.parse(text).past).toEqual(past.slice(1));
    expect(loadPersistedHistory()?.future).toEqual(past.slice(1));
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
    savePersistedHistory(safe, null);
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).not.toBeNull();
    expect(loadPersistedHistory()?.past).toEqual(safe.past);

    const detached = commit(safe, { ...plan, fixtures: [independentSink] });
    for (const unsafe of [detached, undo(detached), commit(detached, plan)]) {
      savePersistedHistory(unsafe, localStorage.getItem(HISTORY_STORAGE_KEY));
      expect(localStorage.length).toBe(1);
      const restored = loadPersistedHistory();
      expect(restored?.past).toEqual(unsafe.past);
      expect(restored?.future).toEqual(unsafe.future);
    }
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
    savePersistedHistory(saved, null);
    expect(loadPersistedHistory()).toBeNull();

    const newWork = createHistory(planNamed("new work", 400));
    savePersistedHistory(newWork, null);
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
    savePersistedHistory(reversed, null);
    const restored = loadPersistedHistory()!;
    expect(restored.present.stairs).toEqual([{ ...flight, upTo: "a" }]);
    const beforeReverse = undo(restored);
    expect(beforeReverse.present.stairs).toEqual([flight]);
    const beforePlacement = undo(beforeReverse);
    expect(beforePlacement.present).not.toHaveProperty("stairs");
    savePersistedHistory(
      beforePlacement,
      localStorage.getItem(HISTORY_STORAGE_KEY),
    );
    expect(redo(redo(loadPersistedHistory()!)).present.stairs).toEqual(
      restored.present.stairs,
    );
  });

  it("replays flight patches before and after extending a reloaded stair", () => {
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
    savePersistedHistory(undo(reversed), null);
    const saved = loadPersistedHistory()!;
    expect(saved.past.at(-1)?.map(({ path }) => path)).toEqual(
      expect.arrayContaining(["/stairs/0/b/x", "/stairs/0/treadCount"]),
    );
    expect(saved.future.at(-1)).toContainEqual({
      op: "replace",
      path: "/stairs/0/upTo",
      value: "a",
    });
    const restored = redo(saved);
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
    savePersistedHistory(extended, localStorage.getItem(HISTORY_STORAGE_KEY));
    const reloaded = loadPersistedHistory()!;
    expect(reloaded.present.stairs).toEqual([connected]);
    const old = undo(undo(undo(reloaded)));
    expect(old.present.stairs).toEqual([flight]);
    savePersistedHistory(old, localStorage.getItem(HISTORY_STORAGE_KEY));
    expect(redo(redo(redo(loadPersistedHistory()!))).present.stairs).toEqual([
      connected,
    ]);
  });

  it("rejects an invalid flight in a restored history patch", () => {
    const plan = createInitialPlan();
    savePersistedHistory(
      {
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
      },
      null,
    );
    const restored = loadPersistedHistory()!;
    const attempted = redo(restored);
    expect(attempted.present).toBe(restored.present);
    expect(attempted.future).toEqual([]);
  });

  it("returns null when nothing is stored", () => {
    expect(loadPersistedHistory()).toBeNull();
  });

  it("returns null for a corrupt payload", () => {
    localStorage.setItem(HISTORY_STORAGE_KEY, "{ not json");
    expect(loadPersistedHistory()).toBeNull();
  });

  it("drops malformed patch stacks but keeps a valid present", () => {
    localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify({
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
});

describe("graceful degradation", () => {
  it("does nothing and returns null when localStorage is unavailable", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(savePersistedHistory(sampleHistory(), null).status).toBe("failed");
    expect(loadPersistedHistory()).toBeNull();
  });

  it.each([
    { when: "the full write hits quota", afterTrim: false },
    { when: "a trimmed write succeeds", afterTrim: true },
  ])("preserves a newer tab's save after $when", ({ afterTrim }) => {
    const storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
    const original = [200, 300, 400].reduce(
      (history, x) => commit(history, planNamed("Original", x)),
      createHistory(planNamed("Original", 100)),
    );
    savePersistedHistory(original, null);
    const loaded = loadPersistedDraft()!;
    const next = undo(undo(loaded.history));
    const newer = commit(loaded.history, planNamed("Second tab", 500));
    const newerText = JSON.stringify(newer);
    const setItem = storage.setItem;
    const write = vi
      .spyOn(storage, "setItem")
      .mockImplementation((key, value) => {
        if (write.mock.calls.length === 1) {
          if (!afterTrim) setItem(key, newerText);
          throw new DOMException("Full", "QuotaExceededError");
        }
        setItem(key, value);
        if (afterTrim && write.mock.calls.length === 2) setItem(key, newerText);
      });

    expect(savePersistedHistory(next, loaded.text)).toEqual({
      status: "stale",
      draft: { history: newer, text: newerText },
    });
    expect(storage.getItem(HISTORY_STORAGE_KEY)).toBe(newerText);
    expect(write).toHaveBeenCalledTimes(afterTrim ? 2 : 1);
  });

  it("keeps the most recent Undo patches that fit after a replacement", () => {
    const original = [100, 200, 300, 400].reduce(
      (history, x) => commit(history, planNamed("Resized", x)),
      createHistory(planNamed("Resized", 50)),
    );
    const storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
    savePersistedHistory(original, null);
    const loaded = loadPersistedDraft()!;
    const next = commit(loaded.history, planNamed("Resized", 500));
    const setItem = storage.setItem;
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (JSON.parse(value).past.length > 2)
        throw new DOMException("Full", "QuotaExceededError");
      setItem(key, value);
    });
    expect(savePersistedHistory(next, loaded.text).status).toBe("saved");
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
    savePersistedHistory(original, null);
    const loaded = loadPersistedDraft()!;
    const next = undo(loaded.history);
    const quota = JSON.stringify({ ...next, past: [] }).length;
    const setItem = storage.setItem;
    vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
      if (value.length > quota)
        throw new DOMException("Full", "QuotaExceededError");
      setItem(key, value);
    });

    expect(savePersistedHistory(next, loaded.text).status).toBe("saved");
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
  savePersistedHistory(commit(createHistory(metric), imperial), null);
  const refreshed = loadPersistedHistory()!;
  expect(refreshed.present.meta.measurementSystem).toBe("imperial");
  const undone = undo(refreshed);
  expect(undone.present.meta.measurementSystem).toBe("metric");
  expect(undone.present.walls).toEqual(metric.walls);
  expect(redo(undone).present.meta.measurementSystem).toBe("imperial");
});
