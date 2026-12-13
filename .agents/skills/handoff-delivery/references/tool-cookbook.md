# Tool cookbook

Choose the smallest read that answers the question, then the smallest write that records the decision. Tool calls are context and money, and a long answer is not a better answer.

## Session start

Call `get_agent_context` once at the start of a session. It returns:

- the person and their workspace role,
- the granted scopes and the approval mode per tool group,
- the daily budget and today's usage,
- the identity catalog: `catalog.avatarKinds` and `catalog.avatarIcons`,
- any running timers.

If `usage.writeBlocked` is true, only reads run. Say so instead of trying a write. If a `throttled` result comes back, follow its `retryAfterMs` and `hint` instead of retrying blindly.

## Reads

| You need | Tool | Notes |
| --- | --- | --- |
| The workspace picture | `list_projects` | `search`, `limit`. Returns id, slug, role |
| One project, its people and your capabilities | `get_project` | `projectId` |
| Work by status | `get_milestone_board` | All columns, exact totals, capped cards |
| A filtered list | `list_milestones` | status, search, assignee ids, due, locked, phases, versions, tags, sort |
| The values that exist | `list_milestone_facets` | phases, versions, tag catalog with ids |
| One milestone and its criteria | `get_milestone` | checklist ids, branch, lock, `updatedAt` |
| Time for a milestone or project | `get_milestone_time`, `get_project_time` | Tracked against estimate |
| Documents in a project | `list_documents` | Never returns bodies |
| One document | `get_document` | Plain text body plus links |
| A discussion | `list_comments` | Cursor paged roots |
| One conversation timeline | `get_thread` | `before`, `after` or `around` |
| People | `list_members` | No email, no compensation |
| Assignee candidates | `suggest_assignees` | Skills, capacity, availability, with reasons |
| Something by name | `search` | Seven groups; cheaper than listing |
| The bell | `list_notifications` | |
| Environment names and keys | `list_environments`, `list_environment_keys` | Values are never returned |

Do not page through a whole project to answer one question. Use `search`, `list_milestone_facets` or a filtered `list_milestones`.

## Writes

| You want to | Tool | Group and default mode |
| --- | --- | --- |
| Create or edit a project | `create_project`, `update_project` | project, approval |
| Archive or restore | `archive_project`, `unarchive_project` | project, approval |
| Create a milestone | `create_milestone` | planning, auto |
| Change status, dates, assignees, branch, version | `update_milestone` | operational, auto |
| Change a milestone title or description | `update_milestone` | content, approval |
| Tick progress | `toggle_checklist` | operational, auto |
| Freeze or unfreeze the agreed scope | `lock_milestone`, `unlock_milestone` | commitment, approval |
| Create a project tag | `create_tag` | planning, auto |
| Write a comment or reply | `create_comment`, `update_comment` | content, approval |
| Create or edit a document | `create_document`, `update_document` | content, approval |
| Attach a document to a milestone | `link_document`, `unlink_document` | planning, auto |
| Raise, edit or pull a change request | `create_change_request`, `update_change_request`, `withdraw_change_request` | commitment, approval |
| Decide a change request | `decide_change_request` | commitment, needs `approve` |
| Create a channel | `create_channel` | planning, auto |
| Send a message | `send_message` | content, approval |
| Upload a file | `upload_attachment` | attachment, auto |
| Create an environment or a key name | `create_environment`, `create_environment_variable` | planning, auto |
| Track time | `start_timer`, `stop_timer`, `heartbeat_timers`, `log_time`, `update_time_entry` | time, auto |

There is no delete tool. Nothing in this skill can remove a record, and no scope unlocks one.

## Result rules

Every write returns a status. Treat it literally:

- `executed`: it happened. You may describe it as done.
- `approval_required` or `pending`: it is queued. The person approves in chat or in the web inbox. Do not claim it exists.
- `stale`: the target changed since you read it. Re-read and decide again.
- `throttled`: read the fields and wait. Do not spam.
- a tool error with a hint: follow the hint.

If the person approves in chat, the client retries the same call with the same `clientNonce`. The proposal is idempotent, so a retry cannot create two comments or two milestones.

## Argument rules

- `clientNonce`: 8 to 64 characters, letters, numbers, `_` and `-`. One nonce per intended action. Reuse it only to retry that same action, never for a different one.
- `expectedUpdatedAt`: pass the `updatedAt` from a fresh `get_milestone` when changing a milestone. If a human edited it in the meantime, you get `stale` instead of overwriting them.
- Replace sets, not single items: `tagIds` and `assigneeUserIds` replace the whole set. Read first, then send the full list.
- `description` on a milestone replaces the entire requirement body, including the checklist. Read the current text before editing it, and never send a partial document.
- `statusNote` is required by the API when the status becomes `blocked`.
- Ids, not slugs, for projects, milestones, documents and conversations. Use `list_projects` or `get_project` to resolve a slug once.

## Approval modes

The workspace sets a mode per group and the person can change it per connection.

- Reads never need approval.
- Planning, operational, attachment and time are usually automatic, which lets an agent lay out a plan without a prompt per step.
- Content, project and commitment usually ask, because they are client visible or formal.
- A `blocked` group has no tools at all. If a tool is missing, it is blocked, not broken.

Never describe a change to a client visible surface as live until the result says `executed`.

## Time

- Start on a milestone target while working. One call, honest data.
- `heartbeat_timers` keeps a long session alive.
- `stop_timer` at handover. A timer left running overnight destroys the estimate view.
- Corrections use `update_time_entry`, not delete. There is no delete.

## Uploads

`upload_attachment` takes base64, filename, content type and a surface: `comment`, `document`, `milestone`, `project`, `channel`. It uploads and waits for verification, then returns a URL. `project` and `channel` accept images only, because they are logos and avatars.

Keep images small. The ceiling depends on the surface: 5 MB for an image and 10 MB for a file. Those are limits, not targets.

## Environments

`create_environment` and `create_environment_variable` create the structure, never a value. A person fills values in the app. There is no tool that reveals, copies or exports a value, and none that sets one.

## Thin request playbook

When the person says very little, do not stall and do not over-plan. Use this order.

| They say | Do this |
| --- | --- |
| "Plan a site for my business" | `get_agent_context`, `list_projects` search, ask three questions from `references/planning.md`, then project plus 4 to 6 milestones |
| "Add X to the project" | `search` for the project, `list_milestone_facets`, check the board, then decide milestone or change request |
| "Start working" | `get_milestone_board`, pick the next `todo`, `get_milestone`, build |
| "Is it done?" | `get_milestone_board`, `get_milestone`, read the checklist and the test documents |
| "What did you do?" | `list_comments` and `list_documents` for the milestone, answer from the records, not from memory |
| "The client wants more" | `create_change_request` with the delta and impact, then wait |
| "Test it" | verify, create the `test` document, tick the criteria, move to `ready` |

The pattern is always the same: read the smallest thing that answers the question, act once, record the result where the human will look for it.

## Common mistakes

- Using a project slug where an id is required.
- Calling `list_milestones` with no filters and assuming an empty answer means nothing exists. It defaults to `active`, so check `all`.
- Re-reading a milestone before every write, then hitting `stale` because the first read is old.
- Sending `tagIds` or `assigneeUserIds` with one new value and wiping the rest.
- Treating `pending` as failure and creating a second proposal.
- Rewriting a milestone description and dropping the acceptance checklist by accident.
- Calling `get_milestone_time` for a project that hides time from clients, then reporting it as zero.
- Describing a queued approval as delivered.
