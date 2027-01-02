import type { Operation } from "fast-json-patch";
import { type History, MAX_STEPS } from "./history";
import { coercePlan } from "./io";

export const HISTORY_STORAGE_KEY = "spacory.autosave.v1.live";
const PREVIEW_HISTORY_STORAGE_KEY = "spacory.autosave.v1.preview";
const GRID_SNAP_KEY = "spacory.gridSnapEnabled";

export function loadGridSnapEnabled(): boolean {
  try {
    return localStorage.getItem(GRID_SNAP_KEY) !== "false";
  } catch {
    return true;
  }
}

export function saveGridSnapEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(GRID_SNAP_KEY, String(enabled));
  } catch {
    // The preference still applies for this session when storage is unavailable.
  }
}

function historyKey(): string {
  return /(?:^|\/)preview\/pr-\d+(?:\/|$)/.test(
    globalThis.location?.pathname ?? "",
  )
    ? PREVIEW_HISTORY_STORAGE_KEY
    : HISTORY_STORAGE_KEY;
}

type PersistedDraft = { history: History; text: string };
type DraftWrite = { status: "saved" | "stale"; draft: PersistedDraft };
type SaveResult = DraftWrite | { status: "failed" };

function patchStack(value: unknown): Operation[][] {
  return Array.isArray(value) && value.every(Array.isArray)
    ? value.slice(-MAX_STEPS)
    : [];
}

function parseDraft(text: string): PersistedDraft | null {
  try {
    const raw = JSON.parse(text);
    const present = coercePlan(raw.present);
    if (typeof raw.present.meta?.updatedAt === "string")
      present.meta.updatedAt = raw.present.meta.updatedAt;
    return {
      history: {
        present,
        past: patchStack(raw.past),
        future: patchStack(raw.future),
      },
      text,
    };
  } catch {
    return null;
  }
}

/** Read the current draft. An already-loaded record needs no parsing. */
export function loadPersistedDraft(
  savedText?: string | null,
): PersistedDraft | null {
  try {
    const text = localStorage.getItem(historyKey());
    return text && text !== savedText ? parseDraft(text) : null;
  } catch {
    return null;
  }
}

export function loadPersistedHistory(): History | null {
  return loadPersistedDraft()?.history ?? null;
}

/** Replace one record after checking for a save from another tab. */
export function savePersistedHistory(
  history: History,
  savedText: string | null,
): SaveResult {
  try {
    return (
      writeHistory(localStorage, historyKey(), history, savedText) ?? {
        status: "failed",
      }
    );
  } catch {
    return { status: "failed" };
  }
}

function writeHistory(
  storage: Storage,
  key: string,
  history: History,
  savedText: string | null,
): DraftWrite | null {
  let expectedText = savedText;
  const write = (candidate: History): DraftWrite | null => {
    try {
      const text = JSON.stringify(candidate);
      const current = storage.getItem(key);
      if (current && current !== expectedText) {
        const draft = parseDraft(current);
        if (draft) return { status: "stale", draft };
      }
      storage.setItem(key, text);
      expectedText = text;
      return { status: "saved", draft: { history: candidate, text } };
    } catch {
      return null;
    }
  };
  if (history.past.length > MAX_STEPS || history.future.length > MAX_STEPS) {
    history = {
      ...history,
      past: history.past.slice(-MAX_STEPS),
      future: history.future.slice(-MAX_STEPS),
    };
  }
  const full = write(history);
  if (full) return full;

  // Both stacks keep their nearest step at the end. Use the available space
  // for the longest Undo suffix first, then for the longest Redo suffix.
  const fitSuffix = (
    candidate: History,
    stack: "past" | "future",
    saved: DraftWrite | null = null,
  ) => {
    const steps = candidate[stack];
    let low = saved ? 1 : 0;
    let high = steps.length - 1;
    while (low <= high) {
      const count = Math.floor((low + high) / 2);
      const attempt = write({
        ...candidate,
        [stack]: steps.slice(steps.length - count),
      });
      if (attempt?.status === "stale") return attempt;
      if (attempt) {
        saved = attempt;
        low = count + 1;
      } else {
        high = count - 1;
      }
    }
    return saved;
  };

  if (!history.future.length) return fitSuffix(history, "past");
  const undoOnly = { ...history, future: [] };
  const withUndo = write(undoOnly) ?? fitSuffix(undoOnly, "past");
  if (withUndo?.status !== "saved") return withUndo;
  const withRedo = { ...withUndo.draft.history, future: history.future };
  return (
    (withRedo.past.length < history.past.length ? write(withRedo) : null) ??
    fitSuffix(withRedo, "future", withUndo)
  );
}
