// I6: the out-of-date panel tells only the newest changes since the proposal was drafted.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Since } from "./Stale.tsx";

const tell = (items: string[]) =>
  renderToStaticMarkup(
    <Since items={items}>
      {(shown) => (
        <ul>
          {shown.map((each) => (
            <li key={each}>{each}</li>
          ))}
        </ul>
      )}
    </Since>,
  );

describe("Since", () => {
  const ten = Array.from({ length: 10 }, (_, at) => `change ${String(at + 1)}`);

  it("tells the newest three of ten changes and counts the other seven", () => {
    const markup = tell(ten);
    expect(markup.match(/<li>/g)).toHaveLength(3);
    expect(markup).toContain("change 10");
    expect(markup).toContain("change 8");
    expect(markup).not.toContain("change 7<");
    expect(markup).toContain("and 7 more since it was drafted");
  });

  it("counts nothing where every change is told", () => {
    const markup = tell(ten.slice(0, 3));
    expect(markup.match(/<li>/g)).toHaveLength(3);
    expect(markup).not.toContain("more since");
  });
});
