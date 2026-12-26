// E8, C21: who a journey, route, or the global Identities page can name, and how pickers and
// tables group them: signed-in users first, then shared people, then people only in one journey.
import { byName, type Deployment, type Identity } from "./model.ts";

/** Where a list or picker of people is being shown. */
export type Naming = { journey: string } | "route" | "global";

/** One group of people in a picker or table, ordered Users -> Shared -> Only in this journey. */
export interface PeopleGroup {
  readonly kind: "users" | "shared" | "local";
  readonly label: string;
  readonly identities: readonly Identity[];
}

/**
 * E8: the identities `naming` may refer to. A journey can name every shared identity and its own
 * journey-only identities; a route and the global Identities page name only shared identities.
 */
export function nameable(deployment: Deployment, naming: Naming): Identity[] {
  const identities = deployment.identities ?? [];
  if (naming === "route" || naming === "global") {
    return identities.filter((identity) => identity.journey == null);
  }
  return identities.filter((identity) => identity.journey == null || identity.journey === naming.journey);
}

/**
 * E8, C21: groups `identities` into Users, Shared, and Only in this journey (each sorted by name,
 * empty groups omitted). While `users` is undefined (still loading), non-local identities fall
 * under Shared so nothing blocks rendering.
 */
export function peopleGroups(identities: readonly Identity[], users: ReadonlySet<string> | undefined): PeopleGroup[] {
  const userList: Identity[] = [];
  const sharedList: Identity[] = [];
  const localList: Identity[] = [];
  for (const identity of identities) {
    if (users?.has(identity.key) === true) {
      userList.push(identity);
    } else if (identity.journey == null) {
      sharedList.push(identity);
    } else {
      localList.push(identity);
    }
  }
  const groups: PeopleGroup[] = [];
  if (userList.length > 0) {
    groups.push({ kind: "users", label: "Users", identities: byName(userList) });
  }
  if (sharedList.length > 0) {
    groups.push({ kind: "shared", label: "Shared", identities: byName(sharedList) });
  }
  if (localList.length > 0) {
    groups.push({ kind: "local", label: "Only in this journey", identities: byName(localList) });
  }
  return groups;
}

/** E8: the identities scoped only to `journey`, sorted by name. */
export function journeyPeople(deployment: Deployment, journey: string): Identity[] {
  return byName((deployment.identities ?? []).filter((identity) => identity.journey === journey));
}
