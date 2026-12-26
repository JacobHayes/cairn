// A10, G1: a link row is its type and one anchor, the title or else the address.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LinkRow } from "./LinkRow.tsx";

const anchors = (markup: string) => [...markup.matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((match) => [match[1], match[2]]);

describe("LinkRow", () => {
  it("shows one anchor whose text is the title, and the address nowhere else", () => {
    const markup = renderToStaticMarkup(<LinkRow type="template" title="Report template" address="https://example.org/t" />);
    expect(anchors(markup)).toEqual([["https://example.org/t", "Report template"]]);
    expect(markup.split("https://example.org/t")).toHaveLength(2);
  });

  it("is the address when there is no title", () => {
    expect(anchors(renderToStaticMarkup(<LinkRow type="reference" title={undefined} address="https://example.org/r" />))).toEqual([["https://example.org/r", "https://example.org/r"]]);
    expect(anchors(renderToStaticMarkup(<LinkRow type="reference" title="" address="https://example.org/r" />))).toEqual([["https://example.org/r", "https://example.org/r"]]);
  });

  it("shows an address that may not open as text with no anchor", () => {
    const markup = renderToStaticMarkup(<LinkRow type="reference" title="Local" address="javascript:alert(1)" />);
    expect(markup).not.toContain("<a");
    expect(markup).toContain("javascript:alert(1)");
  });
});
