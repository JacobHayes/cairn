// A13, A11: importing a route file reads it, parses it and delivers it as an import write,
// which the server answers with a proposal. The write is the edit manager's, found by the flow's
// edit key.
import type { Answered, HttpFailure, PatchSubmitted } from "@cairn/client";
import { createActor } from "xstate";
import { describe, expect, it } from "vitest";

import { startRoot } from "../data/edits.test-support.ts";
import { deferred, settled } from "../data/fake.test-support.ts";
import type { RouteFile } from "../data/host.ts";
import { importFlow, type Imported } from "./import.ts";

const key = "import:new-route";
const file = { format: 1, route: "r_one", name: "One", nodes: [] } as unknown as RouteFile;
const picked = new File(["route: r_one"], "one.yaml");
const receipt = { patch_id: "p_x", domain: { route: "r_one" }, content_hash: "h", revision: 5 };
const saved: Answered<HttpFailure, PatchSubmitted> = { outcome: "answered", answer: { outcome: "already_saved", receipt, proposal: "pr_import_x" } };
const refused: Answered<HttpFailure> = { outcome: "rejected", rejection: { rejection: "invalid", violations: [{ at: {}, code: "target_missing", message: "the file holds no change" }] } };

interface Options {
  read?: (text: string) => Promise<RouteFile>;
}

async function started(options: Options = {}) {
  const root = await startRoot();
  const flow = createActor(importFlow, {
    input: {
      edits: root.edits,
      key,
      read: options.read ?? (() => Promise.resolve(file)),
    },
  });
  const imported: Imported[] = [];
  flow.on("imported", (each) => imported.push(each));
  flow.start();
  return { ...root, flow, imported };
}

const editsOf = (writes: ReturnType<Awaited<ReturnType<typeof started>>["writes"]>) => Object.values(writes).map((entry) => entry.snapshot.context.about.edit);

describe("choosing a file", () => {
  it("delivers it as an import write and tells whoever started the flow when it landed", async () => {
    const { flow, host, imported } = await started();
    host.imports = [saved];
    flow.send({ type: "choose", file: picked });
    await settled();
    expect(host.imported).toHaveLength(1);
    expect(host.imported[0]).toMatchObject({ file: { route: "r_one" } });
    expect(imported).toEqual([{ type: "imported", file, answer: expect.objectContaining({ outcome: "already_saved" }) as unknown }]);
    expect(flow.getSnapshot().value).toBe("idle");
  });

  it("submits nothing for a file that does not parse, and says why", async () => {
    const { flow, host } = await started({
      read: () => Promise.reject(new Error("line 3: not a route file")),
    });
    flow.send({ type: "choose", file: picked });
    await settled();
    expect(host.imported).toEqual([]);
    expect(flow.getSnapshot().value).toBe("idle");
    expect(flow.getSnapshot().context.unreadable).toContain("line 3: not a route file");
  });

  it("clears what it said of a bad file when the next one is chosen", async () => {
    let good = false;
    const { flow, host } = await started({
      read: () => (good ? Promise.resolve(file) : Promise.reject(new Error("bad"))),
    });
    flow.send({ type: "choose", file: picked });
    await settled();
    good = true;
    host.imports = [saved];
    flow.send({ type: "choose", file: picked });
    await settled();
    expect(flow.getSnapshot().context.unreadable).toBeUndefined();
    expect(host.imported).toHaveLength(1);
  });

  it("keeps a refusal as the import write's, and the flow is ready again", async () => {
    const { flow, host, imported, writes } = await started();
    host.imports = [refused];
    flow.send({ type: "choose", file: picked });
    await settled();
    expect(imported).toEqual([]);
    expect(editsOf(writes())).toEqual([key]);
    expect(Object.values(writes())[0]?.snapshot.context.command).toMatchObject({ kind: "import", request: { file: { route: "r_one" } } });
    expect(flow.getSnapshot().value).toBe("idle");
  });

  it("takes no second start while it works", async () => {
    const held = deferred<Answered<HttpFailure, PatchSubmitted>>();
    const { flow, host } = await started();
    host.imports = [held.promise, saved];
    flow.send({ type: "choose", file: picked });
    await settled();
    flow.send({ type: "choose", file: picked });
    held.resolve(saved);
    await settled();
    expect(host.imported).toHaveLength(1);
  });
});

describe("stopping the flow", () => {
  it("leaves the import write in the manager to land and be saved", async () => {
    const held = deferred<Answered<HttpFailure, PatchSubmitted>>();
    const { flow, host, saves, imported } = await started();
    host.imports = [held.promise];
    flow.send({ type: "choose", file: picked });
    await settled();
    flow.stop();
    held.resolve(saved);
    await settled();
    expect(saves).toHaveLength(1);
    expect(imported).toEqual([]);
  });
});
