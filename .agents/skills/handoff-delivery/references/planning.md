# Planning

Planning turns a sentence into a project a human can follow. The output is not a task list. It is a small set of outcome-sized milestones, a one page brief, and acceptance criteria a client could read.

## 1. Expand the request

A model's instinct is to start creating structure from a vague sentence. Resist that. Ask at most five questions, and only the ones that change the plan.

| Question | Why it changes the plan |
| --- | --- |
| What is the one outcome that makes this a success? | Sets the milestone spine |
| Who uses it, and who accepts it? | Sets visibility, client review, tone of the brief |
| What is must-have versus later? | Sets phase 1 versus phase 2 |
| What already exists that this must fit? | Sets integration milestones and constraints |
| When does it need to work? | Sets estimate and milestone count |

If the person already answered something, do not re-ask it. If they gave a single sentence and clearly want speed, proceed and write your assumptions into the brief under **Assumptions**. A stated assumption the human can correct is better than a silent guess.

Example. The person says: "I want a booking site for my barber shop."

Do not create 14 milestones. Ask:

> Before I plan: is this one shop's booking page, or a multi-shop platform? Do customers pay a deposit online? And is the first release the booking flow only, or booking plus the owner's calendar?

Three questions, each one changes the plan.

## 2. Create or reuse the project

Search first with `list_projects` and `search`. Existing project, use it. New project, create it with identity so the workspace does not become a wall of grey rows.

- `avatarKind`: `icon` with a key from `get_agent_context` `catalog.avatarIcons`, an `emoji`, or `image` with an uploaded `logo`.
- `avatarColor`: a `#rrggbb` tone that fits the client.
- `description`: the one line brief, 300 characters maximum. This is not the brief, it is a header.
- Links: `repositoryUrl`, `developmentUrl`, `stagingUrl`, `productionUrl` when they exist. Never invent them.

The long brief belongs in a document, not in this field.

## 3. Write the project brief

One `requirement` document, usually `shared`, because a client should be able to read what was agreed. Template is in `references/records.md`. Keep it under a page and make every section answer a question a reviewer will ask later.

Why a document and not the project description: the description is a label. The brief is the shared contract, and documents survive in the Docs tab where a client can return to them.

## 4. Size the plan

Milestones are outcome-sized. The test is simple: can a person accept or reject this milestone on its own, without waiting for another one?

Use these ranges as a starting point:

| Project size | Milestones | Phases |
| --- | --- | --- |
| One flow, one week (landing page, small tool) | 3 to 5 | 1 |
| Small product, a few weeks (booking flow, client portal) | 5 to 8 | 2 |
| Medium product (dashboard plus accounts plus billing) | 8 to 15 | 2 to 4 |
| Anything larger | Split into releases by `version` and plan only the first | |

Rules that keep the plan readable:

- One milestone delivers one user-visible outcome. "User can book a slot" is a milestone. "Create the bookings table" is a step inside it.
- Do not split by layer. A milestone may contain schema, API and UI together, because that is what makes it demonstrable.
- Do not create a milestone for setup, tooling, config or refactoring unless a human must approve that decision. Fold it into the first milestone that needs it.
- If a milestone cannot be tested without the next one, merge them.
- If a milestone is mostly mechanical repetition, group the repetition into one milestone instead of ten.
- A phase is a coherent release slice, not a week number.

Bad granularity, 18 milestones: set up repo, add database, create users table, create auth model, add login endpoint, add login page, add logout, add session guard, add booking table, add booking endpoint, add booking page, add calendar, style calendar, add emails, add email template, deploy, write tests, write docs.

Good granularity, 5 milestones:

1. A visitor can see the shop and its services on a public page.
2. A visitor can pick a slot and submit a booking, and the owner receives it.
3. The owner can sign in and manage the day's bookings.
4. A booking confirmation and a reminder reach the customer by email.
5. The site is deployed to production with the booking flow working end to end.

Each one is demonstrable, testable and acceptable on its own.

## 5. Write each milestone

Create with `create_milestone`. The `description` is markdown and becomes the milestone's primary requirement document, so it is the right place for context and acceptance criteria.

Fields that carry the plan:

- `title`: outcome language, for example "Visitor can book a slot". Not "booking module".
- `phaseNumber`: the release slice. Keep it small, 1 to 4 in most projects.
- `version`: a release label when the project ships in releases, for example `v1`.
- `estimateMinutes`: your honest estimate, not a target. It feeds the client's time view.
- `assigneeUserIds`: use `suggest_assignees` when you do not know who fits. Do not assign everyone to everything.
- `dueDate`: only when a date was agreed. Never invent one.
- `tagIds`: from `list_milestone_facets`. Create tags with `create_tag` when a real group repeats across milestones, for example `frontend`, `billing`, `client-review`. Do not tag every milestone with everything.
- `branchName`: leave the default. It is derived from the reference and matches the record automatically.

The description follows the template in `references/records.md`. In short:

1. One paragraph of context: why this milestone exists and what it unblocks.
2. Definition of done in two or three sentences.
3. Acceptance criteria as a `- [ ]` checklist, 3 to 7 items.
4. Technical notes, only what a new engineer needs.
5. Dependencies, if any milestone or decision must land first.

Acceptance criteria are the most important lines in the project. Write them as observable outcomes with a subject and a verb a tester can act on:

- Good: `- [ ] A visitor on a phone can pick a slot, submit, and see a confirmation within two seconds.`
- Good: `- [ ] The owner sees the new booking in the dashboard without refreshing.`
- Bad: `- [ ] Build the booking system.`
- Bad: `- [ ] Code is clean.`

Every criterion must be falsifiable. If no observation could make it fail, it is not a criterion.

## 6. Link the records

- Per milestone, keep the requirement in the milestone description. That keeps the checklist and the scope on one screen.
- Longer specs, designs or client reference material become `create_document` with `kind: requirement` or `note` and a `milestoneId`. Link with `link_document`, and only use `isPrimary` when that document really replaces the milestone requirement.
- Do not create scope entries. They are the legacy index, and new clients read documents.
- Do not create a document for every milestone by reflex. Create one when it carries content someone will reopen.

## 7. Present the plan before creating it

For anything beyond a two milestone change, show the plan in chat first:

- The project brief in five lines.
- The phase list with milestone names and one line each.
- The acceptance checklist of the first milestone.
- Your assumptions and open questions.

Then create. This is the moment the human can redirect cheaply, before forty writes and a week of work. It is also the moment you earn trust, because the plan is readable before it is real.

## Planning checklist

- [ ] The request was expanded with at most five questions, or the assumptions are written down.
- [ ] The project exists once, with an identity, a one line description and real links.
- [ ] The brief is one shared requirement document under a page.
- [ ] Every milestone is outcome-sized and independently acceptable.
- [ ] Every milestone has 3 to 7 falsifiable acceptance criteria.
- [ ] Phases, estimates, assignees and due dates are set only where they mean something.
- [ ] The plan was shown to the person before mass creation.
