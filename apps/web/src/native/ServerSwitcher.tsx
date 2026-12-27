// Unified server/profile switcher rendered in the app rail for both Web and Tauri.
// Preserves each server's session/auth so switching between saved Cairn deployments is one click.
import { useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

import { useCaller, useDeployment } from "../data/react.ts";
import { identityLabel } from "../people/label.ts";
import { Badge, Button } from "../ui/kit.tsx";
import { NativeShellContext } from "./NativeSettings.tsx";
import {
  isTauri,
  serverDisplayName,
  storedServers,
  updateServerProfile,
  type SavedServer,
} from "./runtime.ts";

function useSyncCallerProfile(activeId: string | undefined): { userName?: string | undefined; userEmail?: string | undefined } {
  const { caller } = useCaller();
  const deployment = useDeployment();
  const firstIdentity = caller === undefined
    ? undefined
    : (deployment?.identities ?? [])
        .filter((identity) => caller.identities.includes(identity.key))
        .sort((one, other) => one.key.localeCompare(other.key))[0];
  const userName = firstIdentity === undefined ? undefined : identityLabel(firstIdentity);
  const userEmail = caller?.logins.flatMap((login) => login.verified_emails)[0];

  useEffect(() => {
    if (activeId !== undefined && (userName !== undefined || userEmail !== undefined)) {
      updateServerProfile(activeId, { userName, userEmail });
    }
  }, [activeId, userName, userEmail]);

  return { userName, userEmail };
}

function SwitcherMenu({
  under,
  servers,
  activeId,
  onSwitch,
  onManage,
}: {
  /** The trigger's bottom edge in the viewport, which the menu opens below. */
  under: number;
  servers: readonly SavedServer[];
  activeId: string;
  onSwitch: (server: SavedServer) => void;
  onManage: () => void;
}) {
  return (
    <div
      className="native-switcher-menu panel popover-body stack"
      style={{ "--under": `${String(under)}px` } as CSSProperties}
      role="menu"
      aria-label="Switch Cairn server"
      data-overhang=""
      data-testid="native-switcher-menu"
    >
      <span className="label">Switch server</span>
      <ul className="stack native-server-list">
        {servers.map((server) => {
          const isActive = server.id === activeId;
          const account = server.userName ?? server.userEmail;
          return (
            <li key={server.id}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={isActive}
                className={`native-switcher-item${isActive ? " is-active" : ""}`}
                data-testid="native-switcher-option"
                onClick={() => { onSwitch(server); }}
              >
                <span className="row native-switcher-item-head">
                  <strong>{serverDisplayName(server)}</strong>
                  {isActive ? <Badge tone="good">Active</Badge> : null}
                </span>
                {account === undefined ? null : <span className="small muted">{account}</span>}
                <span className="mono muted small">{server.url}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="row">
        <Button ghost onClick={onManage} data-testid="native-switcher-manage">
          Add or manage servers
        </Button>
      </div>
    </div>
  );
}

/** Calls `close` when the person leaves the open menu in `wrap`: a press outside it, Escape, or a resize, which moves its trigger. */
function useDismissal(open: boolean, wrap: RefObject<HTMLDivElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (wrap.current !== null && event.target instanceof Node && !wrap.current.contains(event.target)) {
        close();
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        close();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
    };
  }, [open, wrap, close]);
}

export function ServerSwitcher() {
  const shell = useContext(NativeShellContext);
  /** Where the open menu hangs from; none while it is closed. */
  const [under, setUnder] = useState<number | undefined>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);
  const { userName, userEmail } = useSyncCallerProfile(shell?.active.id);

  const close = useCallback(() => { setUnder(undefined); }, []);
  useDismissal(under !== undefined, wrapRef, close);

  const servers = storedServers();
  if (shell === undefined || (!isTauri() && servers.length <= 1)) {
    return null;
  }
  const activeAccount = userName ?? shell.active.userName ?? userEmail ?? shell.active.userEmail;

  return (
    <div className="native-switcher" ref={wrapRef} data-testid="native-server-switcher">
      <button
        type="button"
        className="native-switcher-trigger"
        aria-expanded={under !== undefined}
        aria-haspopup="menu"
        onClick={(event) => {
          setUnder(under === undefined ? event.currentTarget.getBoundingClientRect().bottom : undefined);
        }}
        data-testid="native-switcher-trigger"
      >
        <span className="native-switcher-name">{serverDisplayName(shell.active)}</span>
        {activeAccount === undefined ? null : <span className="native-switcher-user">{activeAccount}</span>}
      </button>
      {under === undefined ? null : (
        <SwitcherMenu
          under={under}
          servers={servers}
          activeId={shell.active.id}
          onSwitch={(server) => {
            close();
            if (server.id !== shell.active.id) {
              shell.switchServer(server);
            }
          }}
          onManage={() => {
            close();
            shell.manageServers();
          }}
        />
      )}
    </div>
  );
}
