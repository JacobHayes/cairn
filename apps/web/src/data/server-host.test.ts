// C16: the journey index's query as `GET /api/journeys` reads it: repeated statuses and identities,
// and nothing for a filter left empty. A domain document is read only under the build the page
// was loaded from (ARCHITECTURE, Web UI: version skew).
import { afterEach, describe, expect, it, vi } from "vitest";

import { Skewed } from "./host.ts";
import { bearerAuth, cookieAuth, fetchTicks, indexParams, normalizeBaseUrl, serverHost, type AuthTransport } from "./server-host.ts";

describe("the index's query parameters", () => {
  it("names each filter given and leaves out the empty ones", () => {
    expect(indexParams({ status: ["active"], route: "r", version: 2, referencing: ["who_a", "who_b"], after: "j_x" })).toEqual({
      status: ["active"],
      route: "r",
      version: 2,
      referencing: ["who_a", "who_b"],
      after: "j_x",
    });
    expect(indexParams({ owner: ["who_a"] })).toEqual({ owner: ["who_a"] });
    expect(indexParams({ status: [], referencing: [], owner: [] })).toEqual({});
    expect(indexParams()).toEqual({});
  });
});

describe("a journey's document", () => {
  const digest = "ab".repeat(32);

  /** The server host of a page loaded from `build`, over a server that stamps every answer with `headers`. */
  function stampedWith(headers: Record<string, string>, build: string | undefined) {
    const customFetch: typeof globalThis.fetch = () => Promise.resolve(new Response("{}", { headers }));
    return serverHost({ baseUrl: "http://cairn.test", fetch: customFetch, auth: cookieAuth(), build });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is read under the page's build, and refused as skew under another or none; a page with none (Vite's dev server) compares nothing", async () => {
    await expect(stampedWith({ "cairn-build": digest }, digest).documentText("j_one")).resolves.toBe("{}");
    await expect(stampedWith({ "cairn-build": "cd".repeat(32) }, digest).documentText("j_one")).rejects.toBeInstanceOf(Skewed);
    await expect(stampedWith({}, digest).documentText("j_one")).rejects.toBeInstanceOf(Skewed);
    await expect(stampedWith({}, undefined).documentText("j_one")).resolves.toBe("{}");
  });
});

describe("ServerHostConfig and AuthTransport", () => {
  it("normalizes trailing slashes and whitespace on baseUrl", () => {
    expect(normalizeBaseUrl("  https://cairn.example.com///  ")).toBe("https://cairn.example.com");
    expect(normalizeBaseUrl("")).toBe("");
  });

  it("sends bearer and async auth headers through custom fetch", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const customFetch: typeof globalThis.fetch = (input) => {
      const req = input instanceof Request ? input : new Request(input);
      seen.push({ url: req.url, auth: req.headers.get("authorization") });
      return Promise.resolve(new Response(JSON.stringify({}), { headers: { "content-type": "application/json" } }));
    };

    const host = serverHost({ baseUrl: "https://cairn.example.com/", fetch: customFetch, auth: bearerAuth("tok_123") });
    await host.capabilities();

    const asyncAuth: AuthTransport = {
      headers: () => Promise.resolve({ Authorization: "Bearer refreshed_456" }),
      credentials: "omit",
    };
    const host2 = serverHost({ baseUrl: "https://cairn.example.com", fetch: customFetch, auth: asyncAuth });
    await host2.capabilities();

    expect(seen).toEqual([
      { url: "https://cairn.example.com/api/capabilities", auth: "Bearer tok_123" },
      { url: "https://cairn.example.com/api/capabilities", auth: "Bearer refreshed_456" },
    ]);
  });

  it("streams SSE ticks over fetchTicks with auth headers and aborts cleanly on close", async () => {
    const encoder = new TextEncoder();
    let aborted = false;
    const customFetch: typeof globalThis.fetch = (_input, init) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('event: tick\ndata: {"of":{"domain":"deployment"},"revision":4}\n\n'));
        },
      });
      return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
    };

    const open = fetchTicks("https://cairn.example.com", customFetch, bearerAuth("tok_sse"));
    const ticks: unknown[] = [];
    let opened = false;
    const close = open(["deployment"], {
      opened: () => {
        opened = true;
      },
      tick: (tick) => {
        ticks.push(tick);
      },
      dropped: () => undefined,
    });

    await vi.waitFor(() => {
      expect(opened).toBe(true);
      expect(ticks).toEqual([{ of: { domain: "deployment" }, revision: 4 }]);
    });
    close();
    expect(aborted).toBe(true);
  });
});
