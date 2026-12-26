// Opt-in OS notifications for the Tauri v2 app. In a real Tauri runtime, all saved servers are
// watched concurrently by Rust-side SSE watchers (`sync_notification_watchers`); in Playwright/web
// tests, a lightweight JS fallback drives notifications from the active session's SSE stream.
import type { StreamEvent, Tick } from "@cairn/client";
import { watchName } from "@cairn/client";
import { createActor, fromCallback } from "xstate";

import type { Session } from "../data/session.ts";
import {
  isRealTauri,
  isTauri,
  serverDisplayName,
  storedServers,
  testBridge,
  type WatcherServerConfig,
} from "./runtime.ts";

export type NotificationPreference = "enabled" | "muted";

const PREF_KEY = "cairn.native.notifications";
const PROMPTED_KEY = "cairn.native.notificationsPrompted";
const WATCHER_ID = "native-notifications";

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Reads the saved notification preference; defaults to muted until the user opts in. */
export function storedNotificationPreference(): NotificationPreference {
  try {
    return globalThis.localStorage.getItem(PREF_KEY) === "enabled" ? "enabled" : "muted";
  } catch {
    return "muted";
  }
}

/** Saves the notification preference, syncs Rust watchers, and notifies subscribers. */
export function setNotificationPreference(pref: NotificationPreference): void {
  try {
    globalThis.localStorage.setItem(PREF_KEY, pref);
  } catch {
    // Storage unavailable.
  }
  notifyListeners();
  void syncNotificationWatchers();
}

/** Whether the post-server-add notification prompt should be shown to the user. */
export function shouldPromptForNotifications(): boolean {
  if (!isTauri() || storedNotificationPreference() === "enabled") {
    return false;
  }
  try {
    return globalThis.localStorage.getItem(PROMPTED_KEY) !== "1";
  } catch {
    return false;
  }
}

/** Marks the post-server-add notification prompt as handled so it is not shown again. */
export function markNotificationPrompted(): void {
  try {
    globalThis.localStorage.setItem(PROMPTED_KEY, "1");
  } catch {
    // Storage unavailable.
  }
  notifyListeners();
}

/** Subscribes to changes in notification preference or prompt state (for `useSyncExternalStore`). */
export function subscribeNotificationPreference(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Checks whether the OS has already granted notification permission (false on plain web). */
export async function checkNotificationPermission(): Promise<boolean> {
  if (!isTauri()) {
    return false;
  }
  const bridge = testBridge();
  if (bridge?.isPermissionGranted !== undefined) {
    return bridge.isPermissionGranted();
  }
  const plugin = await import("@tauri-apps/plugin-notification");
  return plugin.isPermissionGranted();
}

/** Requests OS notification permission and enables notifications when granted. */
export async function enableNotifications(): Promise<boolean> {
  if (!isTauri()) {
    return false;
  }
  markNotificationPrompted();
  let granted = await checkNotificationPermission();
  if (!granted) {
    const bridge = testBridge();
    if (bridge?.requestPermission !== undefined) {
      granted = (await bridge.requestPermission()) === "granted";
    } else {
      const plugin = await import("@tauri-apps/plugin-notification");
      granted = (await plugin.requestPermission()) === "granted";
    }
  }
  if (granted) {
    setNotificationPreference("enabled");
  }
  return granted;
}

/**
 * Synchronizes the list of saved servers to the Rust-side concurrent SSE notification watchers.
 * Sends an empty list when notifications are muted so background streams stop cleanly.
 */
export async function syncNotificationWatchers(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  const servers: WatcherServerConfig[] =
    storedNotificationPreference() === "enabled"
      ? storedServers().map((server) => ({
          id: server.id,
          url: server.url,
          label: serverDisplayName(server),
          ...(server.token === undefined ? {} : { token: server.token }),
        }))
      : [];

  const bridge = testBridge();
  if (bridge?.syncWatchers !== undefined) {
    await bridge.syncWatchers(servers);
    return;
  }
  if (isRealTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("sync_notification_watchers", { servers });
    } catch {
      // Never break the UI if the native watcher command is unavailable.
    }
  }
}

/** Dispatches one OS notification when running in Tauri with notifications enabled. */
export async function notifyNative(title: string, body?: string): Promise<void> {
  if (!isTauri() || storedNotificationPreference() !== "enabled") {
    return;
  }
  const payload = body === undefined ? { title } : { title, body };
  const bridge = testBridge();
  if (bridge?.sendNotification !== undefined) {
    bridge.sendNotification(payload);
    return;
  }
  if (isRealTauri()) {
    const plugin = await import("@tauri-apps/plugin-notification");
    if (await plugin.isPermissionGranted()) {
      plugin.sendNotification(payload);
    }
  }
}

/**
 * Pure event formatter for a live revision tick that arrived after the initial baseline.
 * Returns `undefined` for baseline ticks or revisions already seen.
 */
export function describeTickNotification(
  tick: Tick,
  seen: Map<string, number>,
): { title: string; body: string } | undefined {
  const key = watchName(tick.of);
  const previous = seen.get(key);
  if (previous === undefined) {
    seen.set(key, tick.revision);
    return undefined;
  }
  if (tick.revision <= previous) {
    return undefined;
  }
  seen.set(key, tick.revision);
  if ("proposal" in tick.of) {
    return { title: "Cairn proposal updated", body: "A proposal received a new update." };
  }
  const domain = tick.of.domain;
  if (domain === "deployment") {
    return { title: "Cairn deployment updated", body: "Identities or deployment settings changed." };
  }
  if ("journey" in domain) {
    return { title: "Cairn journey updated", body: "A journey you are watching has new updates." };
  }
  return { title: "Cairn route updated", body: "A route you are watching has new updates." };
}

/**
 * Starts notification watching for `session`: syncs Rust-side multi-server watchers in real Tauri,
 * and keeps a lightweight JS SSE fallback active when running under a Playwright/web test bridge.
 */
export function startNativeNotifications(session: Session): () => void {
  if (!isTauri()) {
    return () => undefined;
  }
  void syncNotificationWatchers();

  // Real Tauri handles all saved servers concurrently in Rust (`watchers.rs`).
  if (isRealTauri()) {
    return () => undefined;
  }

  const seen = new Map<string, number>();
  let knownProposalIds: Set<string> | undefined;

  const checkNewProposals = async (): Promise<void> => {
    try {
      const list = await session.host.proposals.listing("waiting");
      const currentIds = new Set(list.items.map((item) => item.id));
      if (knownProposalIds !== undefined) {
        const added = list.items.filter((item) => !knownProposalIds?.has(item.id));
        for (const proposal of added.slice(0, 3)) {
          await notifyNative("New proposal in Cairn", proposal.title);
        }
      }
      knownProposalIds = currentIds;
    } catch {
      // Transient fetch errors never interrupt the session.
    }
  };

  void checkNewProposals();

  const watcher = createActor(
    fromCallback<StreamEvent>(({ receive }) => {
      receive((event) => {
        if (event.type !== "stream.tick") {
          return;
        }
        if ("proposal" in event.tick.of || event.tick.of.domain === "deployment") {
          void checkNewProposals();
        }
        const message = describeTickNotification(event.tick, seen);
        if (message !== undefined) {
          void notifyNative(message.title, message.body);
        }
      });
      return () => undefined;
    }),
  );
  watcher.start();
  session.subscription.send({ type: "watch", id: WATCHER_ID, names: ["deployment", "proposals"], to: watcher });

  return () => {
    session.subscription.send({ type: "unwatch", id: WATCHER_ID });
    watcher.stop();
  };
}
