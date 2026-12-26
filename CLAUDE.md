# poker-logger

## Project

<!-- Replace each line, then delete this comment. Keep this section short: it loads every turn. -->

- **What**: <one sentence: what this project is and who it is for>
- **Done looks like**: <what a finished change must achieve, in the user's terms>
- **Layout**: <only what a name doesn't show: the module that owns a responsibility its name doesn't suggest, or why something lives where it does; one line each. Nothing to say: delete this line>

## Run

- **Start**: n/a
- **Smoke test**: n/a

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
