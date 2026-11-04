// A10: how a resource reads, once, for the guidance and the author's list.
import { describe, expect, it } from "vitest";

import { addressOf, nameOf, typeOf } from "./resource-kind.ts";

describe("a resource's kind and name", () => {
  it("reads each content as its type, and only a link has an address", () => {
    expect(typeOf({ key: "a_1", example: "https://example.org/e" })).toBe("example");
    expect(addressOf({ key: "a_1", example: "https://example.org/e" })).toBe("https://example.org/e");
    expect(addressOf({ key: "a_2", tip: "Ask early" })).toBeUndefined();
    expect(addressOf({ key: "a_3", message_draft: "Hello" })).toBeUndefined();
  });

  it("names an untitled resource by what it holds and never by its key", () => {
    expect(nameOf({ key: "a_ab12", title: "Plan", reference: "https://example.org/r" })).toBe("Plan");
    expect(nameOf({ key: "a_ab12", template: "https://example.org/t" })).toBe("https://example.org/t");
    expect(nameOf({ key: "a_ab12", tip: "**Ask** early.\n\nMore." })).toBe("Ask early.");
    expect(nameOf({ key: "a_ab12", message_draft: "Hello" })).toBe("message draft");
  });
});
