# One browser run at a time on a machine

Several workspaces check at once on one machine. Which parts of a check must wait for the others?

The call: only Playwright runs take the machine-wide lock: every one starts through `scripts/playwright` (the browser step, a filtered `check:fast` that names a spec, and `mise run screenshots`, `sweep` and `proof`); lint, builds and the unit, property, integration and cost tests run side by side across workspaces. Each workspace has its own target directory, so builds do not share files, and the CPU is shared rather than oversubscribed into failure. Chromium is what breaks under load: the browser config caps workers at six because more crashed pages ("Target crashed"), and two runs at once would be twelve.

Evidence: over a night of four workspaces building at once on a 16-core, 64 GB machine, locking every check made agents wait 2.4 hours against 3.3 hours of checking across 62 timed runs, while about two hours of cargo builds and tests ran outside the lock beside the checks without failures.

Alternatives: lock every check (the waits above); no lock (two browser runs crash pages); a lock that admits two runs (still twelve browsers).

What would change it: browser runs that stay green two at a time, or failures in the unlocked steps that come from running side by side.
