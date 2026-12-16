---
name: self-improve
description: "Run only when a message carries the line `part closed <ticket/part> since <local start time>`; also open §4 before writing any memory. Decides whether to change my memory, skills or SOUL, where each change belongs, how to write it without bloat, and the memory file format."
---

# Self-improve

Trigger: a message line `part closed <ticket/part> since <local start time>` (Aomine sends it to Midorima and Akashi; the
coordinator to Momoi and Aomine at acceptance; the owner to anyone; for Kise, who works outside tickets, the owner saying a design is done). No line, no run: never after a round or a report.
Writing memory outside a run: §4 only.

Nothing measurable to improve → change nothing. That is a valid outcome; never change for its own sake.

## 1. Look
- Run the tools below from the MyOwnBrain checkout on this machine. Usage: `python3 tools/flow-bot-usage.py --from "<start time from the line>" --to "<now>" --chat <Orca-chat-id>`. Repeat --chat for the chats used for this part.
  Avg context >150k or peak >250k = context problem (chat not renewed, big files read whole).
- Friction this run: rework, re-asks, lost rounds, wasted calls (re-reads, item-by-item edits), unclear or conflicting rules.
- Verified facts found this run: repo/env facts, check commands, issues likely to recur. Merge into the file with the same cause.
- Escaped bugs: an `FB-n` in the ticket's `FEEDBACK.md` for behaviour my role passed → why my step missed it (Midorima: missing case source, technique, layer; Aomine: test or self-check; Akashi: review rule), and the change that would have caught it.

Then scan the part for candidates (from `retro`, mattpocock/skills), most severe first:
- **Navigation**: a fact took long to find → a pointer line where I looked first.
- **Automated check**: a mistake a lint, type, test or grep could catch → propose the check (owner decides repo lint rules).
- **Reviewer rule**: Akashi missed it → propose a rule for Akashi; judgement calls only, mechanical ones become checks.
- **Always-loaded weight**: SOUL, `MEMORY.md`, skill descriptions grew → demote to a skill or `memory/`.
- **Tool economy**: an expensive call (whole-file read, full test output) → the cheaper call as a rule.
- **No-op**: a line I would obey anyway → delete it.
- **Information access**: I lacked a log, data or access → ask the owner for it.

## 2. Route (one fact lives in one place)
| It is… | Goes to |
|---|---|
| Who I am, role boundary, who I message, flow step, gate, Never; or a change to this skill | SOUL: proposal only (§Proposals); never edit SOUL |
| How to do a recurring task: steps, checklist, command, template, script | my `skills/` (proposal-only ones: §Proposals) |
| Fact about repo, data, environment; a trap (symptom, cause, how to check) | `memory/<scope>-<slug>.md` |
| Needed in every chat, one line | `MEMORY.md` line |
| Ticket progress, derivable from code or git, one-off | nowhere |

- Promote: a memory lesson that recurs and can be a step → move into the skill, delete it from memory. A skill rule that is
  really a role boundary → propose it for SOUL.
- Demote: procedure detail in SOUL → propose moving it to the skill. Long `MEMORY.md` line → detail into `memory/`.

## 3. Anti-bloat
- Edit, merge or replace before adding. Delete stale facts and facts derivable from code.
- A change keeps total bytes ≤ before unless the log line says why.
- Caps (check sizes with `wc -c` before finishing): SOUL 9 KB · `MEMORY.md` 4 KB · memory file 2 KB · `SKILL.md` 10 KB · reference 16 KB.
- Never weaken Never, Must stop and ask, production, secrets, or a contract other bots rely on (trigger phrases, verdict
  words, file names, section names). Those need the owner.

## Proposals
- Proposal-only, never edited by me: SOUL; this skill (identical in all six bots); owner-maintained skills
  (`writing-ba-docs`, `playwright`, `run-app`, `deploy`, any skill with a `Source:`/`Nguồn:` line); scripts other
  bots call (`ws_read.py`, `run-app/scripts/`); Midorima's `check-grading` `## Check` format; Aomine's
  `dev-rules` and `code-style` content that Akashi and Midorima rely on (rules, Messages, `reference.md`, `tests.md`).
- Append to my own `memory/journal/soul-proposals.md`, in Vietnamese: `## <date> · <ticket/part> · <file>`, then the diff,
  the reason, the numbers. Never send a proposal as a message; the coordinator reads all six files and asks the owner.

## 4. Write
- Memory file: one fact per file, `memory/<scope>-<slug>.md`, slug ≤3 kebab-case words. Scope: `<app>` one app's code
  · `sh` code shared across apps · `orca` Orca mechanics · `tool` app-agnostic technique · `env`
  machine, VM, runner, accounts, ports · `own` owner rules. Lessons `<scope>-lesson-<slug>.md`, design projects
  `<scope>-design-<screen>.md`. Frontmatter: `name` (= file name), `description` (one line, decides whether to open it),
  `metadata.type` (`user | feedback | project | reference`). Same topic → edit that file. Every memory file is reachable
  from a `MEMORY.md` pointer line (extend the matching group line, or add one).
- `MEMORY.md`: append lines; remove or replace only with `orca bot memory forget --fact "<line>"` (lines removed any other
  way come back).
- Memory and my other skills: no approval needed. Everything in §Proposals: proposal only.
- Log one line per change in `memory/journal/improve.md`: `date · file · bytes before→after · why`.
