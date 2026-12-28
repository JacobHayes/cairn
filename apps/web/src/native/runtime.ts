// Unified multi-server persistence, Tauri v2 shell detection, and external-link handling.
// Plain web sessions default to `location.origin` and never import Tauri plugins.
import { bearerAuth, cookieAuth, normalizeBaseUrl, type AuthTransport } from "../data/server-host.ts";

/** Generic placeholder shown in the Server URL input (never pre-filled as a default). */
export const EXAMPLE_SERVER_URL = "https://cairn.example.com";

const SERVERS_KEY = "cairn.native.servers";
const ACTIVE_SERVER_KEY = "cairn.native.activeServerId";

/** One saved Cairn deployment profile (preserves per-server auth & cached user info). */
export interface SavedServer {
  readonly id: string;
  readonly url: string;
  readonly label?: string | undefined;
  readonly token?: string | undefined;
  /** Last seen signed-in display name on this server, shown in the profile switcher. */
  readonly userName?: string | undefined;
  /** Last seen verified email on this server, shown in the profile switcher. */
  readonly userEmail?: string | undefined;
}

/** Lightweight server config forwarded to Rust-side concurrent SSE notification watchers. */
export interface WatcherServerConfig {
  readonly id: string;
  readonly url: string;
  readonly label: string;
  readonly token?: string | undefined;
}

/** Optional hook injected by unit/Playwright tests to exercise native flows in a plain browser. */
export interface NativeTestBridge {
  readonly isTauri?: boolean;
  fetch?: typeof globalThis.fetch;
  openUrl?: (url: string) => Promise<void>;
  isPermissionGranted?: () => Promise<boolean>;
  requestPermission?: () => Promise<"granted" | "denied" | "default">;
  sendNotification?: (options: { title: string; body?: string }) => void;
  syncWatchers?: (servers: readonly WatcherServerConfig[]) => Promise<void>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __CAIRN_TAURI_TEST__?: NativeTestBridge;
  }
}

/** Returns the test bridge when present on `window`, or `undefined` in production. */
export function testBridge(): NativeTestBridge | undefined {
  return typeof window === "undefined" ? undefined : window.__CAIRN_TAURI_TEST__;
}

/** Whether this page is running inside the Tauri v2 WebView (or a test simulating it). */
export function isTauri(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const bridge = window.__CAIRN_TAURI_TEST__;
  if (bridge?.isTauri !== undefined) {
    return bridge.isTauri;
  }
  return "__TAURI_INTERNALS__" in window;
}

/** Whether this page is running inside a real Tauri WebView (not a browser test bridge). */
export function isRealTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && window.__CAIRN_TAURI_TEST__ === undefined;
}

/** ARCHITECTURE, Web UI: version skew. The build this page was loaded from, as the server stamped it; none on a page Vite's dev server or another host served. */
export function pageBuild(): string | undefined {
  return document.querySelector<HTMLMetaElement>('meta[name="cairn-build"]')?.content;
}

/**
 * Whether this page was served by a Cairn server, its own origin's: the server stamps every page it
 * serves with its build (crates/cairn/src/assets.rs), and nothing else does. Such a page uses that
 * server and never asks which to connect to; the native shell and a bundle served as static files
 * have no server of their own.
 */
export function servedByCairn(): boolean {
  return !isTauri() && pageBuild() !== undefined;
}

/** Whether `server` is the Cairn server this page was served by. */
export function isPageOrigin(server: Pick<SavedServer, "url">): boolean {
  return servedByCairn() && server.url === normalizeBaseUrl(globalThis.location.origin);
}

/** Validates and normalizes a Cairn server URL entered by the user. */
export function validateServerUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = normalizeBaseUrl(raw);
  if (trimmed === "") {
    return { ok: false, error: "Enter a Cairn server URL." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Enter a valid http:// or https:// URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "The server URL must start with https:// or http://." };
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, error: "Remove any query string or fragment from the server URL." };
  }
  return { ok: true, url: normalizeBaseUrl(parsed.toString()) };
}

