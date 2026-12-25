// A21: loadPatchReads transitively loads route headers and published versions requested by
// the engine's reads(), and terminates cleanly on missing routes and include cycles.
import type { Schema } from "@cairn/client";
import type { PatchReadsInput } from "@cairn/wasm";
import { beforeAll, describe, expect, it } from "vitest";

import { wasmEngine } from "../authoring/engine.test-support.ts";
import type { Deriver, Host, Route, RouteVersion } from "../data/host.ts";
import { loadPatchReads } from "./read.ts";

const makeRoute = (id: string, name: string, version = 1): Route => ({ header: { id, name }, revision: 1, versions: [version] });

const makeVersion = (route: string, version: number, nodes: Schema<"Node">[]): RouteVersion => ({ route, version, published_at: "2026-10-01T00:00:00Z", graph: { nodes } });

const routePatch = (id: string, route: string, node: string, value: Schema<"NodeFieldValueResolved">): Schema<"Patch"> => ({
  id,
  target: { route },
  base_revision: 1,
  mutations: [{ op: "set_node_field", node, value }],
});

function memoryHost(routes: readonly Route[], versions: readonly RouteVersion[]): { host: Host; routeFetches: string[]; versionFetches: string[] } {
  const byId = new Map(routes.map((route) => [route.header.id, route]));
  const byVersion = new Map(versions.map((version) => [`${version.route}@${String(version.version)}`, version]));
  const routeFetches: string[] = [];
  const versionFetches: string[] = [];
  const host = {
    route: (id: string) => {
      routeFetches.push(id);
      const found = byId.get(id);
      return found === undefined ? Promise.reject(new Error(`missing route ${id}`)) : Promise.resolve(found);
    },
    routeVersion: (id: string, version: number) => {
      const key = `${id}@${String(version)}`;
      versionFetches.push(key);
      const found = byVersion.get(key);
      return found === undefined ? Promise.reject(new Error(`missing version ${key}`)) : Promise.resolve(found);
    },
  } as unknown as Host;
  return { host, routeFetches, versionFetches };
}

describe("loadPatchReads (A21)", () => {
  let deriver: Deriver;

  beforeAll(async () => {
    const engine = await wasmEngine();
    deriver = {
      patchReads: (records: PatchReadsInput, patch: Schema<"Patch">) => Promise.resolve(engine.patchReads(records, patch)),
    } as unknown as Deriver;
  });

  it("loads 2-level nested includes transitively (outer -> middle -> leaf)", async () => {
    const outer = makeRoute("outer", "Outer");
    const outerV1 = makeVersion("outer", 1, [{ key: "n_g1", id: "g1", kind: "group", title: "Middle", includes: "middle" }]);
    const middle = makeRoute("middle", "Middle", 2);
    const middleV2 = makeVersion("middle", 2, [{ key: "n_g2", id: "g2", kind: "group", title: "Leaf", includes: "leaf" }]);
    const leaf = makeRoute("leaf", "Leaf");
    const leafV1 = makeVersion("leaf", 1, [{ key: "n_a", id: "a", kind: "action", title: "Do it" }]);

    const { host, routeFetches, versionFetches } = memoryHost([outer, middle, leaf], [outerV1, middleV2, leafV1]);
    const loaded = await loadPatchReads(host, deriver, { routes: [outer], versions: [outerV1] }, routePatch("p_nested", "outer", "n_g1", { title: "Middle step" }));
    expect(loaded.routes.map((route) => route.header.id).sort()).toEqual(["leaf", "middle", "outer"]);
    expect(loaded.versions.map((version) => `${version.route}@${String(version.version)}`).sort()).toEqual(["leaf@1", "middle@2", "outer@1"]);
    expect(routeFetches).toEqual(["middle", "leaf"]);
    expect(versionFetches).toEqual(["middle@2", "leaf@1"]);
  });

  it("terminates cleanly when a nested included route is missing", async () => {
    const outer = makeRoute("outer", "Outer");
    const outerV1 = makeVersion("outer", 1, [{ key: "n_g1", id: "g1", kind: "group", title: "Missing", includes: "gone" }]);
    const { host, routeFetches, versionFetches } = memoryHost([outer], [outerV1]);
    const loaded = await loadPatchReads(host, deriver, { routes: [outer], versions: [outerV1] }, routePatch("p_missing", "outer", "n_g1", { title: "Still missing" }));
    expect(loaded.routes.map((route) => route.header.id)).toEqual(["outer"]);
    expect(loaded.versions.map((version) => `${version.route}@${String(version.version)}`)).toEqual(["outer@1"]);
    expect(routeFetches).toEqual(["gone"]);
    expect(versionFetches).toEqual([]);
  });

  it("terminates cleanly on an include cycle (a -> b -> a)", async () => {
    const routeA = makeRoute("route-a", "Route A");
    const versionA = makeVersion("route-a", 1, [{ key: "n_a", id: "a", kind: "group", title: "B", includes: "route-b" }]);
    const routeB = makeRoute("route-b", "Route B");
    const versionB = makeVersion("route-b", 1, [{ key: "n_b", id: "b", kind: "group", title: "A", includes: "route-a" }]);
    const { host, routeFetches, versionFetches } = memoryHost([routeA, routeB], [versionA, versionB]);
    const loaded = await loadPatchReads(host, deriver, { routes: [routeA], versions: [versionA] }, routePatch("p_cycle", "route-a", "n_a", { includes: "route-b" }));
    expect(loaded.routes.map((route) => route.header.id).sort()).toEqual(["route-a", "route-b"]);
    expect(loaded.versions.map((version) => `${version.route}@${String(version.version)}`).sort()).toEqual(["route-a@1", "route-b@1"]);
    expect(routeFetches).toEqual(["route-b"]);
    expect(versionFetches).toEqual(["route-b@1"]);
  });
});
