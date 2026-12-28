// Unit tests for unified multi-server persistence, SessionPool LRU eviction & worker teardown,
// notification prompt/watcher sync, and external-link helpers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memoryStorage } from "../data/fake.test-support.ts";
import {
  describeTickNotification,
  enableNotifications,
  markNotificationPrompted,
  setNotificationPreference,
  shouldPromptForNotifications,
  storedNotificationPreference,
  syncNotificationWatchers,
} from "./notifications.ts";
import {
  activeServer,
  authForServer,
  isExternalHref,
  isTauri,
  pageUrl,
  removeServer,
  resolveInitialServer,
  selectActiveServer,
  setPageServer,
  serverDisplayName,
  storedServers,
  updateServerProfile,
  upsertServer,
  validateServerUrl,
  type SavedServer,
  type WatcherServerConfig,
} from "./runtime.ts";
import { SessionPool } from "./session-pool.ts";

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("window", {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("multi-server persistence and initial resolution", () => {
  it("validates and normalizes http/https server URLs", () => {
    expect(validateServerUrl("  https://cairn.example.com/// ")).toEqual({ ok: true, url: "https://cairn.example.com" });
    expect(validateServerUrl("http://127.0.0.1:8080/")).toEqual({ ok: true, url: "http://127.0.0.1:8080" });
    expect(validateServerUrl("").ok).toBe(false);
    expect(validateServerUrl("ftp://cairn.example.com").ok).toBe(false);
    expect(validateServerUrl("https://cairn.example.com/?a=1").ok).toBe(false);
    expect(validateServerUrl("https://cairn.example.com/#frag").ok).toBe(false);
  });

  it("defaults to serving origin on plain web, and has zero default domain in Tauri", () => {
    const webInitial = resolveInitialServer("https://cairn.example.com/");
    expect(webInitial?.url).toBe("https://cairn.example.com");
    expect(activeServer()?.id).toBe(webInitial?.id);

    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("window", { __CAIRN_TAURI_TEST__: { isTauri: true } });
    expect(isTauri()).toBe(true);
    expect(resolveInitialServer("https://cairn.example.com")).toBeUndefined();
    expect(storedServers()).toEqual([]);
  });

  it("on a page a Cairn server served, opens that server whatever was picked before, keeping its saved label", () => {
    vi.stubGlobal("document", { querySelector: () => ({ content: "build-digest" }) });
    const own = upsertServer({ url: "https://cairn.example.com", label: "Work" });
    selectActiveServer(upsertServer({ url: "https://other.example.com" }).id);
    const initial = resolveInitialServer("https://cairn.example.com/");
    expect(initial).toEqual(own);
    expect(activeServer()?.id).toBe(own.id);
  });

  it("upserts, updates profile info, removes servers, and builds auth transports", async () => {
    const first = upsertServer({ url: "https://one.example.com/", label: "Work", token: "tok_1" });
    selectActiveServer(first.id);
    expect(serverDisplayName(first)).toBe("Work");
    expect(await authForServer(first).headers()).toEqual({ Authorization: "Bearer tok_1" });
    expect(authForServer(first).credentials).toBe("omit");

    const updated = updateServerProfile(first.id, { userName: "Ada", userEmail: "ada@example.com" });
    expect(updated?.userName).toBe("Ada");
    expect(updated?.userEmail).toBe("ada@example.com");

    const second = upsertServer({ url: "https://two.example.com" });
    expect(serverDisplayName(second)).toBe("two.example.com");
    expect(await authForServer(second).headers()).toEqual({});
    expect(authForServer(second).credentials).toBe("include");

    removeServer(first.id);
    expect(storedServers().map((s) => s.id)).toEqual([second.id]);
    expect(activeServer()).toBeUndefined();
  });

  it("addresses pages on the server this tab shows, whatever another tab selects", () => {
    vi.stubGlobal("location", { origin: "tauri://localhost" });
    setPageServer("https://cairn.example.com");
    selectActiveServer(upsertServer({ url: "https://other.example.com" }).id);
    expect(pageUrl("/journeys/j_one")).toBe("https://cairn.example.com/journeys/j_one");
  });

  it("distinguishes external http(s) links from in-app routes", () => {
    expect(isExternalHref("https://reactflow.dev", "https://cairn.example.com")).toBe(true);
    expect(isExternalHref("/journeys", "https://cairn.example.com")).toBe(false);
    expect(isExternalHref("mailto:test@example.com", "https://cairn.example.com")).toBe(false);
  });
});

describe("SessionPool warm LRU", () => {
  const makeServer = (id: string, url = `https://${id}.example.com`): SavedServer => ({ id, url });

  it("reuses warm sessions on switch and evicts LRU with full worker teardown beyond cap 3", async () => {
    const closed: string[] = [];
    const terminated: string[] = [];
    let starts = 0;

    const pool = new SessionPool(
      (server) => {
        starts += 1;
        return Promise.resolve({
          session: { close: () => { closed.push(server.id); } },
          layouts: { terminate: () => { terminated.push(server.id); } },
        });
      },
      3,
    );

    const a = await pool.acquire(makeServer("a"));
    await pool.acquire(makeServer("b"));
    await pool.acquire(makeServer("c"));
    expect(starts).toBe(3);
    expect(pool.size).toBe(3);

    // Touching "a" promotes it to MRU so "b" is now LRU.
    const aAgain = await pool.acquire(makeServer("a"));
    expect(aAgain.session).toBe(a.session);
    expect(starts).toBe(3);

    // Acquiring "d" evicts "b" and terminates both session and layouts.
    await pool.acquire(makeServer("d"));
    expect(pool.size).toBe(3);
    expect(pool.has("b")).toBe(false);
    expect(closed).toEqual(["b"]);
    expect(terminated).toEqual(["b"]);

    // Explicit eviction and clear terminate remaining workers.
    pool.evict("c");
    expect(closed).toEqual(["b", "c"]);
    expect(terminated).toEqual(["b", "c"]);

    pool.clear();
    expect(pool.size).toBe(0);
    expect(closed).toEqual(["b", "c", "a", "d"]);
    expect(terminated).toEqual(["b", "c", "a", "d"]);
  });
});

describe("notifications prompt, Rust watcher sync, and tick formatting", () => {
  it("prompts once in Tauri mode, requests permission, and syncs Rust watchers", async () => {
    const synced: (readonly WatcherServerConfig[])[] = [];
    vi.stubGlobal("window", {
      __CAIRN_TAURI_TEST__: {
        isTauri: true,
        isPermissionGranted: () => Promise.resolve(false),
        requestPermission: () => Promise.resolve("granted"),
        syncWatchers: (servers: readonly WatcherServerConfig[]) => {
          synced.push(servers);
          return Promise.resolve();
        },
      },
    });

    upsertServer({ url: "https://one.example.com", label: "Primary", token: "tok_a" });
    expect(shouldPromptForNotifications()).toBe(true);
    expect(storedNotificationPreference()).toBe("muted");

    const granted = await enableNotifications();
    expect(granted).toBe(true);
    expect(storedNotificationPreference()).toBe("enabled");
    expect(shouldPromptForNotifications()).toBe(false);
    expect(synced.at(-1)).toHaveLength(1);
    expect(synced.at(-1)?.[0]?.label).toBe("Primary");

    setNotificationPreference("muted");
    await syncNotificationWatchers();
    expect(synced.at(-1)).toEqual([]);

    // Dismissing the prompt without enabling prevents re-prompting.
    vi.stubGlobal("localStorage", memoryStorage());
    expect(shouldPromptForNotifications()).toBe(true);
    markNotificationPrompted();
    expect(shouldPromptForNotifications()).toBe(false);
  });

  it("ignores baseline and duplicate ticks and formats subsequent domain updates", () => {
    const seen = new Map<string, number>();
    expect(describeTickNotification({ of: { domain: "deployment" }, revision: 1 }, seen)).toBeUndefined();
    expect(describeTickNotification({ of: { domain: "deployment" }, revision: 1 }, seen)).toBeUndefined();
    expect(describeTickNotification({ of: { domain: "deployment" }, revision: 2 }, seen)).toEqual({
      title: "Cairn deployment updated",
      body: "Identities or deployment settings changed.",
    });
  });
});
