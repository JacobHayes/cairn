// A13: a route version exported as the YAML file kept on disk and handed to
// the browser to save.
import { useRef } from "react";

import { useSession } from "../data/react.ts";
import { download, exportName } from "./model.ts";

export function useExport(route: string) {
  const { host, deriver, toasts } = useSession();
  // A version never changes, so its file is fetched once: a second tap can then open the share sheet at once.
  const ready = useRef<{ name: string; text: string }>(undefined);
  const busy = useRef(false);
  return async (version: number) => {
    if (busy.current) {
      return;
    }
    busy.current = true;
    try {
      const name = exportName(route, version);
      if (ready.current?.name !== name) {
        ready.current = { name, text: await deriver.routeFileText(await host.exportRoute(route, version)) };
      }
      if (await download(name, ready.current.text)) {
        toasts.send({ type: "show", text: "Route file exported", tone: "confirm" });
      }
    } catch (thrown) {
      toasts.send({ type: "show", text: `Not exported: ${thrown instanceof Error ? thrown.message : String(thrown)}`, tone: "problem" });
    } finally {
      busy.current = false;
    }
  };
}
