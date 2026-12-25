// E6, C21: MergeInto offers only people the context can name (excluding the identity itself),
// grouped by Users -> Shared -> Only in this journey, and renders nothing when no target exists.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FakeDeriver, FakeHost, settled } from "../data/fake.test-support.ts";
import { SessionContext } from "../data/react.ts";
import { Session } from "../data/session.ts";
import type { Receipted } from "./IdentityPanels.tsx";
import { MergeInto } from "./IdentityPanels.tsx";
import type { Deployment, Identity } from "./model.ts";

const noopReceipt: Receipted = { receipt: undefined, show: () => undefined, clear: () => undefined };

const ana: Identity = { key: "who_ana", name: "Ana" };
const chen: Identity = { key: "who_chen", name: "Chen" };
const localA: Identity = { key: "who_loc_a", name: "Alex Vendor", journey: "j_vendor" };
const localB: Identity = { key: "who_loc_b", name: "Bea Vendor", journey: "j_vendor" };
const otherLocal: Identity = { key: "who_other", name: "Sam Hiring", journey: "j_hiring" };

const deployment: Deployment = {
  revision: 1,
  identities: [ana, chen, localA, localB, otherLocal],
};

describe("MergeInto (E6, C21)", () => {
  it("lists nameable targets grouped Users -> Shared -> Only in this journey, excluding itself and other journeys", async () => {
    const host = new FakeHost();
    host.usersHeld = ["who_ana"];
    const session = await Session.start({ host, deriver: new FakeDeriver() });
    await settled();
    try {
      const html = renderToStaticMarkup(
        <SessionContext value={session}>
          <MergeInto identity={localA} deployment={deployment} naming={{ journey: "j_vendor" }} receipt={noopReceipt} onMerged={() => undefined} />
        </SessionContext>,
      );
      expect(html).toContain('label="Users"');
      expect(html).toContain(">Ana<");
      expect(html).toContain('label="Shared"');
      expect(html).toContain(">Chen<");
      expect(html).toContain('label="Only in this journey"');
      expect(html).toContain(">Bea Vendor<");
      expect(html).not.toContain("Alex Vendor");
      expect(html).not.toContain("Sam Hiring");
    } finally {
      session.close();
    }
  });

  it("renders nothing when no other nameable identity exists", async () => {
    const session = await Session.start({ host: new FakeHost(), deriver: new FakeDeriver() });
    try {
      const html = renderToStaticMarkup(
        <SessionContext value={session}>
          <MergeInto identity={localA} deployment={{ revision: 1, identities: [localA, otherLocal] }} naming={{ journey: "j_vendor" }} receipt={noopReceipt} onMerged={() => undefined} />
        </SessionContext>,
      );
      expect(html).toBe("");
    } finally {
      session.close();
    }
  });
});
