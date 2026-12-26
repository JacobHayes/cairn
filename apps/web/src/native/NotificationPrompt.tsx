// Post-server-add OS notification prompt (Tauri mode only). Offered once after the user adds their
// first server while notification permission has not yet been requested, so notifications are not
// silently left muted forever.
import { useState, useSyncExternalStore } from "react";

import { Button } from "../ui/kit.tsx";
import {
  enableNotifications,
  markNotificationPrompted,
  shouldPromptForNotifications,
  subscribeNotificationPreference,
} from "./notifications.ts";

export function NotificationPrompt() {
  const show = useSyncExternalStore(
    subscribeNotificationPreference,
    shouldPromptForNotifications,
    () => false,
  );
  const [busy, setBusy] = useState(false);

  if (!show) {
    return null;
  }

  const onEnable = async (): Promise<void> => {
    setBusy(true);
    try {
      await enableNotifications();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="native-notif-prompt" role="region" aria-label="Enable notifications" data-testid="native-notification-prompt">
      <span className="small">Enable OS notifications for proposals and updates across your Cairn servers?</span>
      <span className="row">
        <Button primary disabled={busy} onClick={() => { void onEnable(); }} data-testid="native-notification-prompt-enable">
          {busy ? "Enabling..." : "Enable notifications"}
        </Button>
        <Button ghost disabled={busy} onClick={markNotificationPrompted} data-testid="native-notification-prompt-dismiss">
          Not now
        </Button>
      </span>
    </div>
  );
}
