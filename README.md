# Cairn

A cairn is a pile of stones that marks a trail. Cairn does the same for work that has many
steps, several people, and choices to make along the way: it shows where you are, what is
waiting on what, and the one thing worth doing next.

It is for anyone who runs the same kind of project more than once (evaluating a vendor,
hiring for a role, launching a product) and keeps finding out too late that something was
needed by Thursday. It also works for one-off projects that have no plan yet.

![Opening a journey on its graph, picking a decision on it, and answering it in the inspector](docs/images/walkthrough.gif)

## How it works

- **A route is your plan, written once.** It lists the steps, the questions to settle, who
  is involved, and the deadlines. You can describe it to an AI assistant, draw it in the
  app, or write it as a file.
- **A journey is one real run of that plan.** "Evaluate a search vendor" is a journey
  started from the vendor evaluation route. It keeps your answers, progress, people,
  dates, and notes. A journey can also start empty and grow as you go.
- **Decisions shape the rest.** Some steps only matter for some projects. Answer "Does a
  partner team run the testing?" with Yes and the partner's steps appear; answer No and
  they drop out. Some questions only open once earlier work is done, so Cairn asks them
  when they make sense.
- **Cairn tells you what to do next.** Of everything you could start now, it puts first
  what has the most riding on it, what is closest to its deadline, and what frees up other
  people's work. It says why, in a sentence.

Several people can work in the same journey at once, and every change is recorded with
who made it and when. AI agents can do everything a person can, by the same rules.

## A look around

### The Frontier: what you can do now

Turn on a journey's Frontier and the list is a short, ranked list of what is ready, with the
decisions that are waiting on someone. Hover a row to act on it.

![The Frontier on a fresh journey's List, ranking seven things to do now](docs/images/frontier.png)

### See an answer's effect before you save it

Open a decision and pick an answer. Before you save, Cairn shows what it changes: here,
Yes brings in three steps and frees one to start.

![A decision open beside the list with Frontier on, Yes chosen and a preview of what saving does](docs/images/decision.png)

### The graph: what a step needs, and what it unlocks

A journey's graph draws the whole journey as a map you can pan and zoom. Click a step to trace it: Cairn marks what it needs and what it unblocks,
and fades the rest.

![The graph traced from one step, with what it needs and what it unblocks marked](docs/images/graph.png)

### The timeline: will the dates work?

The timeline lays the plan out by date. When a deadline can no longer be met, it says so
plainly, on the dates it affects ("2 days short").

![The timeline of a product launch, with a milestone that is two days short](docs/images/timeline.png)

### Light or dark

Cairn follows your system's theme.

![The graph in the dark theme](docs/images/dark.png)

## Try it

You need [mise](https://mise.jdx.dev), which installs the rest. From a clone:

```sh
mise install   # the pinned Rust, Node, and build tools
```

**The demo.** No setup and no account: Cairn starts with a few sample journeys (a vendor
evaluation, a hiring loop, a product launch), signed in as a development user. Nothing is
saved, so stopping it ends the demo.

```sh
mise run demo   # then open http://127.0.0.1:8080/
```

`mise run demo --sign-in` signs no one in as the development user: you sign in at a stub
sign-in provider instead, as with a real one, under any email you type.

**The real thing, on your machine.** This builds Cairn and runs it with a local database,
signed in as a development user.

```sh
mise run serve   # then open http://127.0.0.1:8080/
```

It starts empty. To get going, open Routes, choose New route, then "Import a file…", and pick
one of the sample routes, such as `fixtures/vendor-evaluation/route.yaml`. Publish the
draft, then start a journey from it.

## Use it with an AI agent

Agents get the same abilities as people, through an HTTP API under `/api/` and an MCP
server at `/api/mcp`. Point a coding agent or chat assistant at a running Cairn and it can
start a journey, walk the open decisions, record progress, and answer "what's next?".
A running Cairn's Connect an agent page gives the address and the command for Claude Code,
Codex or any MCP client.
[`instructions/`](instructions/SKILL.md) teaches an agent how. Cairn can also run its own
in-app assistant when one is configured.

## Run your own

Cairn is one binary over one database file. It serves the app, the API, and the MCP
server on one port, and leaves TLS to a proxy in front of it. Sign-in can use an OIDC
provider, Tailscale, or Google Cloud IAP. [`docs/running.md`](docs/running.md)
covers configuration, sign-in, proxies, upgrades, and backups.

## Develop

Tools are pinned in `mise.toml`; tasks live in `mise-tasks/` (`mise tasks` lists them).

```sh
mise run check:fast   # before landing: lint and the tests the change touches
mise run check:fast X # while working: only the tests matching X
mise run check        # everything; CI runs it on every push
mise run gen          # regenerate the generated files
mise run screenshots  # a picture of every screen state, to dist/screenshots/
```

To release, run `gh workflow run release.yml -f bump=minor` (or `major`, `patch`) on main. It
refuses unless main's head passed CI, then tags it and publishes the Linux binaries.

More reading:

- [`PRD.md`](PRD.md): what Cairn does, with its glossary.
- [`ARCHITECTURE.md`](ARCHITECTURE.md): how it is built.
- [`PRACTICES.md`](PRACTICES.md): how code is written and checked.
- [`DESIGN.md`](DESIGN.md): the look and feel.
- [`AGENTS.md`](AGENTS.md): where an agent changing Cairn starts.
- [`briefs/`](briefs/README.md): planned units of work.
- [`decisions/`](decisions/README.md): judgment calls, one file each.

## Built with

[React Flow](https://reactflow.dev) (xyflow, MIT) draws the graph, [ELK](https://eclipse.dev/elk/)
lays it out, and the fonts are Space Grotesk and IBM Plex (SIL OFL 1.1). The graph's
attribution badge is hidden, as React Flow's licence allows; xyflow asks organizations that
hide it in commercial use to subscribe to [React Flow Pro](https://reactflow.dev/pro) or
[sponsor the project](https://github.com/sponsors/xyflow), and a deployment that does is
following its request.

## License

[Apache-2.0](LICENSE).
