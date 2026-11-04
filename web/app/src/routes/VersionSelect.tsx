// C17: the version selector in a route's header: which published version the page's views show, as a menu of places (DESIGN, Popover and menu) in the place of a badge. Each
// item is a link with a real address: every version's is written (`?version=<n>`), so a link kept from the menu stays on that version
// while the bare address follows the latest. Each version says when it was published and how
// many journeys are on it, which is the route's publishing history.
import { Link, useLocation } from "react-router";

import type { Route } from "../data/host.ts";
import { useToday } from "../data/react.ts";
import { Menu } from "../screens/Menu.tsx";
import { dateWords } from "../status/when.ts";
import { routePath, spotOf } from "./address.ts";
import { useRouteRead } from "./RouteCard.tsx";
import { latestVersion, versionRows } from "./model.ts";
import { plural } from "../ui/words.ts";

/** `4 journeys`, `1 journey`, `no journeys`. */
function journeyWords(count: number): string {
  return count === 0 ? "no journeys" : plural(count, "journey");
}

export function VersionSelect({ route, of }: { route: Route; of: number }) {
  const id = route.header.id;
  const { search } = useLocation();
  const read = useRouteRead(id);
  const rows = new Map((read === undefined ? [] : versionRows(read)).map((row) => [row.version, row] as const));
  const published = [...(route.versions ?? [])].sort((left, right) => right - left);
  const latest = latestVersion(route);
  const words = `Version ${String(of)}`;
  const today = useToday();
  const to = (version: number) => routePath(id, { version, screen: spotOf(new URLSearchParams(search)).screen }, search);
  return (
    <Menu label={words} tip="Which version the views show" testId="version-select" className="no-print version-select" trigger={<>{words} ▾</>}>
      {(close) => (
        <>
          {published.map((version) => {
            const row = rows.get(version);
            return (
              <Link key={version} role="menuitem" className="menu-item" aria-current={of === version ? "page" : undefined} data-testid={`version-${String(version)}`} to={to(version)} onClick={close}>
                Version {version}
                {version === latest ? <small className="mono">latest</small> : null}
                {row === undefined ? null : (
                  <small className="mono">
                    {dateWords(row.publishedAt.slice(0, 10), today)}, {journeyWords(row.journeys.length)}
                  </small>
                )}
              </Link>
            );
          })}
        </>
      )}
    </Menu>
  );
}
