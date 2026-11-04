// A route's description is markdown wherever the card shows it.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { RouteRead } from "../data/reads.ts";
import { RouteFacts } from "./RouteCard.tsx";

describe("RouteFacts", () => {
  it("renders the description's bold and bare address", () => {
    const read = { route: { header: { id: "r", name: "R", description: "A **plain** route; see https://example.org/r." }, revision: 1, versions: [] } } as unknown as RouteRead;
    const markup = renderToStaticMarkup(<RouteFacts read={read} />);
    expect(markup).toContain("<strong>plain</strong>");
    expect(markup).toContain('<a href="https://example.org/r"');
  });
});
