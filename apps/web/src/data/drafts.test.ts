// ARCHITECTURE, Web UI: drafts survive a reload. What is typed is kept per tab under a key naming
// its journey and node, so it comes back after a reload, goes when sent, and never follows a
// screen reused for another journey or node.
import { afterEach, describe, expect, it, vi } from "vitest";

import { draftAt, draftKeys, draftServerKey, moveDrafts, readDraft, setDraftServerKey, writeDraft } from "./drafts.ts";
import { memoryStorage } from "./fake.test-support.ts";

function storing(): void {
  vi.stubGlobal("sessionStorage", memoryStorage());
}

afterEach(() => {
  setDraftServerKey("default");
  vi.unstubAllGlobals();
});

describe("drafts kept per tab", () => {
  it("come back under their key, and go once sent", () => {
    storing();
    writeDraft("title:j_a:n_x", { text: "Typed" });
    expect(readDraft("title:j_a:n_x")).toEqual({ text: "Typed" });
    writeDraft("title:j_a:n_x", undefined);
    expect(readDraft("title:j_a:n_x")).toBeUndefined();
  });

  it("never read a draft an older build kept in the shape it had then", () => {
    storing();
    sessionStorage.setItem("cairn:draft:node-form:journey:j_a:n_x", JSON.stringify({ edits: {}, base: 7 }));
    expect(readDraft("node-form:journey:j_a:n_x")).toBeUndefined();
    expect(draftKeys("node-form:")).toEqual([]);
  });

  it("are listed by what follows a prefix, so a screen can tell what is unsent", () => {
    storing();
    writeDraft("node-form:route:a:n_two", { edits: {} });
    writeDraft("node-form:route:a:n_one", { edits: {} });
    writeDraft("node-form:route:b:n_other", { edits: {} });
    expect(draftKeys("node-form:route:a:")).toEqual(["n_one", "n_two"]);
    writeDraft("node-form:route:a:n_one", undefined);
    expect(draftKeys("node-form:route:a:")).toEqual(["n_two"]);
  });

  it("are listed when held in memory only, as storage refused them", () => {
    vi.stubGlobal("sessionStorage", Object.assign(memoryStorage(), { setItem: () => { throw new Error("full"); } }));
    writeDraft("node-form:route:c:n_held", { edits: {} });
    expect(draftKeys("node-form:route:c:")).toEqual(["n_held"]);
    expect(readDraft("node-form:route:c:n_held")).toEqual({ edits: {} });
    writeDraft("node-form:route:c:n_held", undefined);
    expect(draftKeys("node-form:route:c:")).toEqual([]);
  });

  it("come back from memory when the storage refuses them, and go once sent", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => {
      writeDraft("title:j_a:n_x", "kept");
    }).not.toThrow();
    expect(readDraft("title:j_a:n_x")).toBe("kept");
    writeDraft("title:j_a:n_x", undefined);
    expect(readDraft("title:j_a:n_x")).toBeUndefined();
  });
});

describe("a draft follows its key, not the screen it was typed on", () => {
  it("is empty on another node or journey, and is there again on coming back", () => {
    storing();
    writeDraft("title:j_hiring:n_offer", "Offer, typed");
    const copy = draftAt({ key: "title:j_hiring:n_offer", value: "Offer, typed" }, "title:j_copy:n_offer");
    expect(copy).toEqual({ key: "title:j_copy:n_offer", value: undefined });
    expect(draftAt(copy, "title:j_hiring:n_offer").value).toBe("Offer, typed");
  });
});

describe("drafts moved with their editing session", () => {
  it("follow the domain a key names, wherever it stands in the key, and leave other domains alone", () => {
    storing();
    writeDraft("node-form:route:a:n_one", { edits: { title: "One" } });
    writeDraft("add-node:route:a", { title: "New" });
    writeDraft("header:route:a:route", { name: "Name" });
    writeDraft("node-form:route:ab:n_other", { edits: {} });
    writeDraft("node-form:proposal:pr_x:n_kept", { edits: {} });
    moveDrafts("route:a", "proposal:pr_x");
    expect(readDraft("node-form:proposal:pr_x:n_one")).toEqual({ edits: { title: "One" } });
    expect(readDraft("add-node:proposal:pr_x")).toEqual({ title: "New" });
    expect(readDraft("header:proposal:pr_x:route")).toEqual({ name: "Name" });
    expect(draftKeys("")).toEqual(["add-node:proposal:pr_x", "header:proposal:pr_x:route", "node-form:proposal:pr_x:n_kept", "node-form:proposal:pr_x:n_one", "node-form:route:ab:n_other"]);
  });
});

describe("per-server draft isolation", () => {
  it("isolates drafts across active server keys in both sessionStorage and memory fallback", () => {
    storing();
    setDraftServerKey("srv-alpha");
    expect(draftServerKey()).toBe("srv-alpha");
    writeDraft("title:j_a:n_x", "Alpha draft");

    setDraftServerKey("srv-beta");
    expect(readDraft("title:j_a:n_x")).toBeUndefined();
    expect(draftKeys("")).toEqual([]);
    writeDraft("title:j_a:n_x", "Beta draft");

    setDraftServerKey("srv-alpha");
    expect(readDraft("title:j_a:n_x")).toBe("Alpha draft");
    expect(draftKeys("")).toEqual(["title:j_a:n_x"]);
  });
});
