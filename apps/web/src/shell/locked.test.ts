// How a failed session start on the page's own server chooses what the sign-in screen shows, and
// how a refused sign-in's problem is taken out of the address.
import type { Schema } from "@cairn/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memoryStorage } from "../data/fake.test-support.ts";
import { ReadFailed } from "../data/host.ts";
import { storedServers, upsertServer } from "../native/runtime.ts";
import { lockedOut, takeSignInProblem } from "./locked.ts";

const OFFER: Schema<"SignIns"> = { sign_ins: [{ provider: "auth0", path: "/api/auth/auth0/sign-in" }] };

function failed(status: number): ReadFailed {
  return new ReadFailed({ status, message: `answered ${String(status)}` });
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lockedOut", () => {
  it("asks a browser the server does not know to sign in with what it offers, saying why the last sign-in was refused", async () => {
    const server = upsertServer({ url: "https://cairn.example.com" });
    const locked = await lockedOut(server, failed(401), "unverified_email", () => Promise.resolve(OFFER));
    expect(locked).toEqual({ kind: "sign-in", offer: OFFER, problem: "unverified_email" });
  });

  it("says no sign-in is on offer when the server offers none", async () => {
    const server = upsertServer({ url: "https://cairn.example.com" });
    const locked = await lockedOut(server, failed(401), undefined, () => Promise.resolve({ sign_ins: [] }));
    expect(locked).toEqual({ kind: "no-sign-in" });
  });

  it("forgets a saved token the server refused, and only on a 401", async () => {
    const server = upsertServer({ url: "https://cairn.example.com", label: "Work", token: "tok_dead" });
    await lockedOut(server, failed(403), undefined, () => Promise.resolve(OFFER));
    expect(storedServers()[0]?.token).toBe("tok_dead");
    await lockedOut(server, failed(401), undefined, () => Promise.resolve(OFFER));
    expect(storedServers()).toEqual([{ id: server.id, url: server.url, label: "Work" }]);
  });

  it("is refused on a 403, and unreachable on any other failure or when the sign-ins cannot be read", async () => {
    const server = upsertServer({ url: "https://cairn.example.com" });
    const never = () => Promise.reject(new Error("not asked"));
    expect(await lockedOut(server, failed(403), undefined, never)).toEqual({ kind: "refused", message: "answered 403" });
    expect(await lockedOut(server, failed(503), undefined, never)).toEqual({ kind: "unreachable", message: "answered 503" });
    expect(await lockedOut(server, new TypeError("Failed to fetch"), undefined, never)).toEqual({ kind: "unreachable", message: "Failed to fetch" });
    const down = () => Promise.reject(new Error("sign-ins: answered 502"));
    expect(await lockedOut(server, failed(401), undefined, down)).toEqual({ kind: "unreachable", message: "sign-ins: answered 502" });
  });
});

describe("takeSignInProblem", () => {
  function at(href: string) {
    const replaceState = vi.fn();
    vi.stubGlobal("location", { href });
    vi.stubGlobal("history", { state: { key: "k" }, replaceState });
    return replaceState;
  }

  it("reads the problem and drops it from the address, keeping the rest", () => {
    const replaceState = at("https://cairn.example.com/journeys?tab=next&sign_in_problem=expired#n_1");
    expect(takeSignInProblem()).toBe("expired");
    expect(replaceState).toHaveBeenCalledWith({ key: "k" }, "", new URL("https://cairn.example.com/journeys?tab=next#n_1"));
  });

  it("drops a name it does not know without reporting it, and leaves an address with none alone", () => {
    const replaceState = at("https://cairn.example.com/?sign_in_problem=nonsense");
    expect(takeSignInProblem()).toBeUndefined();
    expect(replaceState).toHaveBeenCalledWith({ key: "k" }, "", new URL("https://cairn.example.com/"));
    const untouched = at("https://cairn.example.com/journeys");
    expect(takeSignInProblem()).toBeUndefined();
    expect(untouched).not.toHaveBeenCalled();
  });
});
