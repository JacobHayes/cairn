// Starting a tab: compile the engine once and instantiate it in the derive worker, which is
// posted the compiled module and answers every engine call the page makes, and start the
// session over the server host and the worker. The host takes the build the page was loaded
// from, which the server's documents must carry (version skew).
import { DeriveWorker, compileEngine } from "@cairn/wasm";

import wasmUrl from "../../../web/wasm/dist/bindgen/cairn_wasm_bg.wasm?url";

import { installTitleMeasure } from "./canvas/measure.ts";
import { serverHost, type ServerHostConfig } from "./data/server-host.ts";
import { Session } from "./data/session.ts";

const wasm = new URL(wasmUrl, import.meta.url);
let compiledEngine: Promise<WebAssembly.Module> | undefined;

function engineModule(): Promise<WebAssembly.Module> {
  compiledEngine ??= compileEngine(wasm);
  return compiledEngine;
}

/** ARCHITECTURE, Web UI: version skew. The build this page was loaded from, as the server stamped it; none on a page Vite's dev server served. */
export function pageBuild(): string | undefined {
  return document.querySelector<HTMLMetaElement>('meta[name="cairn-build"]')?.content;
}

/** Starts one Cairn session over `config` with its own WASM derive worker, terminated on `session.close()`. */
export async function boot(config: ServerHostConfig): Promise<Session> {
  // Before any card is laid out: a card's size is counted from its title's width in the loaded face.
  const [deriver] = await Promise.all([DeriveWorker.start(engineModule()), installTitleMeasure()]);
  try {
    const host = serverHost(config);
    const session = await Session.start({ host, deriver });
    const closeSession = session.close.bind(session);
    session.close = () => {
      closeSession();
      deriver.terminate();
    };
    return session;
  } catch (thrown) {
    deriver.terminate();
    throw thrown;
  }
}
