// A route's unsent input belongs to the proposal its edits are added to: one proposal's forms
// never reach another's, and removing a node takes the forms of everything beneath it.
import { afterEach, describe, expect, it, vi } from "vitest";

import { draftKeys, readDraft, writeDraft } from "../data/drafts.ts";
import { memoryStorage } from "../data/fake.test-support.ts";
import { domainOf, type Authored } from "./target.ts";
import { forgetRemoved, unsavedForms, unsavedLabel } from "./unsaved.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const route = { route: "r" };
const under = (id: string | undefined) => ({ target: route, proposal: id === undefined ? undefined : { id, title: "T", revision: 3 } }) as Pick<Authored, "target" | "proposal">;

describe("the domain a form's input belongs to", () => {
  it("is the proposal the edits are added to, so two proposals at the same revision share nothing", () => {
    expect(domainOf(under("pr_a"))).not.toBe(domainOf(under("pr_b")));
    expect(domainOf(under("pr_a"))).not.toBe(domainOf(under(undefined)));
  });

  it("is never a prefix of another's, so a family of drafts lists only its own", () => {
    vi.stubGlobal("sessionStorage", memoryStorage());
    writeDraft(`node-form:${domainOf(under("pr_a"))}:n_x`, { edits: {} });
    writeDraft(`node-form:${domainOf(under("pr_ab"))}:n_y`, { edits: {} });
    writeDraft(`node-form:${domainOf(under(undefined))}:n_z`, { edits: {} });
    expect(draftKeys(`node-form:${domainOf(under("pr_a"))}:`)).toEqual(["n_x"]);
  });
});

describe("forgetting what a removal took", () => {
  it("clears the forms of the removed node and of everything beneath it, and no other node's", () => {
    vi.stubGlobal("sessionStorage", memoryStorage());
    const domain = domainOf(under("pr_a"));
    for (const key of ["n_parent", "n_child", "n_other"]) {
      for (const form of ["node-form", "resource-form"]) {
        writeDraft(`${form}:${domain}:${key}`, { edits: {} });
      }
    }
    forgetRemoved(under("pr_a") as Authored, [{ key: "n_parent" }, { key: "n_child" }]);
    expect(draftKeys(`node-form:${domain}:`)).toEqual(["n_other"]);
    expect(draftKeys(`resource-form:${domain}:`)).toEqual(["n_other"]);
    expect(readDraft(`node-form:${domain}:n_other`)).toEqual({ edits: {} });
  });
});

describe("an unfinished form, named for the held Publish", () => {
  it("says which node, which part of it, and which popover's form", () => {
    const title = (key: string) => (key === "n_a" ? "Setup" : key);
    expect(unsavedLabel({ what: "node", node: "n_a", field: "" }, title)).toBe("Setup");
    expect(unsavedLabel({ what: "resource", node: "n_a", field: "" }, title)).toBe("a resource of Setup");
    expect(unsavedLabel({ what: "added", field: "" }, title)).toBe("the node being added");
    expect(unsavedLabel({ what: "header", field: "" }, title)).toBe("the name and description");
  });
});

describe("the forms that hold Publish", () => {
  const kept = { nodes: ["n_kept", "n_gone"], resources: ["n_gone"], role: false, kind: false, palette: true, header: false };

  it("leave out a node the proposal no longer holds, since its form is gone with it", () => {
    const forms = unsavedForms(kept, new Set(["n_kept"]));
    expect(forms.map((form) => [form.what, form.node])).toEqual([
      ["node", "n_kept"],
      ["added", undefined],
    ]);
  });

  it("keep every node's form while the proposal's graph is not known", () => {
    expect(unsavedForms(kept, undefined).filter((form) => form.node === "n_gone")).toHaveLength(2);
  });
});
