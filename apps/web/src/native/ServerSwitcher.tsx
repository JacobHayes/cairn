// Unified server/profile switcher rendered in the app rail for both Web and Tauri.
// Preserves each server's session/auth so switching between saved Cairn deployments is one click.
import { useContext, useEffect, useRef, useState } from "react";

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
  servers,
  activeId,
  onSwitch,
  onManage,
}: {
  servers: readonly SavedServer[];
  activeId: string;
  onSwitch: (server: SavedServer) => void;
  onManage: () => void;
}) {
  return (
    <div
      className="native-switcher-menu panel popover-body stack"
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

export function ServerSwitcher() {
  const shell = useContext(NativeShellContext);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const { userName, userEmail } = useSyncCallerProfile(shell?.active.id);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (wrapRef.current !== null && event.target instanceof Node && !wrapRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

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
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => { setOpen((prev) => !prev); }}
        data-testid="native-switcher-trigger"
      >
        <span className="native-switcher-name">{serverDisplayName(shell.active)}</span>
        {activeAccount === undefined ? null : <span className="native-switcher-user">{activeAccount}</span>}
      </button>
      {open ? (
        <SwitcherMenu
          servers={servers}
          activeId={shell.active.id}
          onSwitch={(server) => {
            setOpen(false);
            if (server.id !== shell.active.id) {
              shell.switchServer(server);
            }
          }}
          onManage={() => {
            setOpen(false);
            shell.manageServers();
          }}
        />
      ) : null}
    </div>
  );
}
