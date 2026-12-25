import { useMemo } from "react";
import { useParams } from "react-router";

import { usePage } from "../address.ts";
import type { JourneyTarget } from "./address.ts";

/**
 * The journey, node and edge the router matched for the page being rendered: the one reading of
 * the address, so nothing parses the path a second time. Only for a component rendered inside a
 * journey page's route.
 */
export function useJourneyTarget(): JourneyTarget {
  const page = usePage();
  const { journey, key, edge, proposal } = useParams();
  if (journey === undefined) {
    throw new Error("not inside a journey page");
  }
  const node = page?.name === "journeyPerson" ? undefined : key;
  return useMemo(() => ({ journey, node, edge, proposal }), [journey, node, edge, proposal]);
}
