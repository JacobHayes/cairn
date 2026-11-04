// G1: a note or link on a node reads as one row: a link is its type and one anchor, the title or else the address; a note is its text.
import type { Schema } from "@cairn/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Item } from "./Attachments.tsx";
import type { Annotation } from "./model.ts";
import type { NodeWrite } from "./write.ts";

const row = (body: Schema<"AnnotationBody">, held?: string) => {
  const annotation = { body, created_by: "who_a", created_at: "2026-11-02T09:00:00Z" } as Annotation;
  return renderToStaticMarkup(<ul><Item annotation={annotation} today="2026-11-04" userWords={() => "Sam"} write={{ writable: true } as NodeWrite} held={held} onEdit={() => undefined} /></ul>);
};
const anchors = (markup: string) => [...markup.matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((match) => [match[1], match[2]]);

describe("a note or link row", () => {
  it("shows a titled link as one anchor whose text is the title", () => {
    const markup = row({ key: "a_one", node: "n_a", title: "Draft report", artifact: "https://example.org/draft" });
    expect(anchors(markup)).toEqual([["https://example.org/draft", "Draft report"]]);
    expect(markup.split("https://example.org/draft")).toHaveLength(2);
  });

  it("shows an untitled link as one anchor whose text is the address", () => {
    expect(anchors(row({ key: "a_two", node: "n_a", conversation: "https://example.org/thread" }))).toEqual([["https://example.org/thread", "https://example.org/thread"]]);
  });

  it("renders a note's text as markdown, with its author", () => {
    const markup = row({ key: "a_three", node: "n_a", note: "Agreed, **see** https://example.org/n." });
    expect(markup).toContain("<strong>see</strong>");
    expect(anchors(markup)).toEqual([["https://example.org/n", "https://example.org/n"]]);
    expect(markup).toContain("Added by Sam");
  });

  it("holds Edit while another form is open, and says why", () => {
    const body = { key: "a_four", node: "n_a", note: "Text" };
    expect(row(body, "Save or cancel the form below first")).toContain('aria-disabled="true"');
    expect(row(body)).not.toContain("aria-disabled");
  });
});
