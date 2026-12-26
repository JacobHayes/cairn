// C1 against the real engine: what the fixtures' condition lines say on hover, so the sentence
// cannot drift from the condition the engine holds.
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { conditionNames } from "../authoring/condition.ts";
import { derivedJourney, journeyAfter, seeded, type DerivedJourney, type Fixtures } from "../authoring/engine.test-support.ts";
import { KINDS } from "../detail/model.ts";
import { identityName } from "../detail/sections.tsx";
import { journeyLooks } from "./journey.ts";
import { linesOf, type Line } from "./model.ts";
import { lineWaitWords } from "./words.ts";

let host: Fixtures;
const held: DerivedJourney[] = [];

beforeAll(async () => {
  host = await seeded();
});

afterEach(() => {
  held.splice(0).forEach((each) => { each.free(); });
});

/** The lines of a fixture journey's whole graph, as the canvas builds them; `text` is the journey's document when it is not the fixture's. */
function linesOfJourney(journey: string, text = host.documentText(journey)): { lines: Line[]; key: (title: string) => string } {
  const opened = derivedJourney(host, text);
  held.push(opened);
  const { ready } = opened;
  const graph = ready.journey.graph.nodes ?? [];
  const level = opened.project({ projection: "level", shown: KINDS });
  const looks = journeyLooks(ready, { mine: [], owned: [] });
  const names = conditionNames((decision) => graph.find((node) => node.key === decision), (identity) => identityName(ready, identity));
  const key = (title: string) => {
    const found = graph.find((node) => node.title === title);
    if (found === undefined) {
      throw new Error(`no node titled ${title}`);
    }
    return found.key;
  };
  return { lines: linesOf(level, graph, names, looks), key };
}

/** What hovering the line from `requirement` to `dependent` says. */
function hover(journey: string, requirement: string, dependent: string): string {
  const { lines, key } = linesOfJourney(journey);
  const found = lines.find((line) => line.from === key(requirement) && line.to === key(dependent));
  if (found === undefined) {
    throw new Error(`no line from ${requirement} to ${dependent}`);
  }
  return found.sentence;
}

describe("what a condition line says, over the fixtures", () => {
  it("says the answer a node applies under, in the words the condition is written in", () => {
    expect(hover("j_vendor_eval", "Partner runs testing", "Partner-led")).toBe('"Partner-led" applies only if "Partner runs testing" is yes, and waits for that answer');
    expect(hover("j_vendor_eval", "Comparison set", "Comparison baseline")).toBe('"Comparison baseline" applies only if "Comparison set" is not "none", and waits for that answer');
  });

  it("reads a node that applies when the decision is not yes differently from one that applies when it is", () => {
    const positive = hover("j_hiring", "Make an offer", "Offer letter");
    const negated = hover("j_hiring", "Make an offer", "Close out with the candidate");
    expect(positive).toBe('"Offer letter" applies only if "Make an offer" is yes, and waits for that answer');
    expect(negated).toBe('"Close out with the candidate" applies unless "Make an offer" is yes, and waits for that answer');
  });

  it("does not call a condition answered when its decision was skipped and so stopped gating without an answer", async () => {
    const id = "j_words_skipped";
    await host.patch({ patch: { id: "p_words_skipped_start", target: { journey: id }, base_revision: 0, mutations: [{ op: "create_journey", name: "Skipped decision", from: { route: "hiring-loop", version: 1 } }] } });
    const fresh = linesOfJourney(id);
    const decision = fresh.key("Make an offer");
    const line = (found: ReturnType<typeof linesOfJourney>) => found.lines.find((each) => each.from === decision && each.to === found.key("Close out with the candidate"));
    expect(line(fresh) && lineWaitWords(line(fresh) as Line)).toBe("waiting for the answer");
    const skipped = linesOfJourney(id, journeyAfter(host, id, [{ op: "transition", node: decision, transition: { skip: { reason: "not needed" } } }]));
    expect(line(skipped) && lineWaitWords(line(skipped) as Line)).toBe("no longer waiting");
  });

  it("says a settled condition line answered when its decision has an answer", () => {
    const { lines, key } = linesOfJourney("j_hiring");
    const line = lines.find((each) => each.from === key("Make an offer") && each.to === key("Offer letter"));
    expect(line && lineWaitWords(line)).toBe("answered");
  });
});
