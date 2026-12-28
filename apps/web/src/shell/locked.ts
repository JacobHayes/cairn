// Why the page's own server does not let it in (native/runtime.ts, `isPageOrigin`), from the error
// its session's start failed with: what the sign-in screen (shell/SignIn.tsx) shows in place of the app.
import { SIGN_IN_PROBLEM_PARAMETER, SIGN_IN_PROBLEMS, type Schema } from "@cairn/client";

import { ReadFailed } from "../data/host.ts";
import { forgetServerToken, type SavedServer } from "../native/runtime.ts";

type SignIns = Schema<"SignIns">;

/** Why a browser sign-in was refused, as its address names it. */
export type SignInProblem = (typeof SIGN_IN_PROBLEMS)[number];

/**
 * Why the sign-in that sent the browser to this address was refused, if it was, taken out of the
 * address so a reload or a copied link does not say it again.
 */
export function takeSignInProblem(): SignInProblem | undefined {
  const url = new URL(globalThis.location.href);
  const named = url.searchParams.get(SIGN_IN_PROBLEM_PARAMETER);
  if (named === null) {
    return undefined;
  }
  url.searchParams.delete(SIGN_IN_PROBLEM_PARAMETER);
  globalThis.history.replaceState(globalThis.history.state, "", url);
  return SIGN_IN_PROBLEMS.find((problem) => problem === named);
}

/** Why the page's own server does not let it in. */
export type Locked =
  /** Not signed in, with the sign-ins the server offers (at least one), and why the last one was refused. */
  | { kind: "sign-in"; offer: SignIns; problem: SignInProblem | undefined }
  /** Not signed in, and the server offers no sign-in a browser can start. */
  | { kind: "no-sign-in" }
  /** The server refused the request outright, saying why. */
  | { kind: "refused"; message: string }
  /** The server could not be read. */
  | { kind: "unreachable"; message: string };

function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * Why `server`, the page's own, did not let it in, from what its session's start threw: a 401 asks for a
 * sign-in (`problem` being why the last one was refused), a 403 is refused, anything else unreachable.
 * `signIns` reads the sign-ins the server offers.
 */
export async function lockedOut(server: SavedServer, thrown: unknown, problem: SignInProblem | undefined, signIns: () => Promise<SignIns>): Promise<Locked> {
  const status = thrown instanceof ReadFailed ? thrown.failure.status : undefined;
  if (status === 403) {
    return { kind: "refused", message: messageOf(thrown) };
  }
  if (status !== 401) {
    return { kind: "unreachable", message: messageOf(thrown) };
  }
  // A token the server refuses is dead: the browser's own sign-in replaces it.
  if (server.token !== undefined) {
    forgetServerToken(server);
  }
  try {
    const offer = await signIns();
    return offer.sign_ins.length === 0 ? { kind: "no-sign-in" } : { kind: "sign-in", offer, problem };
  } catch (failed) {
    return { kind: "unreachable", message: messageOf(failed) };
  }
}
