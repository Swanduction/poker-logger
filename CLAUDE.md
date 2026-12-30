# poker-logger

## Project

- **What**: a private, phone-first web app where one player sees and logs their live poker results. The player's Google Sheet is the only database.
- **Done looks like**: the player can do it on their phone in a few taps, the figures are right to the cent, and the sheet still works without the app.
- **Layout**:
  - `src/sheet/`: the only code that knows tabs, columns and Google. `index.ts` is its interface, `rows.ts` the rules for a readable row, of which the page and the server share the date check and the comparisons, `fake.ts` the in-memory sheet that development and tests use, `google.ts` the real one, `google-api.ts` and `google-request.ts` Google's time limits, failures and **Markers**. It runs in a browser too: nothing of Node's.
  - `src/entries/`: what makes a Session or Transfer one that can be saved. The page and the server both check with it; rows already in the sheet follow the looser `src/sheet/rows.ts`.
  - `src/stats/`: every figure, pure. The page only formats them.
  - `src/server/main.ts` is the only file that reads settings; `access.ts` decides who gets in; `service-account.ts` signs in to Google; `answers.ts` holds the types the server and the page share; `writes.ts` does each save once, in turn, and never while an earlier one may still land.
  - `src/web/saves.ts` owns the open form and every save under way, so a save outlives its form. Its `#sheetFor` is the one rule of which sheet an entry is sent for; `on-screen.ts` tells it what the player was looking at. `tries.ts` is the one source of truth on what may be in the sheet, kept on the phone and shared by every open page.
  - The page has two entries. `src/web/main.ts` is the one with a server. `src/web/live.ts` is the published one, which has none: `sign-in.ts` holds the Google sign-in and the picked sheet and is the only code that touches the token, `google-scripts.ts` loads Google's scripts, `sheet-results.ts` reads the sheet, and `live.html` holds the page's policy on what it may load. `results-source.ts` is what the two give `results.ts`.
  - `src/web/public/sw.js` opens the page without the PC or a connection; it never touches `/api` or Google. `kept-figures.ts` keeps the last figures, `database.ts` the phone's database.
  - `tests/sheet-contract.ts` runs against every sheet implementation. `tests/harness.ts` (API tests) and `e2e/serve.ts` (browser tests) start the real server on a fake sheet. `e2e/live.ts` serves the published page (`tests/page-build.ts`) over a stand-in for Google (`tests/google-server.ts`).

## Run

- **Start**: `POKER_LOGGER_DEV_LOGIN=1 pnpm start`, then open http://127.0.0.1:4300. It uses the fake sheet; `POKER_LOGGER_PORT` picks another port.
- **Smoke test**: open the page at phone width. It shows "Made-up data", an all-time Profit of $3,005 and its graph. Tap Sessions: the list starts with Dec 12, 2026 and a Result of $655.
- **The published page**: `pnpm build:live` builds it into `dist/live` and needs the three `POKER_LOGGER_GOOGLE_…` settings that `scripts/build-live.ts` names. Google signs in only at the published address, so nothing local can: try a change with `e2e/live.ts`.
- **Browser tests**: `pnpm e2e` (CI-only in `scripts/check`).
- **Tests on the real Google**: `pnpm test:google`, when `src/sheet/` changes; never part of `scripts/check`. It writes to the player's test copy, named in `~/.config/poker-logger/test.env`, and puts it back. The copy holds real results: never print a value from it. After a run cut short, run it again: it undoes first.
- **The player's live app**: `docs/running-live.md`. It is theirs: an agent that runs `scripts/live/` sets all four place variables in `scripts/live/live.py` to throwaway ones.

<!-- starter:begin -->
## Agent docs

- **Issues, hand-backs and Branch rules**: `docs/agents/issue-tracker.md`. Read it before you file, read or close an issue, and before your first branch, commit or PR of a session.
- **Triage labels**: `docs/agents/triage-labels.md`.
- **Domain**: read `GLOSSARY.md` before naming a domain concept; `docs/agents/domain.md` says when to write to it and to `docs/adr/` (ADR format: `docs/agents/adrs.md`).
- **Managed files** change only upstream in claude-starter, then `starter update`, because `starter update` overwrites an edit made here. A file is managed when it exists as a plain file (not under `_seed/`) in `<source>/template/<layer>/` for a layer in `.claude/starter.json`. Text outside the `starter:begin`/`starter:end` markers is this project's own.

## Workflow

- **Every change**: issue → branch → PR → `scripts/check` green → merge when the user says. Read `docs/agents/git-workflow.md` before your first edit of a session; Branch rules are in `docs/agents/issue-tracker.md`.
- **`scripts/check` is the one definition of green**: the pre-commit hook and CI run it, except that the hook runs only its fast steps on a spec's ticket branch (ADR 0009). Run it before every push and fix what it reports.
- **Fresh worktree: run `scripts/setup` first**; without it the check tests a stale build.
- **Coding rules**: read `CODING_STANDARDS.md`, when it exists, before writing code.
- **Running the app**: when the project section has no `## Run`, add it the first time you need to start the app: a **Start** line (the command that starts it, or "n/a") and a **Smoke test** line (one action a user takes, and what they should see, or "n/a").

## Specs (full process)

- **Building a spec**: spec → spec branch → tickets squashed in → three-axis review → PR → `/retro-for-spec` after an incident, else a check-in. The steps: `docs/agents/spec-workflow.md`.
- **Writing tickets, building one, reviewing, retros**: the rules are in `docs/agents/writing-tickets.md` (read it before slicing a spec or writing a triage Agent Brief), `docs/agents/building-a-ticket.md` (the implementer's) and `docs/agents/orchestrating.md` (the orchestrator's: planning, starting implementers, squashing, review and retro).
- **An implementer** follows `docs/agents/implementer-brief.md`, with its slots filled by the orchestrator.
<!-- starter:end -->
