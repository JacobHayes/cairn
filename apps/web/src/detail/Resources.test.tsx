// A10: a guidance row is its type and one anchor, the title or else the address; a tip is its
// title and its markdown.
import type { Schema } from "@cairn/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Ready } from "./model.ts";
import { Item } from "./Resources.tsx";

const row = (resource: Schema<"Resource">) => renderToStaticMarkup(<ul><Item view={{} as Ready} node="n_a" resource={resource} /></ul>);
const anchors = (markup: string) => [...markup.matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((match) => [match[1], match[2]]);

describe("a guidance row", () => {
  it("shows a titled link as its title alone, and an untitled one as its address", () => {
    const titled = row({ key: "a_t", title: "Report template", template: "https://example.org/t" });
    expect(anchors(titled)).toEqual([["https://example.org/t", "Report template"]]);
    expect(titled.split("https://example.org/t")).toHaveLength(2);
    expect(anchors(row({ key: "a_e", example: "https://example.org/e" }))).toEqual([["https://example.org/e", "https://example.org/e"]]);
  });

  it("shows a tip's title, then its markdown", () => {
    const markup = row({ key: "a_tip", title: "Hint", tip: "Ask **early**, see https://example.org/h." });
    expect(markup).toContain("<strong>early</strong>");
    expect(anchors(markup)).toEqual([["https://example.org/h", "https://example.org/h"]]);
  });
});
