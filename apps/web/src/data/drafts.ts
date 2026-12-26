// ARCHITECTURE, Web UI: drafts survive a reload. Text being typed and forms not yet sent are
// kept per tab in session storage, so a reload, a crash, or a version-skew reload loses
// nothing. An edit already sent is no longer a draft: the edit manager keeps its record
// (edit-manager.ts). Storage that refuses (a private window, a full quota) leaves the draft in
// memory only. A draft whose shape changes takes a new key, so a reload onto a new build never
// reads one written by the old.
import { useCallback, useState, useSyncExternalStore } from "react";

/** What every draft's storage key starts with; the number changes whenever a kept draft's shape does (the forms keep the basis they opened at, a revision and a proposal's). */
const PREFIX = "cairn:draft:2:";
const DEFAULT_SERVER_KEY = "default";

let activeServerKey = DEFAULT_SERVER_KEY;

/** The active server scope currently isolating sessionStorage drafts. */
export function draftServerKey(): string {
  return activeServerKey;
}

/** Switches the active server scope for per-server sessionStorage draft isolation. */
export function setDraftServerKey(key: string): void {
  const next = key.trim() === "" ? DEFAULT_SERVER_KEY : key.trim();
  if (next === activeServerKey) {
    return;
  }
  activeServerKey = next;
  for (const watcher of watchers) {
    watcher();
  }
}

function scopedPrefix(): string {
  return `${PREFIX}${activeServerKey}:`;
}

function memoryKey(key: string): string {
  return `${activeServerKey}:${key}`;
}

/** This tab's session storage, or none where the browser refuses it. */
export function tabStorage(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

/** The draft kept under `key`, if any. */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the shape its draft was kept in
export function readDraft<T>(key: string): T | undefined {
  let draft: unknown;
  const held = memoryKey(key);
  try {
    const text = tabStorage()?.getItem(scopedPrefix() + key);
    draft = text == null ? memoryOnly.get(held) : JSON.parse(text);
  } catch {
    draft = memoryOnly.get(held);
  }
  return draft as T | undefined;
}

const watchers = new Set<() => void>();
/** The drafts storage refused: kept here for this page's life, so they still come back and still count as unsent. */
const memoryOnly = new Map<string, unknown>();

/** Keeps `value` under `key`, or forgets the draft when it is undefined (sent or abandoned). */
export function writeDraft(key: string, value: unknown): void {
  const held = memoryKey(key);
  memoryOnly.delete(held);
  try {
    if (value === undefined) {
      tabStorage()?.removeItem(scopedPrefix() + key);
    } else {
      tabStorage()?.setItem(scopedPrefix() + key, JSON.stringify(value));
    }
  } catch {
    if (value !== undefined) {
      memoryOnly.set(held, value);
    }
  }
  for (const watcher of watchers) {
    watcher();
  }
}

/** The keys, after `prefix`, of the drafts this tab keeps whose key starts with it. */
export function draftKeys(prefix: string): string[] {
  const storage = tabStorage();
  const memScope = `${activeServerKey}:${prefix}`;
  const kept = new Set([...memoryOnly.keys()].filter((key) => key.startsWith(memScope)).map((key) => key.slice(memScope.length)));
  const storageScope = scopedPrefix() + prefix;
  try {
    for (let at = 0; at < (storage?.length ?? 0); at += 1) {
      const key = storage?.key(at);
      if (key?.startsWith(storageScope) === true) {
        kept.add(key.slice(storageScope.length));
      }
    }
  } catch {
    // Only what this tab wrote.
  }
  return [...kept].sort();
}

/**
 * Moves every draft kept for the authoring domain `from` (a name inside a key, between its
 * colons: `kind:domain:rest` or `kind:domain`) to the same key under `to`, replacing what `to`
 * kept: the input a person left unsent follows the editing session to where its edits now go.
 */
export function moveDrafts(from: string, to: string): void {
  for (const key of draftKeys("")) {
    const inside = key.indexOf(`:${from}:`);
    const end = key.endsWith(`:${from}`) ? key.length - from.length - 1 : -1;
    const at = inside >= 0 ? inside : end;
    if (at < 0) {
      continue;
    }
    const moved = `${key.slice(0, at)}:${to}${key.slice(at + from.length + 1)}`;
    const draft = readDraft<unknown>(key);
    writeDraft(key, undefined);
    writeDraft(moved, draft);
  }
}

/** Calls `notify` whenever a draft is kept or forgotten; stops when the returned function is called. */
function watch(notify: () => void): () => void {
  watchers.add(notify);
  return () => watchers.delete(notify);
}

/**
 * The keys, after `prefix`, of the drafts kept under it that `holds` something worth keeping, read
 * again whenever any draft is written (a draft's contents change while its key stays).
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the shape its draft was kept in
export function useDraftKeysHolding<T>(prefix: string, holds: (draft: T) => boolean): string[] {
  // A JSON list, so a key that is empty is still one.
  const kept = useSyncExternalStore(watch, () => JSON.stringify(draftKeys(prefix).filter((key) => holdsAt(prefix + key, holds))));
  return JSON.parse(kept) as string[];
}

/** Whether the draft kept under exactly `key` holds something worth keeping (a single draft, not a family sharing a prefix). */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the shape its draft was kept in
export function useDraftHolding<T>(key: string, holds: (draft: T) => boolean): boolean {
  return useSyncExternalStore(watch, () => holdsAt(key, holds));
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the shape its draft was kept in
function holdsAt<T>(key: string, holds: (draft: T) => boolean): boolean {
  const draft = readDraft<T>(key);
  return draft !== undefined && holds(draft);
}

/** A draft held with the key it was read under. */
interface Held<T> {
  key: string;
  value: T | undefined;
}

/** `held` while it is `key`'s draft; otherwise what is kept under `key`, so a draft never follows a screen to another journey or node. */
export function draftAt<T>(held: Held<T>, key: string): Held<T> {
  return held.key === key ? held : { key, value: readDraft<T>(key) };
}

/**
 * A draft kept under `key` across reloads of this tab: the value and its setter. When `key`
 * changes (a screen reused for another journey), the value is the new key's draft.
 */
export function useDraft<T>(key: string): [T | undefined, (value: T | undefined) => void] {
  const [state, setState] = useState<Held<T>>(() => ({ key, value: readDraft<T>(key) }));
  const current = draftAt(state, key);
  if (current !== state) {
    setState(current);
  }
  const set = useCallback(
    (next: T | undefined) => {
      writeDraft(key, next);
      setState({ key, value: next });
    },
    [key],
  );
  return [current.value, set];
}
