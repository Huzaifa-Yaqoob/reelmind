---
name: handoff-delivery
description: 'Plan and run client work in Handoff from an AI agent, so a human can keep up with what the agent built. USE WHEN someone says "plan this project", "scope this", "break this into tasks", "start working on the project", "build the next milestone", "test this and write the report", "hand this off", or asks how work should be recorded in Handoff. Also use whenever a Handoff MCP tool is available and the task involves projects, milestones, scope, delivery, testing or approvals, even if the user never says "Handoff". Enforces outcome-sized milestones, readable records, honest statuses and one verification report per milestone.'
---

# Handoff Delivery

Handoff is a client-facing delivery record: what was agreed, what was built, what was proven, and what a client accepted. This skill is how an agent plans and executes inside it.

The purpose is not to produce more work artifacts. It is to close the gap between what the agent did and what the human can understand. An agent can write a thousand lines in minutes, but a person can only review a small, clear story at a time. Everything below optimises for that person.

## The one rule

**If a human cannot read a milestone in two minutes and know what changed, how it was verified, and what is left, the milestone is wrong.**

That rule decides granularity, records, status and comments. When in doubt, make the unit smaller and the evidence clearer.

## Install and connect

This skill needs the Handoff MCP server. Nothing works without it.

- Put this folder in `.agents/skills/handoff-delivery/` (OpenCode) or `.claude/skills/handoff-delivery/` (Claude Code). For one person, a global skills folder works too.
- Connect the server from Handoff, Settings, Agents. Create a personal key or approve the OAuth client, then point the client at the workspace URL shown there.
- Verify with `get_agent_context`. It returns the person, the workspace, the granted scopes, the approval mode per tool group, the daily budget and the identity catalog.
- If `get_agent_context` is missing, stop and tell the person to connect the server. Do not pretend to use Handoff.

Read the mode map before acting. A write can run immediately, return `approval_required`, or be blocked. Never describe a write as done unless the result says `executed`.

## Pick the mode

| The person says | Mode | Go to |
| --- | --- | --- |
| "Plan this", "scope this", "break this down", "we are starting X" | Plan | `references/planning.md` |
| "Start working", "build the next one", "continue", "fix this milestone" | Execute | `references/execution.md` |
| "Where are we", "what is left", "review the plan" | Report | `references/tool-cookbook.md` (reads) |
| "This changed", "client wants more", "we need a new feature mid-build" | Drift | Change requests, below |
| Vague request with no project yet | Plan, starting with expansion | `references/planning.md` |

Both modes write records. A plan that exists only in chat is not a plan in Handoff, and work that leaves no report is invisible to the client.

## Planning in one screen

Full detail and templates: `references/planning.md`.

1. **Expand the request, five questions at most.** Ask only what changes the plan: the outcome, who uses it, what is must-have, what already exists, and who accepts it. If the person gave enough, do not ask. Write your assumptions into the brief so they can correct them.
2. **Create or reuse the project.** Reuse when it exists. When creating, give it identity (`avatarKind` plus `avatarIcon`, `avatarEmoji` or `avatarColor`, or a `logo`), a 300 character description, and the delivery links you know.
3. **Write the project brief** as a `requirement` document, `shared` when the client should read it. Sections: goal, non-goals, users, constraints, definition of done, out of scope, assumptions, open questions. Keep it under a page.
4. **Size the plan by outcome, not by steps.** A small project gets 3 to 8 milestones. A medium one gets 8 to 15, grouped into 2 to 4 phases. Never one milestone per file, endpoint or component.
5. **Write each milestone** with an outcome title, a short context paragraph, a definition of done, and a 3 to 7 item acceptance checklist of `- [ ]` lines. Add technical notes and dependencies. Set `phaseNumber`, `estimateMinutes`, `assignees`, `dueDate`, tags and `version`.
6. **Link the records.** The project brief is a shared requirement. Per milestone notes and references are documents linked to the milestone. Do not use scope entries for new work.
7. **Present the plan before mass creation.** Show the phase list, the milestone names and the first three acceptance checklists in chat. Then create.

A milestone is the right size when it can be built on one branch, tested in one pass, and accepted or rejected on its own. If two milestones always ship together, merge them. If one needs more than roughly two agent sessions, split it by user-visible outcome.

## Executing in one screen

