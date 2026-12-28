// The app's entry: starts the tab's session (boot.ts), then renders the shell and its
// screens under a path router: a screen's address is a real path, and the server answers
// every path it does not keep for itself (`/api/`, `/.well-known/`, `/healthz`) with this
// page, so a deep link or a reload opens its screen. A page a Cairn server served uses that
// server: while it does not let the page in, the page shows the sign-in screen
// (shell/SignIn.tsx), never the Connect screen, which is for a page with no server of its own.
import "@design/tokens.css";
import "@design/base.css";
import "./ui/app.css";
import "./feedback/feedback.css";
import "./native/native.css";

import { lazy, StrictMode, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router";

import { AddressContext, ADDRESSES, type AddressName } from "./address.ts";

import { boot } from "./boot.ts";
import { LayoutsContext } from "./canvas/hooks.ts";
import { Layouts, LayoutWorker } from "./canvas/layouts.ts";
import { setDraftServerKey } from "./data/drafts.ts";
import { SessionContext } from "./data/react.ts";
import { ReadFailed } from "./data/host.ts";
import { normalizeBaseUrl, signInsAt } from "./data/server-host.ts";
import type { Session } from "./data/session.ts";
import { Home } from "./journeys/Home.tsx";
import { JourneyIndex } from "./journeys/JourneyIndex.tsx";
import { ConnectScreen } from "./native/ConnectScreen.tsx";
import { NativeShellContext, type NativeShellActions } from "./native/NativeSettings.tsx";
import { startNativeNotifications, syncNotificationWatchers } from "./native/notifications.ts";
import {
  authForServer,
  forgetServerToken,
  installExternalLinkHandler,
  isPageOrigin,
  isTauri,
  nativeFetch,
  pageBuild,
  removeServer,
  resolveInitialServer,
  selectActiveServer,
  setPageServer,
  storedServers,
  type SavedServer,
} from "./native/runtime.ts";
import { SessionPool, type WarmSession } from "./native/session-pool.ts";
import { JourneyPage, NoSuchPage } from "./screens/JourneyRoutes.tsx";
import { Shell } from "./shell/Shell.tsx";
import { SignInScreen, type Locked } from "./shell/SignIn.tsx";

const NewJourney = lazy(() => import("./journeys/NewJourney.tsx").then((module) => ({ default: module.NewJourney })));
const Identities = lazy(() => import("./people/Identities.tsx").then((module) => ({ default: module.Identities })));
const Agents = lazy(() => import("./people/Agents.tsx").then((module) => ({ default: module.Agents })));
const You = lazy(() => import("./people/You.tsx").then((module) => ({ default: module.You })));
const NewRoutePage = lazy(() => import("./routes/NewRoute.tsx").then((module) => ({ default: module.NewRoutePage })));
const RouteIndex = lazy(() => import("./routes/RouteIndex.tsx").then((module) => ({ default: module.RouteIndex })));
const RoutePage = lazy(() => import("./screens/RoutePage.tsx").then((module) => ({ default: module.RoutePage })));
const FeedbackPage = lazy(() => import("./feedback/FeedbackPage.tsx").then((module) => ({ default: module.FeedbackPage })));
const AdminFeedbackPage = lazy(() => import("./feedback/FeedbackPage.tsx").then((module) => ({ default: module.AdminFeedbackPage })));

/** The screen each address pattern shows (address.ts); a journey's or route's `/proposals` opens its page with the inspector on the Proposals tab. */
const SCREENS: Record<AddressName, ReactElement> = {
  home: <Home />,
  journeys: <JourneyIndex />,
  journeyNew: <NewJourney />,
  journey: <JourneyPage />,
  journeyNode: <JourneyPage />,
  journeyEdge: <JourneyPage />,
  journeyPeople: <JourneyPage />,
  journeyPerson: <JourneyPage />,
  journeyProposals: <JourneyPage />,
  journeyProposal: <JourneyPage />,
  journeyProposalNode: <JourneyPage />,
  journeyProposalEdge: <JourneyPage />,
  routes: <RouteIndex />,
  routeNew: <NewRoutePage />,
  route: <RoutePage />,
  routeNode: <RoutePage />,
  routeEdge: <RoutePage />,
  routeProposals: <RoutePage />,
  routeProposal: <RoutePage />,
  routeProposalNode: <RoutePage />,
  routeProposalEdge: <RoutePage />,
  identities: <Identities />,
  newIdentity: <Identities />,
  identity: <Identities />,
  deploymentProposals: <Identities />,
  deploymentProposal: <Identities />,
  me: <You />,
  agents: <Agents />,
  feedback: <FeedbackPage />,
  adminFeedback: <AdminFeedbackPage />,
};

function App({ session, layouts }: { session: Session; layouts: Layouts }) {
  return (
    <SessionContext value={session}>
      <LayoutsContext value={layouts}>
        {/* A navigation is an urgent update, never a transition: every click and key acts on where the
            page already is, so a key pressed before a slow render lands cannot undo the move before it. */}
        <BrowserRouter useTransitions={false}>
          <Routes>
            <Route element={<Shell />}>
              {ADDRESSES.map(({ name, path }) => {
                // Each page is told the pattern the router matched, so nothing reads the path again.
                const element = <AddressContext value={name}>{SCREENS[name]}</AddressContext>;
                return name === "home" ? <Route key={name} index element={element} /> : <Route key={name} path={path.slice(1)} element={element} />;
              })}
              <Route path="*" element={<NoSuchPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </LayoutsContext>
    </SessionContext>
  );
}

async function startServerSession(server: SavedServer): Promise<{ session: Session; layouts: Layouts }> {
  const fetchImpl = await nativeFetch();
  const build = !isTauri() && server.url === normalizeBaseUrl(location.origin) ? pageBuild() : undefined;
  const session = await boot({
    baseUrl: server.url,
    fetch: fetchImpl,
    auth: authForServer(server),
    build,
  });
  return { session, layouts: new Layouts(new LayoutWorker()) };
}

/** Why the page's own server did not let it in, from the error its session's start failed with. */
async function lockedOut(server: SavedServer, thrown: unknown): Promise<Locked> {
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  if (!(thrown instanceof ReadFailed) || (thrown.failure.status !== 401 && thrown.failure.status !== 403)) {
    return { kind: "unreachable", message };
  }
  if (thrown.failure.status === 403) {
    return { kind: "refused", message };
  }
  // A token the server refuses is dead: the browser's own sign-in replaces it.
  if (server.token !== undefined) {
    forgetServerToken(server);
  }
  try {
    const offer = await signInsAt(server.url, await nativeFetch());
    return offer.sign_ins.length === 0 ? { kind: "no-sign-in" } : { kind: "sign-in", offer };
  } catch (failed) {
    return { kind: "unreachable", message: failed instanceof Error ? failed.message : String(failed) };
  }
}

function useWarmServer(
  pool: SessionPool,
  active: SavedServer | undefined,
  onBootError: (server: SavedServer, thrown: unknown) => void,
): WarmSession | undefined {
  const [warm, setWarm] = useState<WarmSession | undefined>(undefined);

  useEffect(() => {
    if (active === undefined) {
      setWarm(undefined);
      return undefined;
    }
    setDraftServerKey(active.id);
    setPageServer(active.url);
    let cancelled = false;
    let stopNotifications: (() => void) | undefined;

    pool.acquire(active).then(
      (entry) => {
        if (cancelled) {
          return;
        }
        setWarm(entry);
        stopNotifications = startNativeNotifications(entry.session);
      },
      (thrown: unknown) => {
        if (cancelled) {
          return;
        }
        onBootError(active, thrown);
      },
    );

    return () => {
      cancelled = true;
      stopNotifications?.();
    };
  }, [pool, active, onBootError]);

  return warm;
}

function useServerShellState(pool: SessionPool) {
  const [active, setActive] = useState<SavedServer | undefined>(() => {
    const initial = resolveInitialServer(location.origin);
    if (initial !== undefined) {
      setDraftServerKey(initial.id);
      setPageServer(initial.url);
    }
    return initial;
  });
  const [managing, setManaging] = useState(false);
  const [connectError, setConnectError] = useState<string | undefined>(undefined);
  // Why the page's own server did not let it in, and which server that was: any switch drops it.
  const [locked, setLocked] = useState<{ server: string; locked: Locked } | undefined>(undefined);

  const onBootError = useCallback((server: SavedServer, thrown: unknown) => {
    if (isPageOrigin(server)) {
      void lockedOut(server, thrown).then((reason) => {
        setLocked({ server: server.id, locked: reason });
      });
      return;
    }
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    setConnectError(`Could not connect to ${server.url}: ${message}`);
    setManaging(true);
  }, []);

  const switchServer = useCallback((server: SavedServer) => {
    setDraftServerKey(server.id);
    setPageServer(server.url);
    selectActiveServer(server.id);
    setConnectError(undefined);
    setLocked(undefined);
    setManaging(false);
    setActive(server);
  }, []);

  const removeSavedServer = useCallback(
    (id: string) => {
      pool.evict(id);
      const remaining = removeServer(id);
      void syncNotificationWatchers();
      if (active?.id === id) {
        const next = remaining[0];
        if (next === undefined) {
          setActive(undefined);
          setManaging(true);
        } else {
          switchServer(next);
        }
      }
    },
    [pool, active, switchServer],
  );

  const manageServers = useCallback(() => {
    setConnectError(undefined);
    setManaging(true);
  }, []);

  return { active, setActive, managing, setManaging, connectError, locked, onBootError, switchServer, removeSavedServer, manageServers };
}

/** The tab's warm sessions, closed when the tab unloads or the root goes. */
function useSessionPool(): SessionPool {
  const poolRef = useRef<SessionPool | null>(null);
  poolRef.current ??= new SessionPool(startServerSession);
  const pool = poolRef.current;
  useEffect(() => {
    const onUnload = (): void => {
      pool.clear();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      pool.clear();
    };
  }, [pool]);
  return pool;
}

function UnifiedRoot() {
  const pool = useSessionPool();
  const state = useServerShellState(pool);

  useEffect(() => installExternalLinkHandler(), []);

  const warm = useWarmServer(pool, state.active, state.onBootError);

  const shellActions = useMemo<NativeShellActions | undefined>(
    () =>
      state.active === undefined
        ? undefined
        : {
            active: state.active,
            switchServer: state.switchServer,
            removeSavedServer: state.removeSavedServer,
            manageServers: state.manageServers,
          },
    [state.active, state.switchServer, state.removeSavedServer, state.manageServers],
  );

  if (state.active !== undefined && !state.managing && state.locked?.server === state.active.id) {
    const own = state.active.id;
    const others = storedServers().some((server) => server.id !== own);
    return <SignInScreen locked={state.locked.locked} onOtherServers={others ? state.manageServers : undefined} />;
  }

  if (state.active === undefined || state.managing) {
    const canCancel = state.active !== undefined && storedServers().some((s) => s.id === state.active?.id);
    return (
      <ConnectScreen
        initialError={state.connectError}
        onConnected={(server) => {
          state.switchServer(server);
          void syncNotificationWatchers();
        }}
        onCancel={canCancel ? () => { state.setManaging(false); } : undefined}
        onRemoveServer={(id) => {
          pool.evict(id);
          void syncNotificationWatchers();
          if (state.active?.id === id) {
            state.setActive(undefined);
          }
        }}
      />
    );
  }

  if (warm === undefined || warm.server.id !== state.active.id || shellActions === undefined) {
    return (
      <main className="ws-body connect-wrap" data-testid="native-booting">
        <p className="muted small">Connecting to {state.active.url}...</p>
      </main>
    );
  }

  return (
    <NativeShellContext value={shellActions}>
      <App key={warm.server.id} session={warm.session} layouts={warm.layouts} />
    </NativeShellContext>
  );
}

const container = document.getElementById("root");
if (container === null) {
  throw new Error("index.html has no #root");
}
const root = createRoot(container);
root.render(
  <StrictMode>
    <UnifiedRoot />
  </StrictMode>,
);
