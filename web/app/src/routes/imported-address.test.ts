// A13: an imported file lands on its proposal's review, whether the write answered with the
// proposal made or, for a file sent again, with the receipt that names the one it made.
import { describe, expect, it } from "vitest";

import type { Answer } from "../data/edit-command.ts";
import type { RouteFile } from "../data/host.ts";
import { importedAddress } from "./ImportFile.tsx";

const file = { format: 1, route: "r_one", name: "One", nodes: [] } as unknown as RouteFile;
const receipt = { patch_id: "p_x", domain: { route: "r_one" }, content_hash: "h", revision: 5 };

describe("where an imported file lands", () => {
  it("is the review of the proposal a first import made", () => {
    const made = { outcome: "saved", receipt, proposal: { id: "pr_import_x", revision: 1 } } as unknown as Answer;
    expect(importedAddress(file, made)).toBe("/routes/r_one/proposals/pr_import_x");
  });

  it("is the review of the proposal a repeated import already made", () => {
    const again = { outcome: "already_saved", receipt, proposal: "pr_import_x" } as unknown as Answer;
    expect(importedAddress(file, again)).toBe("/routes/r_one/proposals/pr_import_x");
  });
});
