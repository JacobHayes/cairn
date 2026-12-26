// A13, A11: importing a route file, as a workflow over the edit manager's writes. A person
// chooses a file; the flow reads it, parses it, and delivers it as an import write, which the
// server answers with a proposal of the file's changes: nothing is published until it is applied.
//
//   idle -> reading -> delivering -> idle        choose { file }
//
// Every step that works is `busy`, and a busy flow takes no new start. The write is the
// manager's, found by the flow's edit key: stopping the flow (the control going away) stops
// waiting for an answer and never the write.
import { assign, enqueueActions, fromPromise, setup } from "xstate";

import { aboutOf, deliverWrite, type EditsRef } from "../data/edit-manager.ts";
import type { Answer, Command } from "../data/edit-command.ts";
import type { RouteFile } from "../data/host.ts";
import { currentAddress } from "../data/session.ts";
import { newPatchId } from "../data/writes.ts";

/** What the flow is started with: the manager, the edit key of its write, and how to read a file. */
export interface ImportInput {
  edits: EditsRef;
  key: string;
  /** A13: a file's text as the file document (YAML on disk, JSON on the wire); throws when it is not one. */
  read: (text: string) => Promise<RouteFile>;
}

interface ImportContext extends ImportInput {
  /** The file chosen, until it has been read. */
  chosen: File | undefined;
  /** The file read, and what to do with it. */
  file: RouteFile | undefined;
  /** The patch id of the write now being delivered. */
  id: string;
  /** Why the file could not be read, until the next start. */
  unreadable: string | undefined;
}

type ImportEvent =
  /** A file the person picked. */
  { type: "choose"; file: File };

/** What the flow tells whoever started it: the file landed as a proposal. */
export interface Imported {
  type: "imported";
  file: RouteFile;
  answer: Answer;
}

/** A13: the import of `file`, under the patch id `id`. */
export function importCommand(file: RouteFile, id: string = newPatchId()): Command {
  return { kind: "import", request: { patch_id: id, file } };
}

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown));

const readFile = fromPromise<RouteFile, { chosen: File; read: ImportInput["read"] }>(async ({ input }) => input.read(await input.chosen.text()));

export const importFlow = setup({
  types: { context: {} as ImportContext, events: {} as ImportEvent, input: {} as ImportInput, emitted: {} as Imported },
  actors: { readFile, deliver: deliverWrite },
  actions: {
    mintId: assign({ id: () => newPatchId() }),
  },
}).createMachine({
  id: "import",
  context: ({ input }) => ({ ...input, chosen: undefined, file: undefined, id: "", unreadable: undefined }),
  initial: "idle",
  states: {
    idle: {
      on: {
        choose: { target: "reading", actions: assign({ chosen: ({ event }) => event.file, unreadable: undefined }) },
      },
    },
    reading: {
      tags: ["busy"],
      invoke: {
        src: "readFile",
        input: ({ context }) => ({ chosen: context.chosen ?? new File([], ""), read: context.read }),
        onDone: { target: "delivering", actions: assign({ file: ({ event }) => event.output, chosen: undefined }) },
        onError: { target: "idle", actions: assign({ unreadable: ({ event }) => `The file could not be imported: ${messageOf(event.error)}`, chosen: undefined }) },
      },
    },
    delivering: {
      tags: ["busy"],
      entry: "mintId",
      invoke: {
        src: "deliver",
        input: ({ context }) => {
          if (context.file === undefined) {
            throw new Error("the import has no file to deliver");
          }
          return {
            edits: context.edits,
            sent: { id: context.id, command: importCommand(context.file, context.id), about: aboutOf(context.key, context.file.name, currentAddress()) },
          };
        },
        onDone: {
          target: "idle",
          // Told only of a landing, which a person who left the screen is not around to hear.
          actions: enqueueActions(({ context, event, enqueue }) => {
            if (event.output !== undefined && context.file !== undefined) {
              enqueue.emit({ type: "imported", file: context.file, answer: event.output });
            }
          }),
        },
      },
    },
  },
});