function cleanOptional(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function parseSavedServer(raw: unknown): SavedServer | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const id = cleanOptional(record["id"]);
  const urlRaw = cleanOptional(record["url"]);
  if (id === undefined || urlRaw === undefined) {
    return undefined;
  }
  const checked = validateServerUrl(urlRaw);
  if (!checked.ok) {
    return undefined;
  }
  const label = cleanOptional(record["label"]);
  const token = cleanOptional(record["token"]);
  const userName = cleanOptional(record["userName"]);
  const userEmail = cleanOptional(record["userEmail"]);
  return {
    id,
    url: checked.url,
    ...(label === undefined ? {} : { label }),
    ...(token === undefined ? {} : { token }),
    ...(userName === undefined ? {} : { userName }),
    ...(userEmail === undefined ? {} : { userEmail }),
  };
}

function writeServers(servers: readonly SavedServer[]): void {
  try {
    globalThis.localStorage.setItem(SERVERS_KEY, JSON.stringify(servers));
  } catch {
    // Storage unavailable; kept in memory for this session.
  }
}

/** Reads the persisted list of saved Cairn servers. */
export function storedServers(): SavedServer[] {
  try {
    const raw = globalThis.localStorage.getItem(SERVERS_KEY);
    if (raw === null) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map(parseSavedServer).filter((item): item is SavedServer => item !== undefined);
  } catch {
    return [];
  }
}

/** Returns the active server id, if one is currently selected. */
export function activeServerId(): string | undefined {
  try {
    return cleanOptional(globalThis.localStorage.getItem(ACTIVE_SERVER_KEY));
  } catch {
    return undefined;
  }
}

/** Persists the active server id (or clears it when `undefined`). */
export function selectActiveServer(id: string | undefined): void {
  try {
    if (id === undefined) {
      globalThis.localStorage.removeItem(ACTIVE_SERVER_KEY);
    } else {
      globalThis.localStorage.setItem(ACTIVE_SERVER_KEY, id);
    }
  } catch {
    // Storage unavailable.
  }
}

/** Returns the currently selected saved server, if any. */
export function activeServer(): SavedServer | undefined {
  const id = activeServerId();
  if (id === undefined) {
    return undefined;
  }
  return storedServers().find((server) => server.id === id);
}

let pageServer: string | undefined;

/** Records the server this tab shows: the saved selection is shared, and another tab may have changed it. */
export function setPageServer(url: string): void {
  pageServer = url;
}

/**
 * The address that opens in-app `path` in any browser: on the server this tab shows, since the page
 * itself may be the native shell's (`tauri://localhost`) or served by another server.
 */
export function pageUrl(path: string): string {
  return `${pageServer ?? globalThis.location.origin}${path}`;
}

/** `pageUrl` of the page being shown. */
export function currentPageUrl(): string {
  const { pathname, search, hash } = globalThis.location;
  return pageUrl(`${pathname}${search}${hash}`);
}

/**
 * Resolves the initial server on startup:
 * - In Tauri mode: returns the previously active saved server, or `undefined` (zero default domain).
 * - On a page a Cairn server served: that server, seeded and selected, whatever another tab or an
 *   earlier visit picked, since the page's address names a screen of that server's.
 * - On plain Web served from elsewhere: the server picked last, else the first saved, else `servingOrigin`.
 */
export function resolveInitialServer(servingOrigin: string): SavedServer | undefined {
  const current = activeServer();
  if (current !== undefined && !servedByCairn()) {
    return current;
  }
  if (isTauri()) {
    return undefined;
  }
  const existing = storedServers();
  if (existing.length > 0 && !servedByCairn()) {
    const first = existing[0];
    if (first !== undefined) {
      selectActiveServer(first.id);
      return first;
    }
  }
  const checked = validateServerUrl(servingOrigin);
  if (!checked.ok) {
    return undefined;
  }
  const own = existing.find((server) => server.url === checked.url) ?? upsertServer({ url: checked.url });
  selectActiveServer(own.id);
  return own;
}