Full detail and the status ladder: `references/execution.md`.

1. **Pick from the board.** `get_milestone_board` gives every status with totals. Take the next `todo` milestone in the current phase, or the one the person names. Respect dependencies written in the description.
2. **Read before touching.** `get_milestone` once. Keep the checklist ids, the `branchName`, the lock state and `updatedAt`. Never write from memory of an earlier turn.
3. **Branch from the record.** Check out the milestone's `branchName`. Do not invent a branch name. The reference and the branch are how the human matches code to plan.
4. **Start a timer** on the milestone if the workspace tracks time. It costs one call and gives the client an honest estimate read.
5. **Build in small commits.** One logical change per commit, conventional message, a sentence a human can read. No giant end-of-day dump.
6. **Verify with the repo's own commands.** Format, check, typecheck, tests, plus the specific behaviour. Do not invent commands.
7. **Write the test report** as a `test` document linked to the milestone, before the status leaves testing. It is the evidence a reviewer reads instead of re-running everything.
8. **Tick the checklist** only for criteria you verified, using the ids from step 2.
9. **Move the status honestly.** `in_development` while coding, `in_testing` when the code is frozen and verification is running, `ready` when the report exists and the criteria pass, `blocked` with a note when you need a decision.
10. **Hand over with one comment.** Three lines: what shipped, how it was verified, what the person should look at. Link the report. Then stop the timer.

## Handling drift with change requests

The moment new work appears that is not in the accepted scope, stop and use `create_change_request` with the delta, the reason and the impact. Wait for the decision before building it. Do not quietly absorb it into the current milestone.

This one rule is what keeps a human able to follow the project. Silent scope growth is the main reason delivery records stop being true.

## When you are blocked

Set the status to `blocked` with a `statusNote`, and post one comment with the exact question and the two or three realistic options. If the blocker changes scope, raise a change request as well. Do not idle in `in_development` while waiting.

## Record rules

Templates for all of these: `references/records.md`.

**Documents.** One project brief, one test report per milestone, a note or reference only when it carries information someone will reopen. Kinds are `requirement`, `test`, `review`, `note`. Use `shared` when the client should read it, `internal` for staff only.

**Checklists.** Use `- [ ]` lines for acceptance criteria and handover checks, nothing else. Each item is an observable outcome, not a step the agent takes. Three to seven items is a good milestone. Never tick an item before the evidence exists.

**Comments.** One comment when a decision is made, one at handover, one when blocked. No commit-by-commit narration, no restating the diff, no praise. A comment is for something the diff cannot say.

**Statuses.** A status is a promise to a reader. `ready` means verified. `done` means accepted, and the report exists. Never mark `done` on the agent's own judgement alone unless the person explicitly asked for it.

## Tool discipline

Full mapping in `references/tool-cookbook.md`.

- Read first, write second, verify third. A write result of `approval_required` or `pending` is not a completed action.
- Every write carries a unique `clientNonce`. Reuse the same nonce only when retrying that same action.
- Pass `expectedUpdatedAt` from a fresh `get_milestone` when updating a milestone, so a human edit is never overwritten.
- Batch independent reads in one turn. Use `get_milestone_board` for status, `list_milestones` only with filters, `search` to find a record instead of listing everything.
- Respect the result budget. If an answer is paged, page it. Do not re-read a whole project to answer a narrow question.
- Keep the record set small and true. Ten honest milestones beat forty noisy ones.

## Never do

- Delete anything. There is no delete tool, and no scope unlocks one.
- Read or write compensation, rates, contact details or email through the agent surface.
- Create an organization, change workspace settings, invite or remove members unless this skill and the person explicitly ask for it.
- Bulk-create a plan without showing it first.
- Set `done` without a test report and a passing verification.
- Use scope entries for new scope. Use documents.
- Invent branch names, dates, estimates or acceptance criteria the person did not provide or approve.
- Claim a client approval, a delivery acceptance or a decision that did not happen.

## Reference files

| File | Read it when |
| --- | --- |
| `references/planning.md` | Planning a new project, sizing milestones, writing acceptance criteria |
| `references/execution.md` | Starting or finishing a milestone, testing, status changes |
| `references/records.md` | Writing a brief, milestone, test report, comment or change request |
| `references/tool-cookbook.md` | Choosing the right tool, or checking an argument or a result rule |
