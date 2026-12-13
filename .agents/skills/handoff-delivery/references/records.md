# Records

A record is read by a person who was not there. Write for that person. Short sentences, outcome first, no filler, no praise, no restating the diff.

These templates are deliberately plain. Consistency is what makes a project skimmable after fifty records.

## Project brief

`create_document`, `kind: requirement`, `visibility: shared` unless the work is internal. Title: `Project brief: <project name>`.

```markdown
# Project brief: <name>

## Goal
One paragraph. What exists at the end that does not exist now.

## Definition of done
Three sentences maximum. Someone should be able to decide "done" from this.

## Who uses it
The people and roles, including the client. Note who accepts the work.

## Must have
- Three to six outcomes, no implementation detail.

## Later
- What is deliberately in a later phase, so it is not mistaken for missing.

## Constraints
Stack, integrations, existing code, budget, deadline, hosting, data rules.

## Out of scope
The things a reader might assume are included but are not.

## Assumptions
What you assumed to keep planning. Each one a person can correct.

## Open questions
Each question with the default you will take if nobody answers.
```

## Milestone description

Used in `create_milestone` and in `update_milestone` when the scope genuinely changes. The `- [ ]` lines become the checklist a reviewer ticks.

```markdown
## Why this exists
One paragraph. What this unblocks for the person or the client.

## Outcome
The user-visible result, in one or two sentences.

## Acceptance criteria
- [ ] Observable outcome one.
- [ ] Observable outcome two.
- [ ] Observable outcome three.

## Technical notes
Only what a new engineer cannot infer: the data shape, the integration, the
decision that was already made and why.

## Dependencies
- Milestone or decision that must land first, or "None".
```

Criteria rules:

- One observation, one box. If it needs "and", it is two boxes.
- Start with the subject: "A visitor can", "The owner sees", "The API rejects".
- Include the failure path when it matters: "An overlapping booking is rejected with a clear message."
- No adjectives that cannot be tested: fast, clean, robust, user friendly.
- Three to seven boxes. If more, the milestone is too large.

## Test report

`create_document`, `kind: test`, linked with `milestoneId`. `visibility: shared` when the client should see proof, `internal` otherwise. Title: `Test report: <milestone title>`.

```markdown
# Test report: <milestone title>

Milestone: <reference> <title>
Date: 3 Nov 2026
Environment: <branch, commit, OS or container, database>

## What was tested
- [ ] <criterion one, copied from the milestone>
- [ ] <criterion two>

## Commands and results
| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `bunx tsc --noEmit` | pass |
| Lint | `bun run check` | pass, 0 errors |
| Unit | `bun test` | 42 pass, 0 fail |
| Build | `bun run build` | pass |

## Behaviour verified
- The action was performed and the observed result, in one line each.
- Include the failure path you actually saw, not the one you expected.

## Not covered
- What was not tested, and why. An honest gap is a useful record.

## Risks
- What could break in production, and what to watch after deploy.

## Review hints
- Two or three specific things the reviewer should look at first.
```

Never write "all tests pass" alone. A reviewer cannot tell what ran.

## Handover comment

One comment per milestone at handover. Use `create_comment`. Keep it to three lines plus a link.

```
Shipped: <what a user can now do>.
Verified: <the checks> and <the behaviour>. Report: <document title or link>.
Look at: <one or two specific things>.
```

## Blocked comment

One comment, the question first, then options with consequences.

```
Decision needed: <the exact question>.

1. <Option A> means <consequence> and <cost>.
2. <Option B> means <consequence> and <cost>.

I am holding <milestone> at blocked until this is answered.
```

## Change request

`create_change_request` with `title` and `markdown`. This is a formal ask, so it is client readable.

```markdown
## What changed
The new or changed requirement, in plain language.

## Why
The trigger: client request, technical constraint, or a bug in the original plan.

## Impact
- Time: <estimate delta on this milestone>
- Other milestones: <what moves, or "none">
- Cost or dependency: <anything new, or "none">

## Proposed approach
One or two sentences, and what happens to the current milestone.

## If declined
What is delivered instead, so the client can decide with the alternative in view.
```

Do not continue the affected work until `decide_change_request` returns a decision.

## Comment rules

A comment exists for what the diff cannot say. Use one when:

- A decision was made and the reason is not obvious from the code.
- Work is blocked and a person must answer.
- A milestone is handed over.

Do not use a comment to:

- Narrate file changes, commits or tool calls.
- Repeat the test report.
- Ask for praise or confirm understanding.
- Announce that work started. The status says that.

Mentions are written `@[Display Name](user:<id>)` using ids from `list_members`. Environment keys are written `$KEY` and only resolve if the person can read that environment.

## Documents

| Kind | Use for | Visible to |
| --- | --- | --- |
| `requirement` | The brief, a spec, a client agreement | `shared` usually |
| `test` | A verification report | `shared` for client proof, else `internal` |
| `review` | A review or audit of delivered work | `shared` when the client reviews |
| `note` | Internal working notes, decisions, research | `internal` usually |
| `change` | Legacy change documents, prefer change requests | as needed |

Rules:

- One document, one purpose. A brief that also contains a test report will be out of date in a week.
- Link with `milestoneId` so the milestone shows its evidence.
- Use `isPrimary` only when a shared requirement truly replaces the milestone requirement.
- Do not create a document to say something a comment can say.

## Checklist rules

Checklists are for acceptance criteria and handover checks. They are not a task tracker.

- Use `- [ ]` in the milestone description or a requirement document.
- Every item is falsifiable and observable.
- Tick only after the evidence exists.
- Do not rewrite the criteria mid-build. If they were wrong, say so in a comment and raise a change request if the agreement changes.
- A tick is progress and survives a lock. Use it, then leave the record alone.

## Status notes

`statusNote` is a 500 character field shown on the milestone. Use it for the one thing a reader needs to know now.

- Blocked: "Needs the payment provider choice before checkout work can start."
- Ready: "Verified on the staging deploy at 14:20, report linked."
- Cancelled: "Dropped after the client moved booking to Q2."

No status notes that repeat the title or say "in progress".

## Dates, numbers and units

- Dates always as `3 Nov 2026`.
- Time as hours and minutes in the person's timezone when it crosses a day.
- Estimates in minutes in the API, shown as hours and minutes to a person.
- Never invent a number. An estimate is a guess you are willing to defend, not a target.
