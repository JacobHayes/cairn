import { describe, expect, it } from "vitest";

import type { Deployment, Identity } from "./model.ts";
import { journeyPeople, nameable, peopleGroups } from "./scope.ts";

const ana: Identity = { key: "who_ana", name: "Ana", emails: ["ana@example.com"] };
const zoe: Identity = { key: "who_zoe", name: "Zoe", emails: ["zoe@example.com"] };
const chen: Identity = { key: "who_chen", name: "Chen", emails: ["chen@example.com"] };
const vendorReviewer: Identity = { key: "who_rev", name: "Alex Vendor", journey: "j_vendor" };
const vendorSecond: Identity = { key: "who_rev2", name: "Bea Vendor", journey: "j_vendor" };
const hiringCandidate: Identity = { key: "who_cand", name: "Sam Candidate", journey: "j_hiring" };

const deployment: Deployment = {
  revision: 1,
  identities: [zoe, chen, hiringCandidate, vendorSecond, ana, vendorReviewer],
};

describe("nameable", () => {
  it("includes shared identities and only the requested journey's local identities", () => {
    const keys = nameable(deployment, { journey: "j_vendor" }).map((each) => each.key);
    expect(keys).toContain("who_ana");
    expect(keys).toContain("who_zoe");
    expect(keys).toContain("who_chen");
    expect(keys).toContain("who_rev");
    expect(keys).toContain("who_rev2");
    expect(keys).not.toContain("who_cand");
  });

  it("excludes all journey-local identities for routes and the global Identities page", () => {
    expect(nameable(deployment, "route").map((each) => each.key)).toEqual(["who_zoe", "who_chen", "who_ana"]);
    expect(nameable(deployment, "global").map((each) => each.key)).toEqual(["who_zoe", "who_chen", "who_ana"]);
  });
});

describe("peopleGroups", () => {
  it("orders Users -> Shared -> Only in this journey, sorts each alphabetically, and puts users first regardless of name", () => {
    const groups = peopleGroups(nameable(deployment, { journey: "j_vendor" }), new Set(["who_zoe"]));
    expect(groups.map((group) => [group.kind, group.label, group.identities.map((each) => each.key)])).toEqual([
      ["users", "Users", ["who_zoe"]],
      ["shared", "Shared", ["who_ana", "who_chen"]],
      ["local", "Only in this journey", ["who_rev", "who_rev2"]],
    ]);
  });

  it("omits empty groups and does not treat having an email as being a user", () => {
    const groups = peopleGroups([chen, ana], new Set());
    expect(groups.map((group) => group.kind)).toEqual(["shared"]);
    expect(groups[0]?.identities.map((each) => each.key)).toEqual(["who_ana", "who_chen"]);
  });

  it("folds non-local identities into Shared while users is undefined (still loading)", () => {
    const groups = peopleGroups([zoe, vendorReviewer], undefined);
    expect(groups.map((group) => [group.kind, group.identities.map((each) => each.key)])).toEqual([
      ["shared", ["who_zoe"]],
      ["local", ["who_rev"]],
    ]);
  });
});

describe("journeyPeople", () => {
  it("returns only identities local to the requested journey, sorted by name", () => {
    expect(journeyPeople(deployment, "j_vendor").map((each) => each.key)).toEqual(["who_rev", "who_rev2"]);
    expect(journeyPeople(deployment, "j_other")).toEqual([]);
  });
});
