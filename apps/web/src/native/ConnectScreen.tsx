// Unified server management & first-launch connect screen: lets the user pick a saved Cairn
// server or add a new one (zero hardcoded default domain), verifies reachability via
// `/api/capabilities`, and persists the server list and active selection locally.
import { useState, type SyntheticEvent } from "react";

import { bearerAuth, cookieAuth, serverHost } from "../data/server-host.ts";
import { Button, Input, Panel } from "../ui/kit.tsx";
import {
  EXAMPLE_SERVER_URL,
  nativeFetch,
  removeServer,
  selectActiveServer,
  serverDisplayName,
  storedServers,
  upsertServer,
  validateServerUrl,
  type SavedServer,
} from "./runtime.ts";

export interface ConnectScreenProps {
  /** Initial error message if an earlier saved server could not be reached. */
  initialError?: string | undefined;
  /** Called once a server is verified, saved, and selected as active. */
  onConnected: (server: SavedServer) => void;
  /** Optional cancel handler when opened from an already-connected session. */
  onCancel?: (() => void) | undefined;
  /** Optional hook called after a server is removed so pooled sessions/watchers can clean up. */
  onRemoveServer?: ((id: string) => void) | undefined;
}

async function verifyServer(
  rawUrl: string,
  rawLabel: string,
  rawToken: string,
): Promise<{ ok: true; server: SavedServer } | { ok: false; error: string }> {
  const checked = validateServerUrl(rawUrl);
  if (!checked.ok) {
    return checked;
  }
  const token = rawToken.trim() === "" ? undefined : rawToken.trim();
  try {
    const fetchImpl = await nativeFetch();
    const auth = token === undefined ? cookieAuth() : bearerAuth(token);
    await serverHost({ baseUrl: checked.url, fetch: fetchImpl, auth }).capabilities();
    const server = upsertServer({ url: checked.url, label: rawLabel, token });
    selectActiveServer(server.id);
    return { ok: true, server };
  } catch (thrown: unknown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    return { ok: false, error: `Could not reach ${checked.url}: ${detail}` };
  }
}

function SavedServerList({
  servers,
  checking,
  onPick,
  onRemove,
}: {
  servers: readonly SavedServer[];
  checking: boolean;
  onPick: (server: SavedServer) => void;
  onRemove: (id: string) => void;
}) {
  if (servers.length === 0) {
    return null;
  }
  return (
    <section className="stack" aria-label="Saved servers" data-testid="native-saved-servers">
      <span className="label">Saved servers</span>
      <ul className="stack native-server-list">
        {servers.map((server) => (
          <li key={server.id} className="row native-server-row" data-testid="native-saved-server">
            <div className="native-server-meta">
              <strong>{serverDisplayName(server)}</strong>
              <span className="mono muted small">{server.url}</span>
            </div>
            <div className="row">
              <Button primary disabled={checking} onClick={() => { onPick(server); }} data-testid="native-pick-server">
                Connect
              </Button>
              <Button ghost disabled={checking} onClick={() => { onRemove(server.id); }} data-testid="native-remove-server">
                Remove
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AddServerForm({
  checking,
  onCancel,
  onSubmit,
}: {
  checking: boolean;
  onCancel?: (() => void) | undefined;
  onSubmit: (url: string, label: string, token: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [token, setToken] = useState("");

  const handleSubmit = (event: SyntheticEvent): void => {
    event.preventDefault();
    onSubmit(url, label, token);
  };

  return (
    <form className="native-connect-form" onSubmit={handleSubmit} data-testid="native-add-server-form">
      <Input
        label="Server URL"
        type="url"
        value={url}
        onChange={(event) => { setUrl(event.target.value); }}
        placeholder={EXAMPLE_SERVER_URL}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        required
        data-testid="native-server-url-input"
      />
      <Input
        label="Label (optional)"
        type="text"
        value={label}
        onChange={(event) => { setLabel(event.target.value); }}
        placeholder="Work, Personal, Staging..."
        data-testid="native-server-label-input"
      />
      <details>
        <summary className="small muted">Token authentication (optional)</summary>
        <div className="stack">
          <Input
            label="Bearer token"
            type="password"
            value={token}
            onChange={(event) => { setToken(event.target.value); }}
            placeholder="Optional Cairn token"
            autoCapitalize="none"
            autoCorrect="off"
            data-testid="native-server-token-input"
          />
        </div>
      </details>
      <div className="native-connect-actions">
        <Button primary type="submit" disabled={checking} data-testid="native-connect-submit">
          {checking ? "Connecting..." : "Connect"}
        </Button>
        {onCancel === undefined ? null : (
          <Button ghost disabled={checking} onClick={onCancel} data-testid="native-connect-cancel">
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

export function ConnectScreen({ initialError, onConnected, onCancel, onRemoveServer }: ConnectScreenProps) {
  const [servers, setServers] = useState<SavedServer[]>(() => storedServers());
  const [error, setError] = useState<string | undefined>(initialError);
  const [checking, setChecking] = useState(false);

  const connect = async (rawUrl: string, rawLabel: string, rawToken: string): Promise<void> => {
    setChecking(true);
    setError(undefined);
    const result = await verifyServer(rawUrl, rawLabel, rawToken);
    setChecking(false);
    if (result.ok) {
      setServers(storedServers());
      onConnected(result.server);
    } else {
      setError(result.error);
    }
  };

  return (
    <main className="ws-body native-connect-wrap" data-testid="native-connect-screen">
      <div className="native-connect-card">
        <Panel aria-label="Connect to Cairn">
          <h1>Connect to Cairn</h1>
          <p className="muted small">Add a Cairn server URL or pick a saved server. You can switch servers any time from the rail or You.</p>
          <SavedServerList
            servers={servers}
            checking={checking}
            onPick={(server) => { void connect(server.url, server.label ?? "", server.token ?? ""); }}
            onRemove={(id) => {
              setServers(removeServer(id));
              onRemoveServer?.(id);
            }}
          />
          <AddServerForm
            checking={checking}
            onCancel={onCancel}
            onSubmit={(url, label, token) => { void connect(url, label, token); }}
          />
          {error === undefined ? null : (
            <p className="callout callout-bad small" role="alert" data-testid="native-connect-error">
              {error}
            </p>
          )}
        </Panel>
      </div>
    </main>
  );
}
