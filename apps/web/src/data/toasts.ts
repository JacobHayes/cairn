// The toast: a confirmation that is not about syncing ("Route file exported"),
// shown briefly at the workspace's bottom right and replaced by the next. Its lifetime is a
// machine: it counts down while shown (a delayed transition), the count pauses while the
// pointer is on it or focus is in it and restarts in full once neither is, and a new toast replaces the
// one on screen and takes its own full count. The session root runs it; the shell shows it.
import { assign, setup, type ActorRefFrom, type SnapshotFrom } from "xstate";

/** How long a toast stays; a problem stays longer, since it says what to do next, and so does one with a link, since the link has to be reached. */
export const TOAST_MS = { confirm: 2500, problem: 6000, linked: 6000 };

export interface Toast {
  /** A new one for each toast, so a replacement is a new thing on screen. */
  id: number;
  tone: "confirm" | "problem";
  text: string;
  /** Where the toast offers to go, as an address of the app. */
  link?: ToastLink;
}

export interface ToastLink {
  label: string;
  to: string;
}

interface ToastContext {
  toast: Toast | undefined;
  /** The toasts shown so far: the next id. */
  count: number;
  /** What holds the toast on screen: the pointer on it, focus in it. It goes only when neither does. */
  held: { pointer: boolean; focus: boolean };
}

export type ToastEvent =
  /** Shows `text` as the toast, replacing the one on screen. */
  | { type: "show"; text: string; tone: Toast["tone"]; link?: ToastLink }
  /** The pointer is on the toast: it stays. */
  | { type: "hover" }
  /** The pointer left it: it goes after its full time, unless focus is still in it. */
  | { type: "leave" }
  /** Focus is in the toast (its link): it stays. */
  | { type: "focus" }
  /** Focus left it: it goes after its full time, unless the pointer is still on it. */
  | { type: "blur" };

export const toastMachine = setup({
  types: { context: {} as ToastContext, events: {} as ToastEvent },
  actions: {
    put: assign(({ context, event }) => {
      const shown = event as Extract<ToastEvent, { type: "show" }>;
      return { toast: { id: context.count + 1, tone: shown.tone, text: shown.text, ...(shown.link === undefined ? {} : { link: shown.link }) }, count: context.count + 1 };
    }),
    clear: assign({ toast: undefined, held: { pointer: false, focus: false } }),
    pointerOn: assign({ held: ({ context }) => ({ ...context.held, pointer: true }) }),
    pointerOff: assign({ held: ({ context }) => ({ ...context.held, pointer: false }) }),
    focusOn: assign({ held: ({ context }) => ({ ...context.held, focus: true }) }),
    // A toast put in place of the one focus was in has no focus in it.
    focusOff: assign({ held: ({ context }) => ({ ...context.held, focus: false }) }),
  },
  guards: {
    free: ({ context }) => !context.held.pointer && !context.held.focus,
  },
  delays: {
    expiry: ({ context }) => (context.toast === undefined ? 0 : context.toast.link === undefined ? TOAST_MS[context.toast.tone] : TOAST_MS.linked),
  },
}).createMachine({
  id: "toast",
  context: { toast: undefined, count: 0, held: { pointer: false, focus: false } },
  initial: "hidden",
  states: {
    hidden: { entry: "clear", on: { show: { target: "shown", actions: "put" } } },
    shown: {
      initial: "counting",
      states: {
        // A toast shown while another counts down replaces it and takes a full count of its own.
        counting: { after: { expiry: "#toast.hidden" }, on: { hover: { target: "held", actions: "pointerOn" }, focus: { target: "held", actions: "focusOn" }, show: { target: "counting", reenter: true, actions: "put" } } },
        // A toast shown while the pointer holds another takes its place and is held too. It counts again once nothing holds it.
        held: {
          always: { guard: "free", target: "counting" },
          on: { hover: { actions: "pointerOn" }, focus: { actions: "focusOn" }, leave: { actions: "pointerOff" }, blur: { actions: "focusOff" }, show: { actions: ["put", "focusOff"] } },
        },
      },
    },
  },
});

export type ToastsRef = ActorRefFrom<typeof toastMachine>;

/** The toast on screen, if any. */
export const toastOf = (snapshot: SnapshotFrom<typeof toastMachine>): Toast | undefined => snapshot.context.toast;
