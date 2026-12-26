// Unified multi-server settings rendered on the You screen (Web + Tauri): lists saved Cairn
// servers with one-click warm switching and removal, an Add server action, and (in Tauri mode)
// the opt-in OS notification toggle backed by Rust-side concurrent SSE watchers.
import { createContext, useContext, useState, useSyncExternalStore } from "react";

import { Badge, Button, Segmented } from "../ui/kit.tsx";
import {
  enableNotifications,
  setNotificationPreference,
  storedNotificationPreference,
  subscribeNotificationPreference,
  type NotificationPreference,
} from "./notifications.ts";
import {
  isTauri,
  serverDisplayName,
  storedServers,
  type SavedServer,
} from "./runtime.ts";

/** Actions provided by the app root to switch, remove, or manage saved servers cleanly. */
export interface NativeShellActions {
  readonly active: SavedServer;
  readonly switchServer: (server: SavedServer) => void;
  readonly removeSavedServer: (id: string) => void;
  readonly manageServers: () => void;
}

export const NativeShellContext = createContext<NativeShellActions | undefined>(undefined);

const NOTIFICATION_OPTIONS: readonly { value: NotificationPreference; label: string }[] = [
  { value: "muted", label: "Muted" },
  { value: "enabled", label: "Enabled" },
];

function ServerManager({ shell }: { shell: NativeShellActions }) {
  const [servers, setServers] = useState<SavedServer[]>(() => storedServers());
  return (
    <div className="stack" data-testid="native-servers-section">
      <span className="label">Cairn servers</span>
      <ul className="stack native-server-list">
        {servers.map((server) => {
          const isActive = server.id === shell.active.id;
          return (
            <li key={server.id} className="row native-server-row" data-testid="native-server-item">
              <div className="native-server-meta">
                <span className="row">
                  <strong>{serverDisplayName(server)}</strong>
                  {isActive ? <Badge tone="good">Active</Badge> : null}
                </span>
                <span className="mono muted small" data-testid={isActive ? "native-connected-server" : undefined}>
                  {server.url}
                </span>
              </div>
              <div className="row">
                {isActive ? null : (
                  <Button ghost onClick={() => { shell.switchServer(server); }} data-testid="native-switch-to-server">
                    Switch
                  </Button>
                )}
                <Button
                  ghost
                  onClick={() => {
                    shell.removeSavedServer(server.id);
                    setServers(storedServers());
                  }}
                  data-testid="native-delete-server"
                >
                  Remove
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="row">
        <Button ghost onClick={shell.manageServers} data-testid="native-manage-servers">
          Add or switch server
        </Button>
      </div>
    </div>
  );
}

function NotificationControl() {
  const pref = useSyncExternalStore(
    subscribeNotificationPreference,
    storedNotificationPreference,
    () => "muted" as const,
  );
  const [statusNote, setStatusNote] = useState<string | undefined>(undefined);

  const onPreferenceChange = async (next: NotificationPreference): Promise<void> => {
    setStatusNote(undefined);
    if (next === "muted") {
      setNotificationPreference("muted");
      return;
    }
    const granted = await enableNotifications();
    if (!granted) {
      setStatusNote("Notification permission was not granted by the operating system.");
    }
  };

  return (
    <div className="stack">
      <span className="label">Notifications</span>
      <Segmented
        label="Notifications"
        value={pref}
        options={NOTIFICATION_OPTIONS}
        onChange={(next) => { void onPreferenceChange(next); }}
        data-testid="native-notifications-control"
      />
      {statusNote === undefined ? null : (
        <p className="muted small" role="status" data-testid="native-notifications-note">
          {statusNote}
        </p>
      )}
    </div>
  );
}

export function NativeSettings() {
  const shell = useContext(NativeShellContext);
  if (shell === undefined) {
    return null;
  }

  return (
    <section className="stack" aria-label="Servers and app settings" data-testid="native-settings">
      <ServerManager shell={shell} />
      {isTauri() ? <NotificationControl /> : null}
    </section>
  );
}