function makeServerId(url: string): string {
  const host = url.replace(/^https?:\/\//, "").replace(/[^a-zA-Z0-9._-]+/g, "_");
  const suffix = Math.random().toString(36).slice(2, 8);
  return `srv_${host}_${suffix}`;
}

/** Adds a new saved server or updates an existing entry matching the same normalized URL. */
export function upsertServer(input: { url: string; label?: string | undefined; token?: string | undefined }): SavedServer {
  const url = normalizeBaseUrl(input.url);
  const label = cleanOptional(input.label);
  const token = cleanOptional(input.token);
  const servers = storedServers();
  const existing = servers.find((item) => item.url === url);
  const entry: SavedServer = {
    id: existing?.id ?? makeServerId(url),
    url,
    ...(label === undefined ? {} : { label }),
    ...(token === undefined ? {} : { token }),
    ...(existing?.userName === undefined ? {} : { userName: existing.userName }),
    ...(existing?.userEmail === undefined ? {} : { userEmail: existing.userEmail }),
  };
  const next = existing === undefined ? [...servers, entry] : servers.map((item) => (item.id === entry.id ? entry : item));
  writeServers(next);
  return entry;
}

/** Updates the cached signed-in user name/email for a saved server profile without disturbing its auth. */
export function updateServerProfile(id: string, profile: { userName?: string | undefined; userEmail?: string | undefined }): SavedServer | undefined {
  const servers = storedServers();
  const existing = servers.find((item) => item.id === id);
  if (existing === undefined) {
    return undefined;
  }
  const userName = cleanOptional(profile.userName) ?? existing.userName;
  const userEmail = cleanOptional(profile.userEmail) ?? existing.userEmail;
  if (userName === existing.userName && userEmail === existing.userEmail) {
    return existing;
  }
  const updated: SavedServer = {
    ...existing,
    ...(userName === undefined ? {} : { userName }),
    ...(userEmail === undefined ? {} : { userEmail }),
  };
  writeServers(servers.map((item) => (item.id === id ? updated : item)));
  return updated;
}

/** Removes a saved server by id; clears the active server if it was removed. */
export function removeServer(id: string): SavedServer[] {
  const next = storedServers().filter((item) => item.id !== id);
  writeServers(next);
  if (activeServerId() === id) {
    selectActiveServer(undefined);
  }
  return next;
}

/** Drops a saved server's token, which its server no longer accepts, so the browser's own sign-in is used instead. */
export function forgetServerToken(server: SavedServer): void {
  upsertServer({ url: server.url, label: server.label });
}

/** Human-readable name for a saved server: its optional label or its host. */
export function serverDisplayName(server: SavedServer): string {
  if (server.label !== undefined && server.label !== "") {
    return server.label;
  }
  try {
    return new URL(server.url).host;
  } catch {
    return server.url;
  }
}

/** Builds the `AuthTransport` for a saved server profile. */
export function authForServer(server: Pick<SavedServer, "token">): AuthTransport {
  return server.token !== undefined && server.token !== "" ? bearerAuth(server.token) : cookieAuth();
}

/**
 * Returns the `fetch` implementation to use for Cairn server calls: `@tauri-apps/plugin-http`
 * inside a real Tauri WebView (avoiding WebView CORS limits), the test bridge's `fetch` when
 * injected, or `globalThis.fetch` on plain web.
 */
export async function nativeFetch(): Promise<typeof globalThis.fetch> {
  const bridge = testBridge();
  if (bridge?.fetch !== undefined) {
    return bridge.fetch;
  }
  if (isRealTauri()) {
    try {
      const plugin = await import("@tauri-apps/plugin-http");
      return plugin.fetch;
    } catch {
      // Fall back to global fetch if plugin is unavailable.
    }
  }
  return globalThis.fetch.bind(globalThis);
}

/** Opens an external URL in the OS browser when running in Tauri, or via `window.open` otherwise. */
export async function openExternalUrl(url: string): Promise<void> {
  const bridge = testBridge();
  if (bridge?.openUrl !== undefined) {
    await bridge.openUrl(url);
    return;
  }
  if (isRealTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/** Whether `href` points to an external http(s) origin rather than an in-app route. */
export function isExternalHref(href: string, currentOrigin: string): boolean {
  try {
    const parsed = new URL(href, currentOrigin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return parsed.origin !== currentOrigin;
  } catch {
    return false;
  }
}

/**
 * Intercepts clicks on external links in Tauri mode so they open in the system browser instead of
 * replacing the app inside the WebView. Returns a cleanup function.
 */
export function installExternalLinkHandler(): () => void {
  if (!isTauri() || typeof document === "undefined") {
    return () => undefined;
  }
  const onClick = (event: MouseEvent): void => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const anchor = target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) {
      return;
    }
    if (!isExternalHref(anchor.href, window.location.origin)) {
      return;
    }
    event.preventDefault();
    void openExternalUrl(anchor.href);
  };
  document.addEventListener("click", onClick);
  return () => {
    document.removeEventListener("click", onClick);
  };
}
