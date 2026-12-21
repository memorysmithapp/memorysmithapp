# SDLC

How a change travels in this repository, from a need to production. It does not say what the product does or under which rule ([`PRD.md`](PRD.md)), nor how the software is built ([`ARCHITECTURE.md`](ARCHITECTURE.md)).

## Contents

1. [The life cycle of a change](#1-the-life-cycle-of-a-change)
2. [Issues and milestones](#2-issues-and-milestones)
3. [Branches](#3-branches)
4. [Commits](#4-commits)
5. [When an issue closes](#5-when-an-issue-closes)
6. [Pull request](#6-pull-request)
7. [A blocked merge](#7-a-blocked-merge)
8. [Tests and review](#8-tests-and-review)
9. [Versioning](#9-versioning)
10. [Release](#10-release)
11. [Rollback](#11-rollback)
12. [Done criteria](#12-done-criteria)

## 1. The life cycle of a change

| # | Stage | Where it lives | What is true at this stage |
|---|---|---|---|
| 1 | **Need** | Whoever felt it | A friction, a risk or an idea. Nothing is promised |
| 2 | **Issue** | A GitHub issue | The need is written down, as the friction and not only as a solution |
| 3 | **Triage** | Comments on the issue | One of three outcomes: accepted into a milestone, kept open without one, or closed as *not planned* with the reason |
| 4 | **Branch** | The `release/vX.Y.Z` of the issue's milestone, or a single-purpose branch for what [§3](#3-branches) allows | Work starts, and only on an explicit go-ahead from the owner, which puts the issue in a milestone |
| 5 | **Commits** | The branch | Code, test, document and changelog move together |
| 6 | **Staging** | The workflow *Staging*, started by hand on the branch, on the owner's go-ahead | The branch is delivered to staging and exercised there |
| 7 | **Pull request** | GitHub | The single PR of the branch, reviewed and merged by a maintainer |
| 8 | **Merge** | `main` | What is in the documents is true on `main` |
| 9 | **Production** | The workflow *Production* | The merged commit is delivered, then tagged and released |

`main` is protected: every change reaches it through a pull request, without exception, documentation, maintenance and version bumps included. Nobody pushes to `main`, and nobody uses `--admin`, *Bypass rules*, `--no-verify` or an equivalent. Only a **maintainer**, a member of the organization's team `maintainers`, merges to `main`: the branch protection of `main` refuses anyone else's merge, and the ruleset `main` requires no approval, so a maintainer's merge, of their own pull request included, is green and bypasses nothing. A contributor, a member of the team `contributors`, keeps write on the repository: branches, pull requests, the workflow *Staging* they dispatch, and merges into a `release/vX.Y.Z`, never into `main`. The only writes that reach the repository outside a pull request are the annotated tags `publish-release` writes on already merged commits.

No stage is skipped out of haste, with one named exception: a **defect that blocks use** goes straight to stage 4, and the issue describing it is written along with the fix, not before it.

## 2. Issues and milestones

**Issues use GitHub's blank default.** There are no issue templates and no pull request template; the format of a pull request is the text of [§6](#6-pull-request).

**GitHub's default labels are the base, and are never removed** (`bug`, `documentation`, `enhancement`, `question`, …). No label is created for what a default one already says, nor for a state: being accepted for a version is the **milestone**, and having been delivered or refused is the way the issue was **closed**.

**This repository adds two families of product labels.** An issue carries every value that applies, and none when no value does.

`domain:` answers which bounded context the issue affects, one value per service under `memorysmithapp-backend/services/`. Color `1D3557`.

| Label | Description |
|---|---|
| `domain:access` | Access: subscriptions, members, roles, invitations, shares |
| `domain:knowledge` | Knowledge: notebooks, folders, notes, files |
| `domain:discovery` | Discovery: links, graph, search, facets |
| `domain:audit` | Audit: the trail and provenance |
| `domain:agent` | Agent access: the MCP connector and its skills |
| `domain:portability` | Portability: export, import and transfers |

`layer:` answers which project of the monorepo the issue touches. Color `455A7A`.

| Label | Description |
|---|---|
| `layer:web` | The web interface |
| `layer:backend` | The services, the kernel and the contracts |
| `layer:infra` | Infrastructure, CDK, deployment |
| `layer:tools` | Operating and evaluation tools of the product |

Each is created with `gh label create <label> --color <color> --description "<description>"`, so a new value is added to this section and to GitHub in the same change.

**An issue before implementing.** When the owner asks for an opinion, or says "open the issue", the answer is to register the issue and ask; implementation starts only on an explicit go-ahead.

**The go-ahead puts the issue in a milestone**, the version that will carry it, and work starts on the branch [§3](#3-branches) assigns it: for anything deployed, that milestone's `release/vX.Y.Z`, created from `main` if it does not exist yet. An issue whose change reaches `main` by a single-purpose branch takes the milestone of the next version, the one whose cut carries its `[Unreleased]` entry: while a `release/vX.Y.Z` is open, that release's, since its branch brings `main` in before its cut ([§3](#3-branches)); otherwise the version after the last released one.

**A cycle is planned from every open issue.** Before the work of a cycle starts, the agent reviews every open issue of the repository with the owner, not only the ones the request names: it says what each one is, which ones touch what is about to be built, and recommends including them. Leaving an issue out of the cycle is the owner's decision, taken with a reason, such as a dependency not released or a decision still open; it is never the agent's default. A go-ahead to work issues puts each of them in the milestone at once, those waiting on another repository included. Otherwise an issue already registered is forgotten, and the owner plans the version without it.

**A milestone per version declares its scope.** An issue in milestone `vX.Y.Z` is accepted for that cycle; one without a milestone has not been decided yet. A larger piece of work is one parent issue with **sub-issues** for its parts, in the order they are built.

**Each repository stands on its own.** The repositories of the organization share a process, created from `memorysmithapp-template`, and a notation, published by `memorysmithapp-markdown`, but each follows its own life: nothing reaches this repository from another unless this repository brings it in. Comparing itself with the template, and choosing what to bring, is this repository's own work, done in one of its cycles under its own issue. A problem found in another repository is registered there, as one issue, and no sub-issue is opened elsewhere for it; when this repository holds its own copy of the problem, it fixes that copy without waiting. Otherwise every change becomes an issue and a cycle in every repository, and issues in different repositories wait on each other.

**Refusal is an outcome, and it is written down:** the issue closes as *not planned*, with the reason in a comment.

**A document never describes the future. If it is in a document, it is true now.** What is not true yet lives in an issue:

| This | Goes to |
|---|---|
| A hypothesis of a need, a request, a reported friction | An issue |
| Scope under discussion, an alternative being evaluated | The issue itself, before a milestone |
| Roadmap, build order, target version | The milestone of the version, and the order of its sub-issues |
| A risk not yet addressed, an undecided question | A `question` issue, with the criterion that closes it in its body |
| Change history, release notes, revision dates | `CHANGELOG.md` and the git history |

### 2.1 Security findings

**A security finding is a draft private Security Advisory**, in the repository whose code holds the flaw, one per finding, and never an issue, a pull request, a commit message or a document: the repository is public, and any of those would disclose the flaw before production is rid of it. A vulnerability of a dependency that `pnpm audit` reports is a finding too, one advisory per dependency to bring up, whether it reaches what is deployed or only the repository's tooling. The team `contributors` holds the organization role *Security manager*, so whoever works a fix reads every draft. A finding that spans repositories is registered in each of them, for its own part ([§2](#2-issues-and-milestones)).

**A report from outside arrives through the repository's private vulnerability reporting**, which opens such a draft. The repository keeps no `SECURITY.md` (#319): the reporting is the channel.

**An advisory enters a cycle by the owner's go-ahead, written in the advisory itself**, with its date and the version that will carry the fix, and by the GHSA identifier in the **description of that version's milestone**: an advisory takes no milestone, label or assignee, so the milestone names it instead. Its decisions, the fix chosen among the options included, are written in the advisory too.

**The fix is committed on the `release/vX.Y.Z` of that milestone**, like any change ([§3](#3-branches)). Its commit message and its `CHANGELOG.md` entry describe the behavior a person or an agent now meets, never how the flaw was exploited, and reference neither an issue nor the advisory. The entry goes under `Security`, not `Fixed`: an advisory that is never published answers 404 to everybody outside, an identifier would point at the diff that closed the flaw, and the category is the only signal an installation of somebody else gets that the version is worth taking soon.

**An advisory closes once staging delivers the fix and the functional suite passes on it, and is closed, not published.** Its description then names the commit of the fix, the staging run that validated it and the version that carries it to production. Its GHSA identifier stays in the description of that version's milestone, so the release still says it carries a security fix.

## 3. Branches

| Prefix | Use | Lands on | Example |
|---|---|---|---|
| `release/` | The cycle of one version, named after its milestone, created from `main` | `main`, by the single pull request of the cycle | `release/v0.14.0` |
| `feat/` | One feature, worked apart from the rest of its cycle | The `release/vX.Y.Z` of its milestone, never `main` | `feat/note-move` |
| `fix/` | One fix, worked apart from the rest of its cycle | The `release/vX.Y.Z` of its milestone, never `main` | `fix/graph-touch-target` |
| `docs/` | Documentation and repository governance | `main` | `docs/sdlc-rollback` |
| `chore/` | Maintenance of what is not deployed: the CI that checks the repository, its configuration | `main` | `chore/actions-on-main` |

`release/` carries no Conventional Commits type on purpose: a cycle holds many types at once. The commits inside it keep their types.

**Which branch takes what.** A change to what is deployed (anything under `memorysmithapp-backend/`, `memorysmithapp-frontend/` or `memorysmithapp-infra/`, the workspace files `pnpm-lock.yaml` and `pnpm-workspace.yaml`, and the dependencies of any of them) always lands on the `release/vX.Y.Z` of its issue's milestone: committed there, or brought there by a pull request whose base is that branch. It never reaches `main` any other way, because a merge to `main` that touches it starts the workflow *Production* ([§10](#10-release)). The tools of `tools/` are released with the product ([§9](#9-versioning)), so they land there too.

A single-purpose branch reaches `main` with a pull request of its own only when it touches nothing deployed: documents, the CI that checks the repository, its configuration. Its `CHANGELOG.md` entry, when it has one, waits in `[Unreleased]` for the next cut ([§9](#9-versioning)). A **hotfix** is not an exception: it is a release of its own, the `release/vX.Y.Z` of the patch version, holding the fix and its cut ([§11](#11-rollback)).

A cycle has **one** branch and **one** pull request to `main` at its end. No pull request to `main` is opened per issue: it would need a branch per issue and leave a merge button available with the version half done. A `feat/` or `fix/` branch opens its pull request against the release branch of its milestone.

**Where a branch starts.** A `release/vX.Y.Z`, a `docs/` and a `chore/` branch are created from `main`, the branch they reach; a `feat/` or `fix/` branch is created from the release branch it lands on.

**The open cycle brings `main` in** whenever `main` gained a commit the release branch does not have — a `docs/` or `chore/` pull request, or a patch version ([§11](#11-rollback)) — and at the latest before its cut: a merge of `main` committed on the release branch itself, which is not `main` and takes no pull request. In `CHANGELOG.md` the sections already released stay as `main` has them, and `[Unreleased]` holds the entries of both: the cycle's and those `main` gained.

## 4. Commits

**Conventional Commits, imperative mood:** `feat:`, `fix:`, `docs:`, `chore:`, `ci:`, `test:`, `refactor:`, with a scope when it helps (`feat(knowledge): …`). The body says why, and references the issue by `#N` and the rule by its `RN-*` code; the fix of a security finding references no issue and no advisory ([§2.1](#21-security-findings)).

**The unit of a commit is the whole behaviour change:** code, test, the document it changes and `CHANGELOG.md` in the same commit.

**Commit and push along the branch**, never piling everything up at the end. Every commit builds and keeps the checks of [§8](#8-tests-and-review) passing.

**No version notes, revision dates or "internal document" footers** are written inside documents: they duplicate what git records and fall out of sync at once.

### 4.1 When a commit touches each document

A document holds what the code cannot say, so a commit touches one only when it changes a rule, an invariant or a decision. A feature that changes none of the three touches no document but `CHANGELOG.md`.

| Touches… | When the commit… |
|---|---|
| `PRD.md` | Creates, changes or removes a business rule, a term of the ubiquitous language or a quality requirement |
| `ARCHITECTURE.md` | Changes the layout, an integration, the mechanism of an invariant, or a decision (a new ADR, or one superseded) |
| `AGENTS.md` | Adds or removes a limit or an invariant, verifies a command, or changes where a kind of paragraph belongs |
| `README.md` | Changes how to start, a prerequisite, a command a person types, or a capability the README mentions |
| `SDLC.md` | Changes the path to `main` or to production |
| `CHANGELOG.md` | Changes anything a person or an agent using the product can observe; a refactor, a test or a formatting adjustment with no observable effect does not |

A fix that **restores** what a document already describes touches no document but `CHANGELOG.md`. A code comment cites a rule, an invariant or a decision by its identifier (`RN-KNW-035`, `INV-04`, `ADR-003`), never by a section number.

A change that an installation already delivered has to follow up on, a maintenance job to run, a variable to set, `install-account` to run again or an action of a person, declares the step in `memorysmithapp-infra/upgrades.json`, under the version that carries it, in the same commit; a change that cannot be delivered over an older version without first passing through a given one declares that one as its `floor`. `deliver` lists the steps to whoever crosses the version, refuses until the ones due before the deploy are acknowledged, and the release carries them under *Upgrading* ([ARCHITECTURE §5.2](ARCHITECTURE.md#52-delivery)).

On `main`, documents and code never diverge. Inside a branch they move in step: if the branch dies halfway, nothing inconsistent reached `main`; if it is merged, everything arrives together.

## 5. When an issue closes

The issue of a delivery closes **when its commit lands on the branch of the cycle**, the `release/vX.Y.Z` of its milestone, not when that branch reaches `main`: committed there, or merged there from a `feat/` or `fix/` branch, when the comment names the merge commit on the release branch, where the change landed. A commit on a `feat/` or `fix/` branch closes nothing. The issue of a change that reaches `main` by a single-purpose branch ([§3](#3-branches)) closes instead when its pull request is merged to `main`, and its comment names the merge commit: until then the owner has not accepted the change, and it may never reach `main`. The issue stays in its milestone and closes as `completed`, with a comment naming the commit. A refused issue closes as *not planned*, with the reason. A security advisory has no issue, and closes as [§2.1](#21-security-findings) says.

The consequence is counterintuitive and accepted: during the cycle there are closed issues whose work is not in production yet. What declares the scope of the version is the **milestone**; what takes everything to `main` is the single pull request of the cycle.

## 6. Pull request

A pull request references issues by `#N`, **never with `Closes #N`** or another closing keyword: the issue of a cycle closed already, when its commit landed on the release branch, and the issue of a single-purpose branch is closed after the merge with a comment naming the merge commit ([§5](#5-when-an-issue-closes)).

Every PR description has three sections, in this order; the pull request of a release has a fourth, last one, [§6.4](#64-agent-evaluation).

### 6.1 Summary of changes

```
## Summary of changes

{what changed, grouped by issue, each group headed by its #N}
{every change that implements or alters a business rule cites its RN code}
```

### 6.2 Staging validation

```
## Staging validation

{the version staging served and the commit it was delivered from, and what was exercised on it}
{or: nothing of this branch ran on staging, and the merge is the author's decision}
```

Written by whoever ran the delivery. Nothing blocks the merge on this section: merging without a staging run is a decision of the author, and the section is what makes it one taken knowingly.

### 6.3 AI productivity analysis

Collect the data from the git history and the diff, without guessing and without omitting fields.

```
## AI productivity analysis

| Metric | Value |
|---|---|
| Lines of code handled (added + removed) | {loc_added + loc_removed} ({loc_added} added, {loc_removed} removed) |
| Branch duration | {duration} (from `{branch_start_date}` to `{pr_date}`) |
| Technologies involved | {comma-separated list} |

### Estimated human effort (without AI assistance)

> **Estimated effort:** {hours}h, roughly {total_days} working days (8h/day) or {total_weeks} working weeks (40h/week).
```

**How to fill in each field:**

- **Lines of code handled:** run `git diff --stat origin/main...HEAD` and add the insertions and deletions of the final totals line. Exclude `pnpm-lock.yaml`.
- **Branch duration:** the date of the first commit on the branch as the start, and today as the PR date.
- **Technologies involved:** every language, runtime, framework, library, cloud service, CI system and tool the diff touches, derived from the extensions of the changed files and from the imports. Do not list what the repository has but this PR did not touch.
- **Estimated human effort:** a single realistic estimate of how long one engineer would take to deliver the same result alone, without AI assistance, based on:
  - **Volume:** total lines handled, weighted by complexity, distinguishing repetitive code from code with dense logic.
  - **Breadth:** the number of distinct technologies involved, since each adds a learning curve and an integration cost.
  - **Scope indicators:** the units of design the change adds or reshapes — bounded contexts, MCP tools, routes, screens, stacks, commands, documents — plus the test coverage added.
  - Expressed in hours, for example `8h`; `< 1h` when very small.
- **Total estimated effort:** `{total_days}` = `{hours}` ÷ 8 and `{total_weeks}` = `{hours}` ÷ 40, rounded to one decimal place. An estimate of `< 1h` counts as `0.5h`, noted on the line.

### 6.4 Agent evaluation

```
## Agent evaluation

{the scorecard of the round run against staging (§8): the version it ran on, each case and its result}
{or: no round ran for this release, and the merge is the author's decision}
```

Only on the pull request of a release. Like the staging validation, it informs the merge and never blocks it.

## 7. A blocked merge

**If a merge is blocked, stop and report.** The protection of `main` is not worked around, even with administrative rights to do so: the ruleset and the branch protection are the real layer of guarantee, and going around them silently defeats the reason they exist. Report what blocked it, and let the owner decide.

## 8. Tests and review

**A green suite is necessary, not sufficient.** Before a change is called done it is exercised the way a person would use it: a screen is opened and used, on a computer and on a phone; a tool is called from a real client; a command is run against a real environment. What was exercised is written in the PR's *Staging validation*.

**What CI checks.** The workflow *CI* runs on every pull request and every push to a `release/` branch, and its job *Quality* is the required status check of `main`. It runs, in order: `pnpm quality` (the checks of the documents, the version and the pins of the workflows' actions, in `scripts/quality.mjs`) and their tests, `pnpm lint`, `pnpm format`, `pnpm typecheck`, `pnpm depcruise` (the dependency rules of [`ARCHITECTURE.md` §3](ARCHITECTURE.md#3-invariants-and-their-mechanisms)), every unit suite, and the build of the frontend, which fails when the entry the browser loads before any screen outgrows the budget in `memorysmithapp-frontend/entry-budget.json`.

**The actions a workflow runs are pinned.** Every action of `.github/` taken from another repository names the full 40-character commit of its release, the release in a comment (`uses: actions/checkout@<sha> # v7.0.1`), so a tag moved upstream changes nothing that runs here; `pnpm quality` refuses any other form, and Dependabot proposes the commit of each new release as a pull request (`.github/dependabot.yml`), which takes the path of any change to the CI that checks the repository ([§3](#3-branches)).

**Delivering is the owner's decision.** Nothing that delivers to an environment runs without the owner's go-ahead in the session: the workflow *Staging*, a manual run of *Production* or of *Production maintenance*, and `deliver`, `install-account` and `destroy-installation` against any installation, somebody else's included, except `install-account --check` and `destroy-installation --preview`, which change nothing. A go-ahead to implement is not one to deliver, a go-ahead to deliver one change does not carry to the next, and the owner may be holding an environment for a reason of their own, such as a release of another repository that has to go with it. Pushing a branch, which runs CI, needs none, and the merge to `main` that starts *Production* is the maintainer's ([§10](#10-release)).

**What staging adds.** The workflow *Staging* delivers a branch to staging and closes with the smoke; on request it also runs the adapter tests against the real services and the functional suite, a browser driving the deployed product. A defect found there becomes a case of the suite before it is fixed.

**The agent evaluation.** Before the pull request of a release is merged, a round of the agent evaluation (`pnpm tools agent-eval`, in `tools/agent-eval/`) runs against staging, and its scorecard is posted in the pull request of the release ([§6.4](#64-agent-evaluation)). Like the staging validation, it informs the merge and never blocks it. A case changes only in a commit of its own, never inside the round that reads it.

**A maintainer reviews and merges** every pull request to `main`, and the merge is the review: no approval is required, and no review is requested by a file, since who may merge is the branch protection's ([§1](#1-the-life-cycle-of-a-change)). A contributor's cycle reaches `main` only by a maintainer's merge.

## 9. Versioning

**The version lives in the `version` field of the root `package.json`.** Every other `package.json` of the monorepo carries the same version, because the three projects are deployed together and the tools are released with them; `release-checks` refuses a merge where one disagrees. No document repeats it; `CHANGELOG.md` records the versions that were cut.

| Kind of change | Bump |
|---|---|
| A break in an MCP tool or API contract, a destructive key or schema migration | Major |
| A new MCP tool, a new visible feature, a new service, a new route | Minor |
| A defect fix, a configuration adjustment, a refactor with no external impact | Patch |

**While the version is `0.x`, a contract break enters as a minor bump**, recorded under `Changed` or `Removed`. From `1.0.0` on the table holds without exception, because by then somebody is integrated on the other side.

**`CHANGELOG.md` follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).** Every entry is born under `[Unreleased]`, in the commit of the change, in one of the categories `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`, referencing its issue; the fix of a security finding goes under `Security` and references none ([§2.1](#21-security-findings)). It is written from the side of the person and the agent using the product, never of the implementation.

**A change that alters nothing deployed does not cut a version.** Documentation and repository governance are the typical case: it waits in `[Unreleased]` and goes out inside the next cycle, dated by the cut.

**The cut takes the whole `[Unreleased]`, and the accumulation decides the number.** No subset is picked, because the compare range in the foot of `CHANGELOG.md` covers every commit between two tags. The bump is the **largest that any accumulated entry requires**, not what the last change would require on its own.

## 10. Release

**Nobody tags by hand.** The tag and the GitHub Release are written by `publish-release`, after production serves the version, on the merged commit, with the notes of that version's section of `CHANGELOG.md`.

1. On the branch `release/vX.Y.Z`, in **one commit** `chore(release): bump version to vX.Y.Z`: set `version` in every `package.json` of the monorepo to `X.Y.Z`; in `CHANGELOG.md`, rename `[Unreleased]` to `[X.Y.Z] - YYYY-MM-DD` with the date of the cut, open a fresh empty `[Unreleased]` above it, and update the compare links in the foot.
2. Push the branch and open the single pull request of the cycle ([§6](#6-pull-request)).
3. A maintainer reviews and merges it. The bump never reaches `main` by a direct push.
4. A merge to `main` that touches `memorysmithapp-backend/`, `memorysmithapp-frontend/`, `memorysmithapp-infra/` or the workspace files starts the workflow *Production*, which runs, in order, stopping at the first that fails:
   1. `release-checks`: a version that disagrees anywhere, that has no dated section with notes, or whose tag already exists on another commit stops here;
   2. the checks of CI again, on the merged commit;
   3. `deliver --environment production`, which builds, deploys in the order the environment imposes and closes with the smoke; a version with a step due before its deploy stops here until the step is done and a manual run names the version under *acknowledge* ([§4.1](#41-when-a-commit-touches-each-document));
   4. `publish-release`: the annotated tag `vX.Y.Z` on the merged commit and the GitHub Release, with the notes of the version and its *Upgrading* steps, refusing a tag that already points at another commit, because a version names one commit; then it closes the milestone `vX.Y.Z`. A milestone that still holds an open issue or pull request stays open, and the run summary names each one, without failing the release; a version with no milestone is not an error.

A merge that touches nothing deployed starts nothing. A run that failed for a cause other than the code is run again from the Actions tab. A merge delivers with alarms, dashboards and tracing off; a manual run of *Production* delivers the released commit again with the ones chosen, and the next merge turns them off ([ADR-021](ARCHITECTURE.md#adr-021-what-costs-money-in-observability-is-a-choice-of-the-delivery-off-by-default)).

When a cycle is cut, every issue delivered in it is closed already ([§5](#5-when-an-issue-closes)), and the ones left behind move to the milestone of the next version: an accepted issue nobody reassessed is a silent promise.

## 11. Rollback

A released version that turns out wrong is **never undone by moving or deleting its tag**, and production is never deployed by hand from a workstation.

Production returns to the previous behaviour through a **new patch version**: the fix, or the revert of the offending commits, enters `[Unreleased]` under `Fixed` on the `release/vX.Y.Z` of that patch version, committed there or brought there from a `fix/` branch ([§3](#3-branches)), is cut, and is delivered by the flow of [§10](#10-release). `release-checks` refuses to deliver a version that is tagged already on another commit, so a revert merged without a bump stops before production. Data written meanwhile stays: a migration is never reversed by a rollback, which is why a destructive key or schema migration is a major bump ([§9](#9-versioning)).

**A fix of a released version while a cycle is open** becomes a patch version of its own when the released version is wrong in a way a person meets before the open cycle is cut; otherwise it enters the open cycle under `Fixed`. The criterion is the owner's, and the go-ahead says which. The patch is the `release/vX.Y.Z` of that patch version, created from `main`; once it is merged, the open cycle's branch brings `main` in ([§3](#3-branches)), so that its manifests and `CHANGELOG.md` keep the released patch.

## 12. Done criteria

An issue's work is done when, on the branch of the cycle ([§5](#5-when-an-issue-closes)):

- every point of its "Done when" holds, exercised the way a person would use it ([§8](#8-tests-and-review));
- the documents it touches and its `CHANGELOG.md` entry are in the same commit as the change ([§4](#4-commits));
- the commit is pushed and the checks of the branch are green;
- the issue, in its milestone, is closed as `completed`, with a comment naming the commit ([§5](#5-when-an-issue-closes)).

The version is done when its pull request is merged, production serves it, and its tag and Release exist.
