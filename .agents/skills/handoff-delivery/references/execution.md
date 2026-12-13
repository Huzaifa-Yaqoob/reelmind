# Execution

Execution is a loop with a visible end: pick one milestone, build it, prove it, record it, hand it over. The loop exists so a human can follow a week of agent work by reading five small records instead of a diff dump.

Work one milestone at a time. Parallel branches are allowed, parallel half-finished milestones are not.

## The status ladder

The board has eight statuses. Each one is a promise to the person reading it.

| Status | Means | Set when |
| --- | --- | --- |
| `todo` | Planned, nothing started | At planning |
| `in_development` | Branch open, code being written | First commit |
| `in_testing` | Code frozen, verification running | Feature complete, before the final test pass |
| `ready` | Verified against the criteria, waiting for a human or client | The report exists and every criterion passes |
| `in_review` | A reviewer or client is actively looking | When review is requested and someone is on it |
| `blocked` | Needs a decision or an external change | The moment you cannot proceed honestly |
| `done` | Accepted | After the report exists and the person or client accepts |
| `cancelled` | Dropped on purpose | Only with a stated reason |

Rules that keep the ladder honest:

- Never jump from `in_development` to `done`. The report and the review are the record.
- `blocked` always carries a `statusNote` (the API requires it) and one comment with the exact question.
- Do not use `in_review` as a waiting room. If nobody is reviewing, the milestone is `ready`.
- `done` on the agent's own judgement is allowed only when the person explicitly delegates acceptance. Say so in the handover comment.

## 1. Pick the milestone

Read the board once with `get_milestone_board`. Take the next `todo` in the earliest incomplete phase, unless the person named a milestone.

- Respect dependencies written in the description. Skipping one produces rework and a misleading record.
- One active milestone per agent. If the person asks for two, finish or park the first with a status and a note.
- If every open milestone is blocked, do not invent work. Report the blockers together and ask.

## 2. Read before you touch

`get_milestone` once, then keep these in context for the whole session:

- `descriptionText` and `requirement.bodyText`: the agreed scope.
- `checklist`: ids, text and current checked state.
- `branchName`: the branch to use.
- `locked` and `lockedByName`: a locked milestone freezes the scope text. You may still build and tick checklist items, but not rewrite the requirement.
- `updatedAt`: pass it as `expectedUpdatedAt` on the status update.
- `openChangeRequests`: if one is open, stop and read it before building.

Do not re-read the milestone before every write. One read, then act.

## 3. Branch from the record

Check out `branchName`. This is the link between the code and the plan, so it is not a place for creativity.

```
git checkout <branchName>        # exists from a previous attempt
git checkout -b <branchName>     # first time
```

If the repository already has a different convention, use the milestone branch anyway and note the mismatch in the handover comment. A human searching for the branch of `HND-4KQ7M` must find the code.

## 4. Build in small commits

Each commit is one logical change with a conventional message a human can read without the diff:

```
feat(booking): add slot availability query and endpoint
test(booking): cover overlapping booking rejection
fix(booking): keep the timezone when a slot crosses midnight
```

What makes a commit readable:

- One reason to exist. If the message needs "and", split it.
- Tests that belong to the behaviour in the same commit.
- No formatting-only commits mixed with logic, unless the repo has no formatter.
- No secrets, no debug logging, no commented-out blocks.
- Do not commit generated bundles or local environment files.

A milestone that produces one enormous commit has failed the human-review test even if the code is perfect.

## 5. Verify

Run the repository's own commands. Do not invent a test strategy that the project does not have.

| Change type | Minimum verification |
| --- | --- |
| API or service | typecheck, unit tests, one real request per path including the error path |
| UI | build, typecheck, the page renders, the specific interaction works, keyboard path |
| Database or migration | migration applies, backfill runs, a read proves the new shape, rollback considered |
| Integration | the two systems talk, failure of one is handled, timeout behaviour |
| Config or infra | the app boots, health check passes, the environment variable is documented |
| Copy or docs | the page renders the text, no broken link |

Then add the checks that only a human would think to ask for: empty state, long input, permission denied, slow network, mobile width, double submit.

