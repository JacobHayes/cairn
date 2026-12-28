// What a page a Cairn server served shows in place of the app while that server does not let it in
// (native/runtime.ts, `servedByCairn`): a sign-in, one action for each browser sign-in the server
// offers, with why this browser's last sign-in was refused; or, when it offers none or fails, what
// happened. A sign-in sends the browser to its provider and back to the address it was on.
import type { Schema } from "@cairn/client";

import { Failed } from "../ui/Failed.tsx";
import { Button, Panel } from "../ui/kit.tsx";

type SignIns = Schema<"SignIns">;
type SignInProblem = Schema<"SignInProblem">;

/** Why the page's own server does not let it in. */
export type Locked =
  /** Not signed in, with the sign-ins the server offers (at least one). */
  | { kind: "sign-in"; offer: SignIns }
  /** Not signed in, and the server offers no sign-in a browser can start. */
  | { kind: "no-sign-in" }
  /** The server refused the request outright, saying why. */
  | { kind: "refused"; message: string }
  /** The server could not be read. */
  | { kind: "unreachable"; message: string };

/** What a person does about a refused sign-in. */
function problemSentence(problem: SignInProblem): string {
  switch (problem) {
    case "unverified_email":
      return "Cairn needs a verified email address, and your sign-in provider did not give one. Verify your email with them (look for an email from them), or use an account whose email is verified, then sign in again.";
    case "expired":
      return "That sign-in took too long, or was already finished. Sign in again.";
    case "other_browser":
      return "That sign-in was replaced by a newer one, or started in another browser. Sign in again here.";
    case "declined":
      return "Your sign-in provider did not sign you in. Sign in again to retry.";
    case "failed":
      return "Cairn could not finish signing you in. Try again in a moment; if it keeps failing, tell whoever runs this Cairn.";
  }
}

/** Where a sign-in at `path` starts, coming back to `returnTo`. */
export function signInAddress(path: string, returnTo: string): string {
  return `${path}?${new URLSearchParams({ return_to: returnTo }).toString()}`;
}

/** The address the page is on, to come back to. */
function here(): string {
  const { pathname, search, hash } = globalThis.location;
  return `${pathname}${search}${hash}`;
}

function reload(): void {
  globalThis.location.reload();
}

function SignInActions({ offer }: { offer: SignIns }) {
  const returnTo = here();
  const several = offer.sign_ins.length > 1;
  return (
    <div className="connect-actions">
      {offer.sign_ins.map((signIn) => (
        <a key={signIn.provider} className="button primary" href={signInAddress(signIn.path, returnTo)} data-testid="sign-in" data-provider={signIn.provider}>
          {several ? `Sign in with ${signIn.provider}` : "Sign in"}
        </a>
      ))}
    </div>
  );
}

function Body({ locked }: { locked: Locked }) {
  switch (locked.kind) {
    case "sign-in": {
      const problem = locked.offer.problem ?? undefined;
      return (
        <>
          {problem === undefined ? null : (
            <p role="alert" data-testid="sign-in-problem" data-problem={problem}>
              {problemSentence(problem)}
            </p>
          )}
          <SignInActions offer={locked.offer} />
        </>
      );
    }
    case "no-sign-in":
      return <p role="alert">This Cairn has not signed you in, and offers no sign-in here. Ask whoever runs it how to reach it.</p>;
    case "refused":
      return (
        <p role="alert">
          <Failed said="This Cairn refused to let you in." error={locked.message} retry>
            <Button onClick={reload}>Try again</Button>
          </Failed>
        </p>
      );
    case "unreachable":
      return (
        <p role="alert">
          <Failed said="Cairn could not reach its server." error={locked.message} retry>
            <Button onClick={reload}>Try again</Button>
          </Failed>
        </p>
      );
  }
}

/**
 * `onOtherServers`, when other servers are saved, opens the Connect screen to pick one: a person's
 * own way out, never where a failure drops them.
 */
export function SignInScreen({ locked, onOtherServers }: { locked: Locked; onOtherServers?: (() => void) | undefined }) {
  return (
    // Settled as it is drawn: nothing here is under way (e2e/shell.ts, `settled`).
    <main className="ws-body connect-wrap" data-testid="sign-in-screen" data-locked={locked.kind} data-settled="true">
      <div className="connect-card">
        <Panel aria-label="Cairn">
          <div className="connect-head">
            <h1>Cairn</h1>
            <p className="mono muted small" data-testid="sign-in-host">
              {globalThis.location.host}
            </p>
          </div>
          <Body locked={locked} />
          {onOtherServers === undefined ? null : (
            <div className="connect-actions">
              <Button ghost onClick={onOtherServers} data-testid="sign-in-other-servers">
                Use another server
              </Button>
            </div>
          )}
        </Panel>
      </div>
    </main>
  );
}
