// Notes and descriptions render as markdown, and nothing a note says runs in the page.
import { BODY_BYTES_MAX } from "@cairn/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MARKDOWN_NESTING_DEPTH_MAX, Markdown, plainText, safeHref } from "./markdown.tsx";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);
const anchors = (text: string) => [...html(text).matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((match) => [match[1], match[2]]);

describe("Markdown", () => {
  it("renders inline code, emphasis, and web links", () => {
    const out = html("Use `x`, **bold**, *em*, _soft_, and [docs](https://example.org/a).");
    expect(out).toContain("<code>x</code>");
    expect(out).toContain("<strong>bold</strong>");
    expect(out).toContain("<em>em</em>");
    expect(out).toContain("<em>soft</em>");
    expect(anchors("[docs](https://example.org/a)")).toEqual([["https://example.org/a", "docs"]]);
    expect(html("[docs](https://example.org/a)")).toContain('target="_blank" rel="noopener noreferrer"');
  });

  it("keeps raw HTML as text and links only safe addresses", () => {
    const out = html('<img src=x onerror="alert(1)"> [run](javascript:alert(1))');
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<a");
    expect(safeHref("mailto:someone@example.org")).toBe(true);
    expect(safeHref("javascript:alert(1)")).toBe(false);
  });

  it("emphasises across an underscore inside the words, and gives a host with a query or fragment https", () => {
    expect(html("_foo_bar_")).toBe('<div class="markdown"><p><em>foo_bar</em></p></div>');
    expect(anchors("[search](example.org?q=abc) and [guide](example.org#part)")).toEqual([
      ["https://example.org?q=abc", "search"],
      ["https://example.org#part", "guide"],
    ]);
  });

  it("does not italicise an underscore inside a word", () => {
    const out = html("The `set_node_field` call, and set_node_field bare, and snake_case_name.");
    expect(out).not.toContain("<em>");
    expect(html("set_node_field")).toBe('<div class="markdown"><p>set_node_field</p></div>');
  });

});

describe("Markdown links", () => {
  it("links a bare address without the sentence's full stop, and does not read its underscore as emphasis", () => {
    const out = html("see https://example.org/a_b.");
    expect(anchors("see https://example.org/a_b.")).toEqual([["https://example.org/a_b", "https://example.org/a_b"]]);
    expect(out).toContain("</a>.");
    expect(out).not.toContain("<em>");
  });

  it("stops a bare address at a closing angle bracket or a quote", () => {
    expect(anchors("<https://example.org/guide> and \"https://example.org/q\"")).toEqual([
      ["https://example.org/guide", "https://example.org/guide"],
      ["https://example.org/q", "https://example.org/q"],
    ]);
  });

  it("closes bold after italics inside it", () => {
    expect(html("**strong *em***")).toBe('<div class="markdown"><p><strong>strong <em>em</em></strong></p></div>');
  });

  it("does not close bold inside a code span", () => {
    expect(html("**Use `a**b`** now")).toBe('<div class="markdown"><p><strong>Use <code>a**b</code></strong> now</p></div>');
    expect(plainText("**Use `a**b`** now")).toBe("Use a**b now");
  });

  it("leaves a closing bracket nothing opened out of a bare address", () => {
    expect(anchors("[see https://example.org/a]")).toEqual([["https://example.org/a", "https://example.org/a"]]);
  });

  it("links www addresses with https and drops closing punctuation and an unbalanced parenthesis", () => {
    expect(anchors("(see www.example.org/x), then https://example.org/p_(q)!")).toEqual([
      ["https://www.example.org/x", "www.example.org/x"],
      ["https://example.org/p_(q)", "https://example.org/p_(q)"],
    ]);
  });

  it("gives a scheme-less host https, and shows the words of a link it may not open", () => {
    expect(anchors("[plan](example.org/plan)")).toEqual([["https://example.org/plan", "plan"]]);
    for (const written of ["[x](javascript:alert(1))", "[x](/relative)", "[x](#frag)", "[x](data:text/html,hi)"]) {
      expect(html(written)).toBe('<div class="markdown"><p>x</p></div>');
    }
  });

  it("keeps balanced parentheses inside an href", () => {
    expect(anchors("[x](https://en.example.org/A_(b))")).toEqual([["https://en.example.org/A_(b)", "x"]]);
  });

  it("shows an image as a link to its source and loads nothing", () => {
    const out = html("![the chart](https://example.org/c.png)");
    expect(out).not.toContain("<img");
    expect(anchors("![the chart](https://example.org/c.png)")).toEqual([["https://example.org/c.png", "the chart"]]);
  });

  it("does not link inside code, or inside a link's own label", () => {
    expect(html("`https://example.org`")).not.toContain("<a");
    expect(html("```\nsee https://example.org\n```")).not.toContain("<a");
    expect(anchors("[https://example.org/a](https://example.org/b)")).toEqual([["https://example.org/b", "https://example.org/a"]]);
  });

});

describe("Markdown blocks", () => {
  it("nests a list by indentation inside the item above, with continuation lines", () => {
    expect(html("- a\n  - b")).toBe('<div class="markdown"><ul><li>a<ul><li>b</li></ul></li></ul></div>');
    expect(html("- a\n  more of a\n- b")).toBe('<div class="markdown"><ul><li>a more of a</li><li>b</li></ul></div>');
    expect(html("1. a\n   - b\n2. c")).toBe('<div class="markdown"><ol><li>a<ul><li>b</li></ul></li><li>c</li></ol></div>');
  });

  it("keeps a list one list across blank lines, numbered on from where it started", () => {
    expect(html("- a\n\n- b\n\n  more of b")).toBe('<div class="markdown"><ul><li>a</li><li>b<p>more of b</p></li></ul></div>');
    expect(html("3. a\n\n4. b")).toBe('<div class="markdown"><ol start="3"><li>a</li><li>b</li></ol></div>');
    expect(html("- a\n\nafter\n\n- c")).toBe('<div class="markdown"><ul><li>a</li></ul><p>after</p><ul><li>c</li></ul></div>');
    expect(html("> a\n\n> b")).toBe('<div class="markdown"><blockquote>a</blockquote><blockquote>b</blockquote></div>');
  });

  it("gives an indented line to the item whose text its indent reaches", () => {
    expect(html("- Parent\n  - Child\n\n  Parent detail")).toBe('<div class="markdown"><ul><li>Parent<ul><li>Child</li></ul><p>Parent detail</p></li></ul></div>');
    expect(html("- Parent\n  - Child\n    Child detail")).toBe('<div class="markdown"><ul><li>Parent<ul><li>Child Child detail</li></ul></li></ul></div>');
    expect(plainText("- Parent\n  - Child\n\n  Parent detail")).toBe("Parent\nChild\nParent detail");
  });

  it("handles inline triple backticks, parens in link labels, dotted filenames, and indented quotes", () => {
    expect(html("```foo```\n\nnext")).toBe('<div class="markdown"><p><code>foo</code></p><p>next</p></div>');
    expect(anchors("[see (a](https://example.org/a)")).toEqual([["https://example.org/a", "see (a"]]);
    expect(anchors("[spec](route.yaml) and [release](v1.2)")).toEqual([]);
    expect(html("- a\n\n  > note")).toContain("<blockquote>note</blockquote>");
  });

  it("ends a bulleted list where a numbered list starts, and the reverse", () => {
    expect(html("- a\n1. b")).toBe('<div class="markdown"><ul><li>a</li></ul><ol><li>b</li></ol></div>');
    expect(html("1. a\n- b")).toBe('<div class="markdown"><ol><li>a</li></ol><ul><li>b</li></ul></div>');
  });

  it("stops nesting at the depth limit", () => {
    const deep = Array.from({ length: MARKDOWN_NESTING_DEPTH_MAX + 2 }, (_, level) => `${"  ".repeat(level)}- l${String(level)}`).join("\n");
    expect(html(deep).match(/<ul>/g)).toHaveLength(MARKDOWN_NESTING_DEPTH_MAX);
  });

  it("joins a single newline with a space, and renders quotes, headings, and fences", () => {
    expect(html("one\ntwo")).toBe('<div class="markdown"><p>one two</p></div>');
    const out = html("# Title\n\n> quoted\n\n```\nraw *text*\n```");
    expect(out).toContain('<p class="markdown-heading"><strong>Title</strong></p>');
    expect(out).toContain("<blockquote>quoted</blockquote>");
    expect(out).toContain("<code>raw *text*</code>");
  });
});

describe("Markdown constructs as long as the body allows", () => {
  const long = "a".repeat(5000);
  it("links and emphasises across more than a thousand characters", () => {
    expect(anchors(`[x](https://example.org/${long})`)).toEqual([[`https://example.org/${long}`, "x"]]);
    expect(anchors(`[${long}](https://example.org/p)`)).toEqual([["https://example.org/p", long]]);
    expect(html(`_${long}_`)).toContain(`<em>${long}</em>`);
    expect(plainText(`[${long}](https://example.org/p) _${long}_`)).toBe(`${long} ${long}`);
  });

  it("shows a long unsafe link as its words", () => {
    expect(plainText(`[x](javascript:${long})`)).toBe("x");
    expect(html(`[x](/${long})`)).not.toContain("<a");
  });
});

describe("Markdown at the body limit", () => {
  const BODY_BYTES = BODY_BYTES_MAX;
  // Text that makes a reader look to the end for what never closes, at every mark: each must stay quick at the limit.
  const hostile: Record<string, string> = {
    "open brackets": "[".repeat(BODY_BYTES),
    "open links": "[a](b".repeat(BODY_BYTES / 5),
    "closing parentheses on an address": `https://example.org/${")".repeat(BODY_BYTES - 20)}`,
    "closing brackets on an address": `https://example.org/${"]".repeat(BODY_BYTES - 20)}`,
    "open underscores": " _a".repeat(BODY_BYTES / 3),
    "open stars": " *a".repeat(BODY_BYTES / 3),
    "open code and strong": "`a **b ".repeat(BODY_BYTES / 7),
    "strong around code": "**`a`".repeat(BODY_BYTES / 5),
    "fenced blocks": "```\na\n```\n".repeat(BODY_BYTES / 10),
  };
  it.each(Object.entries(hostile))("reads %s in well under a second", (_, text) => {
    const started = performance.now();
    html(text);
    plainText(text);
    expect(performance.now() - started).toBeLessThan(1000);
  });
  it("forwards data-testid to its container", () => {
    expect(renderToStaticMarkup(<Markdown text="Note" data-testid="history-note" />)).toContain('data-testid="history-note"');
  });
});

describe("plainText", () => {
  it("drops the marks and keeps a link's words", () => {
    expect(plainText("**Bold** [the plan](https://x.org)")).toBe("Bold the plan");
  });

  it("is the first paragraph on one line when asked", () => {
    expect(plainText("We chose **Partner**: see [the memo](https://example.org).\nOn two lines.\n\nMore detail.", { firstParagraph: true })).toBe("We chose Partner: see the memo. On two lines.");
    expect(plainText("- a\n  - b\n\nmore", { firstParagraph: true })).toBe("a b");
  });
});