Record what you did not verify. An honest gap is more useful than a false pass.

## 6. Write the test report

Before the status leaves `in_testing`, create a document:

- `kind`: `test`
- `visibility`: `shared` when the client should see the evidence, `internal` for staff only
- `milestoneId`: the milestone it proves
- Title: `Test report: <milestone title>`

The template is in `references/records.md`. It has four jobs:

1. State what was tested against which acceptance criteria.
2. Show the commands and the actual result.
3. List what was not covered and why.
4. Give the reviewer a short list of what to look at.

Write it for a reviewer who will not read the code. A report that says "tests pass" proves nothing. A report that lists the command, the count and one behavioural observation is evidence.

## 7. Tick the checklist

Tick with `toggle_checklist` using the ids from step 2. One call per item, only when the evidence exists.

- Tick after the verification, never before.
- If an item cannot be completed as written, do not silently reinterpret it. Either the scope changed (change request) or the item is wrong (ask, then update the requirement).
- A tick survives the milestone lock, because it is progress against the agreement, not a change to it.
- Leave the milestone with zero unexplained unticked items. If something is unticked, the status is `in_testing` or `blocked`, not `ready`.

## 8. Move the status and hand over

Sequence for a normal finish:

1. Feature complete, `in_development` to `in_testing`.
2. Verification and report.
3. All criteria pass, `in_testing` to `ready` with `expectedUpdatedAt`.
4. One comment with the handover. Then stop the timer.

Handover comment, three lines plus a link:

```
Shipped: slot availability, booking submit, owner notification.
Verified: typecheck, 14 unit tests, manual booking on mobile width. Report: <link>.
Look at: the timezone handling when a slot crosses midnight, and the empty state.
```

What not to write: a changelog of every file, an apology, praise for the code, or a claim that the client approved anything.

## 9. Time

If the workspace tracks time, `start_timer` on the milestone at the start and `stop_timer` at handover. Use `heartbeat_timers` while a long run is active. The estimate on the milestone and the tracked time are what make the client's delivery view believable, so do not leave timers running overnight.

## Blocked

When the answer requires a human decision:

1. `update_milestone` with `status: "blocked"` and a specific `statusNote`, for example "Needs the payment provider choice before the checkout milestone".
2. One comment with the question and the options, each with its consequence.
3. A change request if the answer changes scope.

Then stop. Do not build a guess in the background and call it a proposal.

## Drift detection

Stop and raise a change request when any of these happen:

- A requirement turns out to be impossible or contradictory.
- The work needs a new integration, service or paid dependency.
- The acceptance criterion cannot be met without changing the agreement.
- The client asks for something outside the milestone while it is open.

`create_change_request` with the delta, the reason and the impact on time or other milestones. The approval scope decides it. Until it is decided, the milestone stays where it is.

## Worked session

Input: "Start on the booking milestone."

1. `get_agent_context` if this is the first call of the session.
2. `get_milestone_board` on the project, pick `Visitor can book a slot`.
3. `get_milestone`: read the criteria, keep the checklist ids and `branchName`, note `updatedAt`.
4. `start_timer` on the milestone.
5. `git checkout -b hnd-4kq7m`, three commits.
6. Format, check, typecheck, tests, then a manual booking.
7. `update_milestone` to `in_testing`.
8. `create_document` with the test report, `kind: test`, linked to the milestone.
9. `toggle_checklist` for the four verified criteria.
10. `update_milestone` to `ready` with `expectedUpdatedAt`.
11. `create_comment` with the three line handover.
12. `stop_timer`.

Twelve calls, one readable record, a human can review the milestone in two minutes.

## Anti-patterns

- Forty micro milestones, because planning felt productive.
- One giant branch that lands everything at once.
- Ticking the checklist because the code compiles.
- A test report that says "all tests pass" with no command and no observation.
- A comment per commit, so the discussion becomes a second diff.
- Marking `done` because the agent ran out of tasks.
- Absorbing a client request mid-build without a change request.
- Leaving the timer running while waiting for an answer.
