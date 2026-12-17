# Architecture

How MemorySmith is built, and why. It says what the system is made of, what enforces each invariant of [`AGENTS.md` §5](../AGENTS.md#5-invariants), what it integrates with, how it is operated, and the decisions behind it. What the product does and under which rule is in [`PRD.md`](PRD.md); how a change reaches production is in [`SDLC.md`](SDLC.md).

Every statement here was checked against the code; where a guarantee does not fully hold, the gap is named with its issue.

## 1. Overview

MemorySmith is three projects in one pnpm monorepo, with the tools that operate and evaluate them, deployed together to one AWS account in `us-east-1`, as two environments: production on `memorysmith.app` and staging on `stg.memorysmith.app`.

```
 person ── memorysmith.app (SPA, CloudFront) ──► api.<zone> ── CoreApi Lambda (modular monolith)
                                                                 │  access · knowledge · discovery reads · audit reads · portability
 agent ─── mcp.<zone>/mcp ── AgentFunction ── HTTPS + bearer ───┘
            (MCP server + CIMD proxy in front of Cognito, auth.<zone>)

 CoreApi ── TransactWriteItems (item + EVENT# outbox) ──► DynamoDB stream ── relay ──► EventBridge mv-events
                                                                                         ├─► AuditConsumer      → mv-audit (append-only)
                                                                                         ├─► mv-discovery queue → DiscoveryProjector → mv-discovery
                                                                                         └─► mv-purge queue     → ContentPurge
 blobs: S3 content bucket  s/{subscription}/c/{contentId}.md · s/{subscription}/f/{contentId}
        served on uploads.<zone> (parts) and files.<zone> (kept files, exports)
 queues: mv-transfer → TransferWorker (export, import, finish of an upload) · mv-print → PrintRenderer (Chromium, PDF and previews)
```

**Six bounded contexts**, each a package under `memorysmithapp-backend/services/`:

| Context | Owns |
|---|---|
| `access` | Subscriptions and their status, members, roles, per-notebook ceilings, shares, connector bindings, the Cognito triggers and the authentication of a request |
| `knowledge` | The core domain: notebooks, folders and their order, Guidance, Templates, notes, kept files; the outbox relay, the counters and the purge |
| `discovery` | Projections of the knowledge events: the link graph, pending links, aliases, facets and the text search. It owns no source data |
| `audit` | The append-only trail of every event, and the history reads |
| `agent` | The remote MCP server, the OAuth resource server and the CIMD proxy |
| `portability` | Export and import of a notebook, transfers, uploads in parts, prints and previews, notebook models and their history |

Every context except `agent` runs inside one Lambda, *CoreApi*, composed in `memorysmithapp-backend/apps/core-monolith/src/composition-root.ts`; the other entry points of that app (`*.handler.ts`) are the relays, the purge, the transfer worker, the print renderer, the link reprojection and the public route of the community catalog. `agent` is deployed on its own and calls `api.<zone>` over HTTPS with the user's bearer token, as any client does ([ADR-005](#adr-005-a-modular-monolith-with-the-audit-consumer-and-the-agent-apart)).

Contexts never import each other. A write and its event commit in one DynamoDB transaction, a relay on the table's stream publishes the event, and every consumer is idempotent ([ADR-006](#adr-006-a-transactional-outbox-drained-by-dynamodb-streams)). The event types and their envelope are Zod schemas in `memorysmithapp-backend/packages/contracts/src/events.ts`.

**Inside a context** the code is hexagonal: `src/domain/` holds aggregates and ports, `src/application/` the use cases, `src/adapters/` the inbound (HTTP routes, handlers) and outbound (DynamoDB, S3, Cognito, in-memory) implementations, and `src/main/` the wiring where a context has its own entry point. `agent` is shaped by its protocol instead: `src/mcp/` holds the tools and skills, beside the OAuth and CIMD modules.

### 1.1 Engineering principles

Code comments cite them by code.

- **PE1** The domain does not know AWS: no SDK import in `domain/` or `application/` ([INV-03](#inv-03-the-domain-does-not-import-the-aws-sdk)).
- **PE2** The subscription is a type, not a convention ([INV-01](#inv-01-every-key-starts-with-the-subscription)).
- **PE3** The S3 key is entirely opaque ([INV-04](#inv-04-the-s3-key-is-opaque)).
- **PE4** The past is immutable, and what is deleted is destroyed, by IAM, with one purge principal ([INV-06](#inv-06-the-audit-trail-is-append-only), [INV-08](#inv-08-deleting-is-definitive-and-invalidity-is-inherited)).
- **PE5** Discovery is derived: every projection is rebuildable from the notes.
- **PE6** No anonymous mutation ([INV-07](#inv-07-every-mutation-takes-an-authorship)).
- **PE7** An AWS error never reaches the domain: adapters translate it into a typed `DomainError`.
- **PE8** The hot path has no single point of contention ([INV-10](#inv-10-a-note-transaction-never-writes-the-notebook-meta)).

## 2. Layout

```
memorysmithapp/
├── AGENTS.md                      how an agent works in this repository
├── .claude/CLAUDE.md              only imports AGENTS.md (INV-15)
├── README.md, CHANGELOG.md, LICENSE
├── docs/                          PRD.md, ARCHITECTURE.md, SDLC.md
├── scripts/                       quality.mjs: the checks of the documents and the version
├── .github/workflows/             CI, Production, Staging, Production maintenance
├── .dependency-cruiser.cjs        the dependency rules (INV-03, and the direction between projects)
├── memorysmithapp-backend/
│   ├── apps/core-monolith/        the composition root and every Lambda entry point but the agent's
│   ├── packages/kernel/           primitives: ids, SubscriptionContext, Authorship, Role, Position, errors
│   ├── packages/contracts/        Zod schemas of the events and the API DTOs, and the notation derived
│   │                              from @memorysmithapp/markdown-spec; the one backend package the
│   │                              frontend imports
│   ├── packages/observability/    one JSON log line per operation, with a correlation id
│   └── services/                  access, knowledge, discovery, audit, agent, portability
├── memorysmithapp-frontend/
│   └── src/                       app/ (router, layout), features/ (one folder per screen), shared/
│                                  (api client, components, config), i18n/ (en_US, pt_BR)
├── memorysmithapp-infra/
│   ├── bin/app.ts, config/, cdk.json   the CDK app and the two environments
│   ├── upgrades.json              what a delivery crossing a version has to do, per version
│   ├── installation/              what an environment is and how it is named, and the variables of
│   │                              another installation; read by the app and by the commands
│   ├── stacks/, constructs/       every resource of the three projects
│   ├── commands/                  install-account, deliver, smoke, release, destroy-staging, DNS and
│   │                              e-mail readiness, cost tags, the e-mail lockup
│   └── test/                      synth assertions and the tests of the commands
└── tools/                         `pnpm tools`: what operates and evaluates the product from outside
    ├── cli.ts, cli/               the grouped commands and their help
    ├── commands/                  onboard, and the product-data maintenance jobs
    ├── functional/                Playwright suites against staging: api, mcp, connector, web, journeys
    ├── agent-eval/                the blind evaluation of agents writing through the connector
    └── test/                      the tests of the tools
```

**The direction between the projects is single, and `.dependency-cruiser.cjs` checks it in CI:** `memorysmithapp-infra` references the artifacts of the other two; `memorysmithapp-backend` knows nothing of either; `tools` reaches the product through its surfaces, imports only `@memorysmithapp/contracts`, reads the environments in `memorysmithapp-infra/cdk.json`, or the `.env.<environment>` of an installation, as data and runs an entrypoint of the core as a process, by its path, and nothing imports it; `memorysmithapp-frontend` imports `@memorysmithapp/contracts` and calls the API at runtime. Infrastructure code never lives in the backend, and a stack is never defined inside a service. A file goes where what it *is* belongs, not what it is *for*: a construct for the audit table is in `memorysmithapp-infra/constructs/`.

Deployed names keep the identifier `memorysmith`: stacks are `Memorysmith{Production|Staging}{Name}` and physical resources `{name}-{environment}`, such as `mv-knowledge-production`.

## 3. Invariants and their mechanisms

Breaking one of these is not a defect to fix later; it is a rewrite. When a task seems to require it, stop and raise the question. `AGENTS.md` §5 lists them one line each.

### INV-01 Every key starts with the subscription

Every DynamoDB key starts with `S#{subscriptionId}` and every S3 key with `s/{subscriptionId}/`. Repositories take a `SubscriptionContext` in their constructor, and the key builders (`services/knowledge/src/adapters/outbound/dynamodb/keys.ts`) accept only a `SubscriptionId`. On S3, IAM backs it: the API and the workers are granted only `s/*/…` prefixes (`memorysmithapp-infra/stacks/api.stack.ts`). There is no IAM condition on DynamoDB keys; the type is the mechanism.

The only keys outside a subscription are the **links of a person** (`USER#{user}` with `SUB#{subscription}` and `SHARED#{notebook}`, in `mv-access`), the **platform queue** (`GSI2PK = PLATFORM#{status}`) and the **community catalog** in `mv-portability`: an entry per published model under `PK = CATALOG`, and the reports the operator once read, under `PK = CATALOG#REPORTS`, read by nothing since #439 (`services/portability/src/adapters/catalog.ts`, [ADR-022](#adr-022-the-community-catalog-reads-the-authors-subscription-through-its-entry)). There is no fourth. A share its grantee accepted is the one door through the boundary: `SubscriptionContext.fromAcceptedShare`. Both items of a share carry its profile and an increase waiting for acceptance, and the core reads them on every request that goes through it, uncached, so a reduction or a revocation applies from the grantee's next request; the request carries the share bound to its notebook, never as a role. A file a grantee sends in parts is assembled in the grantee's own subscription, counted there in transit, and the owner's file store adopts it into the owner's: it accepts an upload key of the person writing through the share, and of nobody else (`S3FileStore`).

### INV-02 The subscription comes from the token, never from the request

`SubscriptionContext` has a private constructor and is built from the token claims (`fromClaims`) or from a stored accepted share (`packages/kernel/src/subscription-context.ts`). The claim `subscription_id` is written by the Cognito pre-token generation trigger from the user's default link, and read only in `authenticate` (`services/access/src/adapters/inbound/http/authentication.ts`); handlers receive it as `request.subscription`. Workers take it from the event envelope the core wrote.

A share opens the owner's subscription in two places only, both in `apps/core-monolith/src/shares.ts`, each from the share stored under the person of the token: `openShared` on the path of a notebook, which a model reader's share never opens, and `modelSourcesOf`, which reads the model of a shared notebook and its versions in the owner's subscription while the notebook created from one is written in the caller's own.

One route resolves a subscription with no token at all, and only read-only: the public route of the community catalog (`GET /public/catalog…`, `apps/core-monolith/src/catalog.handler.ts`) takes a public identifier from the path, reads the catalog entry it names, and reads in the subscription that entry names its status and the model notebook the entry names, as it stands, with the trail of it, and nothing else; its function is granted exactly that by IAM ([ADR-028](#adr-028-a-notebook-model-is-read-where-it-is-and-keeps-no-copy-of-itself)). A notebook created from a published model is written in the subscription of the caller's token.

A write of the connector names its Work session in a header, `x-memorysmith-work-session`, and never a subscription: the core looks the session up in the subscription of the token, and a session that is not the person's own and open answers `404` ([ADR-033](#adr-033-a-work-session-is-a-plan-the-core-checks-every-connector-write-against)). The agent profile beside it, `x-memorysmith-agent-profile`, is recorded only as an intent of that session declared it ([ADR-034](#adr-034-an-agent-profile-is-a-content-slot-of-the-notebook-and-an-intent-works-as-one)).

Two routes read a subscription id from the request, and neither acts in it on the request's word: switching the default subscription checks the id against the caller's own links, and the platform routes are for a platform administrator only.

### INV-03 The domain does not import the AWS SDK

`domain/` and `application/` import only themselves, the kernel and the Node standard library, without exception, "just to get a type" included. The rules `domain-imports-only-kernel` and `application-imports-domain-and-kernel` of `.dependency-cruiser.cjs` fail CI otherwise. The same file holds the other dependency rules: no import between services, the backend never imports the infrastructure, the frontend imports only the contracts of the backend, the kernel imports nothing of ours, no cycle.

### INV-04 The S3 key is opaque

A note, a Guidance or a Template is stored at `s/{subscriptionId}/c/{contentId}.md`, and a kept file at `s/{subscriptionId}/f/{contentId}` (`S3ContentStore.ts`, `S3FileStore.ts`). A kept export is an archive at `s/{subscriptionId}/exports/{id}.notebook`; while an import keeps a file of one, its entry is staged at `s/{subscriptionId}/uploads/{upload}/entries/{n}` and destroyed by revision once kept or refused ([ADR-030](#adr-030-a-notebook-is-one-zip-streamed-each-file-an-entry-of-its-own)). The versions notebook models kept before #431 were archives at `s/{subscriptionId}/models/{id}.notebook`, deleted with their model notebook and by the job `forget-model-versions`. The key holds no notebook, folder, name or role, and the object metadata only immutable facts. Renaming, moving and reordering write DynamoDB only and never a byte to S3 ([ADR-002](#adr-002-the-s3-key-is-opaque-and-never-shared)).

### INV-05 The backend reads only the notation the specification declares

The backend never interprets what a note means: frontmatter and convention belong to the Guidance and the Template. It reads the notation `@memorysmithapp/markdown-spec` declares, and only in these places:

- **Discovery**, which extracts links (`LinkExtractor`), facets (`FacetExtractor`) and aliases (`Aliases`), and keeps a text portrait of each note for search (`application/projections.ts`);
- **`tableReferences`** in the kernel, which reads the `table` key of a `table` block and nothing else of it (§5.9), so a table can say which notes show it; a reference is kept beside the graph, in `TREF#{noteId}`, and is never a link edge: the web graph draws it as an edge from what the table's uses answer (RN-DSC-069);
- **`noteName`** in the kernel, which reads one key of the frontmatter, `name`, to name a note (RN-KNW-035), called by Knowledge and by the import;
- **`parameterReferences`** in the kernel, which reads the parameter references of a model (§7.14) and where each stands, and never what a parameter is; Discovery asks it which wikilinks name no note yet and which attributes are not given, and the creation of a notebook from a model asks it where each value goes. It reads code where `codeRanges`, also in the kernel, says code is, the one function `LinkExtractor` uses too;
- **the notices of the connector**, which hand an agent the renderer's own `diagnose` of what it wrote and decide nothing (`services/agent/src/mcp/notices.ts`, RN-AGT-052).

The extractors and the reader of parameters pass the conformance suite of the published specification on every build (`services/discovery/test/notation-conformance.test.ts`).

### INV-06 The audit trail is append-only

No path alters an entry of `mv-audit`, and exactly one principal removes one: the purge worker, as part of a deletion. Every role that touches the table carries an explicit `Deny` on `UpdateItem` and `DeleteItem`, and every role that appends one on `BatchWriteItem` too, since a batch deletes as readily as it puts: an appender writes each entry with a `PutItem` conditioned on no entry being there. `grantTrailPurge` is the one grant that allows `DeleteItem` and `BatchWriteItem`, and only the purge holds it (`memorysmithapp-infra/constructs/subscription-table.ts`, [ADR-004](#adr-004-the-audit-trail-is-append-only-by-iam)). The GitHub delivery role of staging, which runs the adapter tests and the maintenance jobs, carries the same explicit `Deny` on `mv-audit-staging`, `BatchWriteItem` included, and the role of production reaches no table. `test/transfer-permissions.test.ts` asserts it over the *Api* and *Projections* stacks, and `test/github-delivery.test.ts` over the two delivery roles.

### INV-07 Every mutation takes an Authorship

`Authorship` (the person, the agent they wrote through or none, the instant, and the Work session an agent's write was made in or none) has a private constructor (`packages/kernel/src/authorship.ts`), and every method that changes an aggregate — Notebook, Note, Guidance, Template, Subscription, Share, NotebookFile — takes one. Publishing a model notebook to the community catalog and withdrawing it take one too, and tell it as `ModelPublished` and `ModelWithdrawn` through the outbox of the notebook (`DynamoNotebookOutbox`, joined to Portability in the composition root), so the trail records them as any other event. There is no anonymous mutation. The preferences of a person about themselves (locale, picture, the welcome seen, the default subscription, a share marked as seen) are not domain mutations and carry none.

### INV-08 Deleting is definitive and invalidity is inherited

Deleting writes once, on the unit deleted: the mark on a note, `deletedAt` on a notebook's `META`, the tree for a folder. Everything under it is invalid in the same instant, because every read checks reachability against the tree. A queue-fed purge (`mv-purge`, `services/knowledge/src/adapters/inbound/content-purge.ts`) then destroys the content, the items and the projections, through a port of its own. Nothing restores. Exactly one principal may destroy a revision, the purge: only it holds `s3:DeleteObjectVersion` over the content bucket ([ADR-007](#adr-007-delete-is-one-mark-invalidity-is-inherited-a-purge-destroys)). The GitHub delivery role of staging holds it only under `s/0000000000*`, the subscriptions of time zero the adapter cases mint so the case of the purge can destroy what it wrote, and no real subscription carries; `test/github-delivery.test.ts` asserts it.

### INV-09 What the requester may not see answers 404

A refusal answers `404` unless it reveals nothing, because a `403` confirms that the thing exists: `httpStatusFor` maps `forbidden()` to 404 and only `forbiddenVisible()` to 403 (`packages/kernel/src/errors.ts`). `forbiddenVisible` is used only where the requester already sees what refuses them: a write or an administration on a notebook they can read, a notebook created without the role to create one, a member operation reserved to the owner, a suspended subscription.

### INV-10 A note transaction never writes the notebook META

A note's `TransactWriteItems` holds the `NOTE` item under its version lock, its outbox event and, when a name moves, the name guard; never the notebook `META`, never even a `ConditionCheck` on a `FOLDER` (`DynamoNoteRepository.ts`). The context a note write declares it read (RN-KNW-061) is compared outside that transaction, against the `META` already loaded to authorize the write and the `GUIDANCE` and `FTPL#` items read for it, and what it found is an attribute of the `NOTE` item (`contextRead`, `contextStale`): a notice, never a condition of the write. Counters are kept by the relay, outside the transaction, and so is when a note of the notebook last changed: a conditional update of the `FSTAT` item that never moves the date back, read as the later of it and the `META` date (`Notebook.lastChangedAt`) ([ADR-003](#adr-003-no-note-transaction-includes-an-item-another-one-includes), [ADR-010](#adr-010-counters-and-storage-usage-are-kept-by-the-relay)).

### INV-11 The subscription identifier is perpetual

A status transition changes the subscription's `META` and its place in the platform queue, and nothing else: no consumer of a subscription event moves, rekeys or deletes data. The status governs access (`ResolveRequestContext`), never address.

One exception, in staging alone: `cleanup-staging` removes a subscription the functional suite made (its owner an `@example.com` account) once that owner is gone and it holds no notebook, deleting its items from every table but the trail (#436). The job refuses every environment but staging by name, so no subscription of production is ever removed.

### INV-12 A platform administrator session carries no subscription

The platform routes are reserved to the Cognito group `platform-admin` (`requirePlatformAdmin`), and a token without the claim `subscription_id` yields no `SubscriptionContext`, so no Knowledge repository can be constructed under it. An operator account holds no link to a subscription: `onboard` gives the first account of a pool the group and nothing else, and the pre-token generation trigger never adds `subscription_id` to a member of the group, whatever links it holds, so the group can only take the claim away (`test/pre-token-generation.test.ts` of Access).

### INV-13 The per-notebook ceiling only lowers a role

The effective role is the owner's when the requester owns the subscription, and otherwise `Role.min(subscription role, notebook ceiling)`; a notebook with no ceiling for a member limits nothing (`services/knowledge/src/domain/access/AuthorizationPolicy.ts`, `packages/kernel/src/role.ts`). Every Knowledge use case authorizes one action, pinned by a test per use case: `read`, `write-content` (notes, their order and moves, the numbers a folder issues, kept files), `maintain` (folders, Guidance, Templates) or `administer`. A member holds both writing actions or neither, by role; a share from another subscription reaches the notebook with the VIEWER role and a `share` bound to that one notebook, whose profile decides the actions, so a share never reads as a role and reaches no other notebook of its owner, which answers `404`.

### INV-14 The version has one home

The `version` field of the root `package.json`. `release-checks` refuses a merge where another manifest disagrees, where `CHANGELOG.md` has no dated section with notes for it, or whose tag exists on another commit, a tag on the very commit being the release delivered again (`memorysmithapp-infra/commands/lib/release.ts`); `scripts/quality.mjs` checks the version against the changelog and every manifest of the workspace on every pull request.

### INV-15 CLAUDE.md is only the import

`.claude/CLAUDE.md` is exactly `@../AGENTS.md`, and no `CLAUDE.md` sits at the root. An import resolves from the file that holds it, so `@AGENTS.md` there would load nothing, silently. Check 3 of `scripts/quality.mjs` holds it.

### INV-16 main changes only through a pull request

Two settings of the repository on GitHub, the ruleset saying *how* a change reaches `main` and the branch protection saying *who* merges it ([ADR-029](#adr-029-who-merges-to-main-is-the-branch-protections)).

The ruleset `main` (id `23204283`) forbids deletion and force pushes, and requires a pull request, with 0 approvals and no code owner review, and the status check *Quality* of the workflow *CI*. It has no bypass actors, so nobody can go around it, administrators included.

The branch protection of `main` restricts who can push to it to the organization's team `maintainers`, which has write on the repository; GitHub applies that restriction to merging a pull request too, so the merge of anyone outside the team is refused. `enforce_admins` is on, and it requires no review and no status check of its own: those are the ruleset's. For a member of the team a merge is a permission, not a bypass. The team `contributors` keeps write, and with it branches, pull requests, the workflow *Staging* (`workflow_dispatch` needs write) and merges into a `release/vX.Y.Z`. Both are applied by hand, with the owner's go-ahead: this repository has no script that sets them.

### INV-17 Only publish-release writes a tag

The tag `vX.Y.Z` is written by `publish-release`, the last job of the workflow *Production*, after production serves the version, on the merged commit; it refuses a tag that already names another commit (`memorysmithapp-infra/commands/publish-release.ts`).

### INV-18 The documents keep their form

`scripts/quality.mjs` fails a pull request on a `CHANGELOG.md` outside the Keep a Changelog format, a relative link or anchor that does not resolve, or a version footer in a document.

## 4. Integrations

- **AWS**, an account per environment in one organization (#674), `us-east-1`: Lambda (Node.js 24), API Gateway HTTP APIs, CloudFront, S3, DynamoDB with streams, EventBridge, SQS, Step Functions, Cognito with managed login, SES, ACM, Route 53, Secrets Manager, CloudWatch, SNS, Budgets, IAM with GitHub OIDC.
- **Route 53:** the zone `memorysmith.app` delegates `stg` to the zone `stg.memorysmith.app`, and `www` to the zone `www.memorysmith.app` of the account of the organization's website, `memorysmithapp-site` (#681); the zone `stg.memorysmith.app` delegates `chat` to the zone `chat.stg.memorysmith.app` of the account of the chat's staging, `memorysmithapp-chat` (#683). Each zone of the product was created by hand, in the account of its environment, and is referenced by id in `memorysmithapp-infra/cdk.json`. Each environment serves `<zone>`, `api.`, `mcp.`, `auth.`, `uploads.` and `files.`; `www.memorysmith.app` belongs to the website, which writes its records in its own zone.
- **E-mail:** Cognito sends through SES from `no-reply@<zone>`, in the account's language (the *CustomMessage* trigger).
- **MCP clients:** Claude, ChatGPT and Gemini register through CIMD ([ADR-009](#adr-009-a-cimd-proxy-in-front-of-cognito-binding-each-token-to-its-connector)); Gemini's document is one Google hosts at `accountlinking.google.com`, and its way back goes to `oauth-redirect.googleusercontent.com` (#685). Muse publishes no document and asks the person for a Client ID: the agent serves its document at `/clients/muse-ai.json` of its own host, from `services/agent/src/hosted-clients.ts`, and `/authorize` validates a document it serves without fetching it back, the redirect URI checked as for any other (RN-AGT-087, #665). The MCP server is written by hand over JSON-RPC (`services/agent/src/mcp.ts`), without the MCP SDK. A tool answers in a text block, which every client reads; when the answer is one JSON object, `json()` in `services/agent/src/mcp/tools.ts` also returns it as `structuredContent`, because ChatGPT hands its model an empty object for a text block whose JSON carries a top-level `content`, the field of a note, a guidance and a template (#458). A tool answers JSON through `json()`, and a test sweeps the catalog for an object answer without it.
- **npm, the organisation's packages:** `@memorysmithapp/markdown-spec` (the specification as data and its conformance suite, read by the contracts) and `@memorysmithapp/markdown-renderer` (draws every note in the frontend; its `diagnose` produces the notices of the connector), both published from `memorysmithapp/memorysmithapp-markdown`. `pnpm-workspace.yaml` exempts `@memorysmithapp/*` from the minimum release age.
- **Chromium:** `@sparticuz/chromium` as a Lambda layer of the print renderer ([ADR-018](#adr-018-pdfs-and-previews-are-the-apps-own-page-opened-by-a-server-chromium)).
- **Paged.js:** lays the print page into A4 page boxes in the page itself, the ones the PDF is printed from (`features/note/paginate.ts`). The stylesheet keeps a block whole and a heading off the foot of a page; one overflow handler moves the breaks a stylesheet cannot place: a table's title or header never ends a page above its rows (#537), a caption never opens a page apart from its figure, table, listing or equation, the item going whole with it, or, when it is longer than a page, a code block's last lines or a table's last row, and a code block that fits on a page goes whole to the next one, a longer one cut between its lines with at least three on either side (#564, RN-KNW-097). Paged.js finds where a page resumes inside a block by looking its text up among the block's own and skips blank runs of text, which in highlighted code are newlines and indentation; so the copy it lays has each line of a code block in an element of its own, and on paper a code block wraps and never scrolls, since the browser never cuts a box that scrolls.
- **GitHub Actions:** CI, delivery and release ([§5](#5-operation)).
- **GitHub security advisories:** the repository's draft private Security Advisories, where a security finding is registered ([`SDLC.md` §2.1](SDLC.md#21-security-findings)), and its private vulnerability reporting, through which a report from outside opens one; the reporting is a setting of the repository, turned on by hand, and was *observed* on through the API on 2026-12-16 (#700). The organization's team `contributors` holds the organization role *Security manager* (*observed* the same day), so it reads every draft.
- **The `claude` CLI:** only the agent evaluation drives it.

**Stack:** TypeScript 5.7, React 19 with Vite 6, React Router 7, TanStack Query 5, i18next; Hono 4, Zod 4 and `jose` in the backend, the AWS SDK v3; AWS CDK 2; Vitest and Playwright; pnpm 11, and Node.js 24 in CI.

## 5. Operation

### 5.1 Environments

`memorysmithapp-infra/cdk.json` declares both, each in an account of its own (#679); `-c environment=` chooses which one a synthesis describes, and the CDK refuses any account but the one named. A person reaches each account through IAM Identity Center, with a profile named as the account.

| | production | staging |
|---|---|---|
| Zone | `memorysmith.app` | `stg.memorysmith.app` |
| Alarms, dashboards, X-Ray tracing | only when a delivery turns them on ([ADR-021](#adr-021-what-costs-money-in-observability-is-a-choice-of-the-delivery-off-by-default)) | the same |
| Data on deletion of a stack | retained | destroyed by `destroy-staging` |

Staging is disposable and is proved by its suites rather than watched, and the subjects of the messages its pool sends start with `[staging]`. Every stack carries the tags `app:project`, `app:environment`, `app:version` and `deploy:sha`; the first two are the cost allocation tags of the bill.

### 5.2 Delivery

`pnpm -C memorysmithapp-infra deliver --environment <name>` builds the SPA, synthesises, deploys *Network* and *Frontend*, waits for DNS and for the SES identity, deploys *Data*, *Identity*, *Api*, *Projections*, *Agent*, *FrontendRelease* and *Observability* in that order, and closes with `smoke`. `--alarms`, `--dashboards` and `--tracing` (or `ALARMS`, `DASHBOARDS`, `TRACING` set to `true`) turn on what costs money, which is otherwise off, and a delivery that does not ask for one removes it. It refuses production, which always holds the budget of its account, or a delivery with alarms, when `ALARM_EMAIL` is empty, and an account other than the environment's.

Before it builds, `deliver` reads the version the environment serves, the oldest `app:version` tag among its stacks, since a delivery that failed halfway left the first ones newer, and crosses every version after it up to the one it delivers, compared by their cores, so a prerelease of staging crosses the version it rehearses (#668). `memorysmithapp-infra/upgrades.json` declares, per version, the oldest version it may be delivered over (`floor`) and the `steps` it needs, each a maintenance job, a variable, a new run of `install-account` (listed only to an installation of somebody else, the project's own having none) or an action of a person, due `before` or `after` the deploy, with its reason. Below a floor the delivery is refused, naming the version to deliver first. Steps due before refuse it until they are done and the version delivered is acknowledged with `--acknowledge X.Y.Z` or `ACKNOWLEDGE`; naming the version, and not saying yes, keeps an acknowledgement left in a variable from covering a later one. Steps due after are listed once the stacks are deployed, before the smoke, since a smoke that fails leaves the stacks on the new version and the next delivery would cross nothing; on GitHub both lists also go to the summary of the run. A first delivery crosses nothing, and so does one of an older version. A delivery whose role cannot read its stacks is refused, because guessing would let it skip a step, which is why every delivery role may describe the stacks of its environment. An installation of somebody else is also compared with what it has deployed (`commands/lib/deployed.ts`): its identity provider, its mail relay and its community catalog are read through the lookup role `cdk bootstrap` created, which reads and writes nothing else, so no delivery role needs a new permission, and a delivery whose variables would remove one of them is refused unless they say the removal is meant, with `SIGN_IN=password`, `MAIL=ses` or `COMMUNITY=off`. A variable left out of a pipeline therefore never removes them in silence. A provider replaced by another goes through, with a warning when it keeps the `IDP_NAME` and changes issuer, since each person is linked to the provider by that name ([ADR-026](#adr-026-an-identity-of-the-organizations-provider-is-linked-to-the-account-of-its-e-mail)). `install-account` reports the same crossing for the checkout it runs from, and `release-notes` and `publish-release` write the steps of a version under *Upgrading* after its notes. `test/upgrades.test.ts` reads the file as the repository holds it, and `tools/test/maintenance.test.ts` checks that every job it names exists and runs in production.

Nobody delivers production from a workstation. The workflows ([`SDLC.md` §10](SDLC.md#10-release)):

| Workflow | Started by | Does |
|---|---|---|
| *CI* | a pull request, a push to `release/**` | the checks; no AWS |
| *Staging* | hand, on a branch; inputs: adapter tests, functional suite, a maintenance job, alarms, dashboards, tracing, the community, the version acknowledged | `deliver` to staging, then what was asked, and `cleanup-staging --apply` after the functional suite |
| *Production* | a merge to `main` touching what is deployed, with alarms, dashboards and tracing off and nothing acknowledged; or by hand, with inputs for each and the version acknowledged | `release-checks`, the checks, `deliver` to production, `publish-release`, which also closes the version's milestone |
| *Production maintenance* | hand; the job, and `report` or `apply` | `reproject-links`, `forget-model-versions` or `discard-file-requests` against production, each run in AWS under a role of its own; on a fork, against its installation |

They assume the roles `memorysmith-github-production` and `memorysmith-github-staging` through GitHub OIDC, trusted only for the matching GitHub environment, with no key stored. The repository variables `AWS_PRODUCTION_ROLE_ARN` and `AWS_STAGING_ROLE_ARN` name them, and the variable `ALARM_EMAIL` of each GitHub environment is where its alarms and the budget of its account write (production cannot be delivered without it; staging without it holds no budget and cannot be delivered with alarms): it is not in the repository because the repository is public.

### 5.3 Bringing an account up

Once per account of an environment, with the owner supervising each step:

1. Create the environment's hosted zone by hand in its account and put its id in `cdk.json`; for staging, put its name servers in the `stg` delegation of production in `cdk.json`, which the *Network* stack of production writes in the production zone.
2. In a new account, ask AWS for what a new account lacks: the quota of Lambda concurrent executions, 10 until raised, and SES production access, without which the pool sends only to verified addresses.
3. `cdk bootstrap` with the default qualifier.
4. `cdk deploy MemorysmithGithubDelivery -c environment=<name>`, with credentials of that account (`-c alarmEmail=<address>` for production): the account's OIDC provider and the delivery role of its environment.
5. On GitHub: the environment of the same name, its role variable, and its `ALARM_EMAIL`, which production requires.
6. The first delivery of the environment; for production, then confirm the subscription of the SNS topic `memorysmith-alarms-production` from the e-mail AWS sends.
7. `pnpm -C memorysmithapp-infra activate-cost-tags`, once, in the account that pays the bill: in an organization that is its management account, whose cost allocation tags hold for every account in it, and a member account is refused with that explanation.
8. `pnpm tools onboard --environment <name> --email … --name … --quota 500MB --status active`: the first account of a pool becomes its platform administrator, with no subscription; run it again for the account the product is used with, giving the administrator's credentials when it asks.

### 5.4 Commands

Credentials from the default AWS chain (`AWS_PROFILE`); each refuses an account other than the environment's.

What delivers and tears down the infrastructure runs from `memorysmithapp-infra` with `pnpm <command>`:

| Command | Does |
|---|---|
| `install-account --environment <name> [--check]` | Prepares an account for an [installation of somebody else](#56-another-installation) |
| `deliver --environment <name> [--acknowledge X.Y.Z]` | The delivery of [§5.2](#52-delivery) |
| `destroy-staging [--preview]` | Deletes the stacks of staging in reverse order and purges what they retained; leaves the zone and the delivery roles |
| `destroy-installation --environment <name> [--preview] [--bootstrap]` | Takes an [installation of somebody else](#56-another-installation) down: its stacks in reverse order, Edge and the delivery role included, then what they retained and the records that validated its certificates; leaves the zone, the managed key and, without `--bootstrap`, the bootstrap |

What operates and evaluates the product runs from the root with `pnpm tools <command>`, and `pnpm tools --help` lists it:

| Command | Does |
|---|---|
| `onboard` | Creates or hands over an account and its subscription, with its quota and status; the first account of a pool gets the platform and no subscription |
| `data cleanup-staging [--apply]` | Deletes the notebooks of functional-suite accounts that no longer exist, and of accounts older than 24 hours with the accounts themselves, and removes the empty suite subscriptions whose owner is gone; staging only, run after every staging run |
| `data recount-storage [--apply]` | Rebuilds the storage counters from what is kept |
| `data purge-deleted-files [--apply]` | Hands the purge every file deleted on its own that it never heard of |
| `data purge-unnamed-files [--older-than 24] [--apply]` | Hands the purge the bytes under `f/` that no file names and that are older than a keep in flight, by identifier and size, never reading them; it also aborts the multipart upload an export the worker never ended left open under `exports/`, and destroys the file entries an import staged under `uploads/…/entries/` and never deleted, past the same age, neither a revision of a note or a file (#483) |
| `data reproject-links [--apply] [--follow <arn>]` | Starts the Step Functions run that rebuilds the link graph, 20 notebooks at once, and follows it; exit 2 when an edge would be lost ([ADR-017](#adr-017-the-link-graph-is-rebuilt-by-a-step-functions-run-through-the-products-own-write-path)) |
| `data migrate-slots [--apply]` | Rebuilds the Guidance and the Templates written before they had a life of their own |
| `data forget-model-versions [--apply]` | Invokes the function `mv-forget-model-versions`, which deletes the versions notebook models kept before they were read as they stand, as their owner deleting them would, says the catalog entries again without them, and answers what it found and deleted ([ADR-028](#adr-028-a-notebook-model-is-read-where-it-is-and-keeps-no-copy-of-itself)) |
| `data discard-file-requests [--apply]` | Invokes the function `mv-forget-model-versions` with `job: "discard-file-requests"`, which discards the file requests and the inline uploads left open when `request_file` and the inline transport were retired: the records, the parts by their revision and the room they reserved (#469, #468) |
| `report costs [--month YYYY-MM] [--months N]` | Reads Cost Explorer for the account of the credentials, by `app:environment`, by `app:project` (the site on a line of its own) and by service, and divides what production and the untagged share cost by the accounts of the environment and by those that wrote or refreshed a connector in the month; it says how many requests it made, at US$ 0.01 each |
| `report subscriptions` | One row per account of the pool: whether its temporary password was replaced, its last change, its last activity (the latest authored event of the trail or connector refresh, since reads are not recorded), its writes and the clients they came through, its subscription, and how many notebooks it owns and was shared; it reads the keys of the notebooks and never a name, a payload or a note |
| `functional` | The Playwright suites against staging; never production |
| `agent-eval` | A round of the agent evaluation against staging; never production |

Without `--apply`, a maintenance job only reports. The reports write nothing, anywhere: every AWS call they make reads (`tools/test/reports.test.ts`).

### 5.5 Observability

Every function writes one JSON line per operation, with identifiers only and never a name, a path or a body (the line of `GET /access/session`, which every load of the web app makes, also names the browser as a family, `chrome-android` or `embedded-ios`, and never its user agent), and one correlation id follows a call from the connector through the core, the relay, the projector and the trail (`packages/observability`). Both HTTP APIs keep access logs. Every log group the stacks declare keeps a month.

When a delivery turns tracing on, every function is traced through X-Ray (`ServiceLambda` sets active tracing; otherwise it disables it and `POWERTOOLS_TRACE_ENABLED`), at the rate Lambda samples and no function can change: one request a second and 5% of the rest. Each operation opens a subsegment of its own, annotated with the identifiers of its line and its business flow (`flow`, `operation`, `outcome`, `correlationId`, `subscriptionId`, `channel`, `agentClient`), and the Tracer captures HTTPS and `fetch`, so the calls to AWS show under it. The trace breaks in two places, and the correlation id links across both: at the HTTP API between the connector and the core, which opens no trace of its own, and at the DynamoDB streams the relays read, which carry none. A search by `annotation.correlationId` returns the whole story of one call.

The *Observability* stack holds no state and is deployed last: it finds the functions, queues and HTTP APIs the other stacks declared in their construct trees. Those stacks export every value a dashboard reads whether the dashboards are drawn or not, so a delivery that turns them off never deletes an export the *Observability* stack still imports. When a delivery turns them on, in either environment, it draws three dashboards, `memorysmith-usage`, `memorysmith-flows` and `memorysmith-health`, which read people from the operation lines through Logs Insights (`count_distinct(userId)`), so no metric is ever kept per person or per subscription. The one trend that has to outlive the month of logs is counted once a day, in both environments, by `ActivePeople` (`apps/core-monolith/src/active-people.handler.ts`): the distinct people of a day, a week and a month in the lines of the core API and the connector, written as `ActivePeopleDaily`, `ActivePeopleWeekly` and `ActivePeopleMonthly` in the namespace `MemorySmith`, which CloudWatch keeps fifteen months.

When a delivery turns the alarms on, every function has an alarm on errors, the three a person or an agent waits on (`CoreApi`, `AgentFunction`, `PreTokenGeneration`) one on p99 duration, the account one on Lambda throttles (no function reserves concurrency, so a throttle is the account at its limit), and every dead-letter queue one on its depth, all notifying the SNS topic `memorysmith-alarms-<environment>`. The topic of production exists even while its alarms are off, so its confirmed subscription survives. Alarms are created only through `mandatoryAlarm`, and an aspect fails the synthesis of an alarm without an action, or of any alarm in a delivery without them (`memorysmithapp-infra/constructs/alarms.ts`). Each environment runs in an account of its own, and its *Network* stack declares the budget of that account, `memorysmith-<environment>-monthly`, wherever the delivery has an `ALARM_EMAIL`: the whole account, what carries no tag included, at US$ 3 a month in production and 10 in staging (`BUDGET_LIMITS`, `memorysmithapp-infra/installation/index.ts`), alerting that address at 95% and 100% of the spend and at 100% of the forecast (#682). An installation of somebody else sets its own limit with `BUDGET`, and `0` declares none, for a staging sharing the account of its production. The budget of the organization over every account lives in its management account, kept by hand and outside this repository (#675).

### 5.6 Another installation

Anybody may run the product in their own AWS account, with `INSTALLATION` naming it. Every value comes from variables, from `memorysmithapp-infra/.env.<environment>` on the command path and from the variables of the GitHub or GitLab environment on a fork; `memorysmithapp-infra/.env.example` documents each name. The *Staging* and *Production* workflows hand `deliver` every name the installation reads, as a variable of the environment, and `IDP_CLIENT_SECRET` and `SMTP_PASSWORD` as its secrets; `test/installation.test.ts` fails when one is left out (#690). `cdk.json` keeps only the project's own installation and is not read, so a name left out is refused and never falls back to `memorysmith.app`. The installation joins every name AWS keeps unique across a region (`<base>-<installation>-<environment>`, `Memorysmith<Installation><Environment><Stack>`), so it can share an account with another one; the project's own keeps the names it has.

`pnpm -C memorysmithapp-infra install-account --environment <name>` checks the account of the credentials, the services of the region, the hosted zone and its delegation, the CDK bootstrap, the key AWS manages for DynamoDB and the tables a failed first delivery left behind before it changes anything, and stops there with `--check`. A region that never used DynamoDB has no such key until its first use, and the tables the *Data* stack creates at once would race to make it, so one of them fails and the stack rolls back. The tables that rollback retains keep their names outside any stack and fail the next delivery, so the command names each one, empty or holding items, and deletes none. Then it bootstraps what has none, us-east-1 too when the region is another, creates the key where there is none, and on a fork creates the OIDC provider of the account if there is none and deploys the delivery role of the environment. A bootstrap it cannot use is reported and left alone. Without `--check` it runs each step without asking, so `--check` is the way to see what it would change; each step looks for what exists first, so running it again reuses what the last run made and goes on from a failure. It ends listing what is left for a person: the environment and variables of the pipeline, the confirmation of the SNS subscription, `activate-cost-tags` and `pnpm tools onboard`.

Three paths deliver it, the organization's choice: a fork on GitHub, through the workflows of the repository; a fork on GitLab, through a pipeline the fork writes, which runs `deliver` with the role `install-account` deployed; or `deliver`, from a clone of a release, against the installation's account. The rule that production is never delivered from a workstation holds for `memorysmith.app`, not for an organization's installation. GitHub names the environment in the subject of its token, so a role trusts that environment; GitLab does not, so production trusts the branch `main`, which has to be protected, and staging any branch of the project. On a fork the steps after a delivery of staging are skipped: the adapter tests and the functional suite name the project's own stacks, the delivery role of an installation reaches no table for a maintenance job, and `destroy-staging` tears down only the project's own staging. The maintenance jobs reach the resources of an installation by its names, with `INSTALLATION` and the variables of `.env.<environment>`, from a workstation, and the *Production maintenance* workflow runs the ones that run in AWS on a fork. A version that needs one, or anything else, says so in `upgrades.json`, and `deliver` lists it ([§5.2](#52-delivery)).

`destroy-installation` takes an installation down, refusing before it looks at a credential when `INSTALLATION` is not set, which is what the project's own installation is. Its stacks go in the reverse of a delivery, because a stack can only go once nothing imports from it, then Edge in us-east-1 and the delivery role of a fork; then the tables, the content bucket and the user pool, which retain by policy so that nothing of production goes by accident, are purged. In a domain of its own, so are the CNAME records that validated its certificates, which CloudFormation writes for a certificate validated by DNS and leaves when it goes, and which keep the zone from being deleted; only a record of a host of the installation pointing under `acm-validations.aws` is chosen, since every other record of the zone is the organization's. The hosted zone stays, since it is the organization's and its delegation names its name servers, and so does the key AWS manages for DynamoDB, which cannot be deleted. `--bootstrap` removes the bootstrap of each region too, only where no other stack is left to deploy with it, since another installation or the project's own may share the account.

| | Own domain | Default endpoints of AWS |
|---|---|---|
| Names | `DOMAIN_NAME` and `HOSTED_ZONE_ID`, a public zone of the account, already delegated | Neither: CloudFront, `execute-api` and the prefix domain of the pool |
| Certificates | Declared by *Network*; another region declares the ones of CloudFront and of the sign-in page in the stack *Edge*, in us-east-1 | None |
| E-mail of the pool | SES, from `no-reply@<domain>` or `SENDER_ADDRESS`; with `MAIL=smtp`, the relay, from `SENDER_ADDRESS` | Cognito's own sender and its daily limit, `SENDER_ADDRESS` ignored and said to be; with `MAIL=smtp`, the relay, from `SENDER_ADDRESS`. The product sends no message of its own since #439 |
| First delivery | One pass | Two ([ADR-025](#adr-025-an-installation-is-named-by-variables-and-answers-on-the-hosts-aws-gave-after-a-second-pass)) |
| Icon of the connector in Claude | The favicon of its domain | The favicon of `amazonaws.com`, AWS's: Claude shows the icon of the domain the connector answers on, not the `icons` its handshake declares |

**The organization's identity provider.** An installation may declare one OIDC provider with `IDP_NAME`, `IDP_ISSUER` and `IDP_CLIENT_ID` ([ADR-026](#adr-026-an-identity-of-the-organizations-provider-is-linked-to-the-account-of-its-e-mail)); with none, nothing of what follows is in its templates. The organization registers a confidential client in its realm with the redirect URI `https://<sign-in host>/oauth2/idpresponse` and the scopes `openid email profile`, the sign-in host being `auth.<DOMAIN_NAME>`, or on the default endpoints the `CognitoDomain` output of *Identity*. `IDP_CLIENT_SECRET` is a variable of the delivery: `deliver` writes it into a secret of Secrets Manager named for the installation and the environment, only when it changed, and the template references the version it wrote; `destroy-installation` deletes it. `SIGN_IN=idp` admits only the provider in both app clients and takes the password flow (SRP) out of them, so a local password signs in nowhere but through the admin API, which needs IAM; the interface and the connector send `identity_provider` on `/authorize`, so the person lands on the provider; `idp+password`, the default, keeps the password beside it. The pool maps the address from the claim `IDP_EMAIL_CLAIM` names and the provider's `name` into `given_name`, never into `name`, which the mapping would overwrite on every sign-in (RN-ACC-021); `email_verified` is mapped, and required, only when the claim is `email` and `IDP_TRUST_EMAIL` is not `true`. The `PreSignUp` trigger links each identity to the account of its e-mail on its first sign-in, as `IDP_FIRST_SIGN_IN` decides (RN-ACC-039, RN-ACC-040, RN-SUB-026), and passes every other sign-up untouched; its refusal reaches the sign-in page wrapped by Cognito, which the interface unwraps. On every sign-in of a federated account, never on a refresh of its token, the `PreTokenGeneration` trigger takes its face again in the subscription the token names (RN-ACC-046): when `IDP_ISSUER` is Microsoft Entra ID (`https://login.microsoftonline.com/<tenant>/v2.0`), it asks Microsoft Graph for the person's photo, by the address, with the app's own credential (client credentials and the secret `deliver` keeps), within two seconds of the five, and keeps it when it is a picture the product keeps; a 404 gives the initials, any other failure, a missing permission included, keeps the face given before, and none ever changes the claims or fails the token. Graph answers only once the organization grants the app the application permission `ProfilePhoto.Read.All`, with admin consent. On every refresh of a federated token, which never reaches the provider, the same trigger asks Graph with the same credential for the users whose `userPrincipalName` or `mail` is the address, and fails the refresh when none is there or every one is `accountEnabled: false` (RN-ACC-047). That takes the application permission `User.Read.All`. Any failure of Graph, a missing permission included, issues the token. The app's token for Graph is kept for its life in the container, so a refresh asks once. `install-account` says which of the two permissions the organization granted. The interface offers a federated account no profile. The second factor and the session belong to the provider: signing out of MemorySmith ends its own session and not the provider's, so signing in again may pass without typing a password; with `SIGN_IN=idp` the sign-in page therefore stops after a sign-out, saying so, until the person signs in again, a closed browser included, instead of handing the browser straight back to the provider, which would sign the same account in again (#562). With `SIGN_IN=idp`, the platform administrator is onboarded with `--set-password`, which `onboard` signs in with through the admin API, and reaches the interface through the provider; a person is onboarded with `--federated`, which sends no invitation.

**The organization's relay.** `MAIL=smtp` sends every message of the installation through the organization's own SMTP relay, from `SENDER_ADDRESS`, and the installation then uses no SES: no sending identity, no DKIM records, no `ses:SendEmail` ([ADR-027](#adr-027-an-installations-own-relay-sends-every-message-through-one-function)). `SMTP_HOST`, `SMTP_PORT` (587 with STARTTLS required, or 465 with TLS; never in clear, and never 25) and `SMTP_USER` name it; `SMTP_PASSWORD` is a variable of the delivery, which `deliver` writes into Secrets Manager and the function reads when it sends, so a new password reaches the next message. A relay that answers only inside the organization's network is reached through `MAIL_SUBNET_IDS` and `MAIL_SECURITY_GROUP_IDS`, subnets and groups of a VPC of the organization that route to it and also reach KMS and Secrets Manager; the installation creates no VPC, NAT or route. With `MAIL=ses`, `install-account` says whether SES of the region is still in its sandbox, where it sends only to verified addresses until AWS grants production access on request. The alarms are not e-mail of the product: they reach `ALARM_EMAIL` through SNS either way.

**The community catalog.** An installation keeps none unless `COMMUNITY=on` (RN-PRT-097); the project's own environments keep theirs. With none, the *Api* stack declares no catalog edge, no `PublicCatalog` function, no `/public/catalog` route and no permission to empty an edge; the core and the connector run with `COMMUNITY=off`, so the core answers 404 to every path of the community before any route (`isCommunityPath`, `apps/core-monolith/src/catalog.ts`) and reads the catalog through `closedCatalog`, which finds nothing and writes nothing but still removes an entry when its model notebook is deleted, and the connector leaves the catalog's tools out of its catalogue, its `whoami` and its skills; `/config.json` carries `community: false` and no `catalogOrigin`, and the interface shows none of it. The entries already published stay in the portability table, unreachable, until it is on again. The *Staging* and *Production* workflows hand an installation's `COMMUNITY` to `deliver`. The project's own staging leaves its community out when its run says so (`deliver --without-community`, which production and an installation refuse), and the functional suite reads `community` from `/config.json`, runs the cases of the community only where there is one, and where there is none checks that every path of it answers 404, that the connector lists none of its tools and that the interface shows none of it.

Texts of the product that name `*.memorysmith.app` as the host to allow in a client stay as they are in an installation. No installation has been delivered from these variables yet: what this section says is verified by synthesis and by the tests of `memorysmithapp-infra`, not by a deployment to another account.

## 6. Architecture decision records

Each record has an identifier, never reused; its context, decision, rationale and consequences; its date, status and origin. A decision that changes keeps its old record, marked *Superseded by ADR-NNN*, and a new record states the new decision. Only decisions somebody could undo for not knowing why are recorded; what the code explains is not.

The records ADR-001 to ADR-018 are **reconstructed**: taken before this document existed, verified against the code when it was written, and dated by the commit that introduced them.

### ADR-001 The subscription is a type taken from the token, and leads every key

- **Context:** one table per context and one bucket hold every subscription's data, and isolation must survive a forgotten condition in a query.
- **Decision:** every key starts with the subscription ([INV-01](#inv-01-every-key-starts-with-the-subscription)), and repositories take a `SubscriptionContext` buildable only from the token or from an accepted share.
- **Rationale:** a rule held by the compiler rather than by review: no code path builds a repository without a subscription. Introducing the boundary later would mean rekeying every item and object.
- **Consequences:** a subscription id is never added as a parameter of a request, a path or a repository method.
- **Date:** 2026-08-12. **Status:** Accepted. **Origin:** reconstructed.

### ADR-002 The S3 key is opaque, and never shared

- **Context:** notebooks, folders and names are renamed and moved constantly; the content is Markdown blobs.
- **Decision:** a blob's key is only its `ContentId` under the subscription ([INV-04](#inv-04-the-s3-key-is-opaque)); a slot is never content-addressed or deduplicated.
- **Rationale:** renaming and moving cannot touch S3 because no field of the key could change. Content addressing was rejected: across subscriptions it shares an object over the boundary and answers whether a content exists; within one it needs reference counting, and a deletion might delete nothing.
- **Consequences:** the bucket is unreadable by a person; what names an object is the `ContentRef` the items and the trail carry.
- **Date:** 2026-08-01. **Status:** Accepted. **Origin:** reconstructed.

### ADR-003 No note transaction includes an item another one includes

- **Context:** agents write notes in bursts of dozens into one folder, and `Note` is an aggregate apart from `Notebook` so that writing one does not lock the tree.
- **Decision:** a note transaction holds only the note, its event and, when a name moves, the name guard ([INV-10](#inv-10-a-note-transaction-never-writes-the-notebook-meta)).
- **Rationale:** DynamoDB cancels a transaction when any of its items is in another transaction in flight, and a `ConditionCheck` counts. DynamoDB Local runs transactions one at a time and hid it; the first run against DynamoDB cancelled 33 of 50 parallel creates. Folder existence is read before the write, and the remaining race is closed by inherited invalidity ([ADR-007](#adr-007-delete-is-one-mark-invalidity-is-inherited-a-purge-destroys)), not by a lock.
- **Consequences:** a "safety check" on the folder or the `META` reintroduces contention on the hot path; counters are eventual ([ADR-010](#adr-010-counters-and-storage-usage-are-kept-by-the-relay)).
- **Date:** 2026-08-12, refined 2026-09-13. **Status:** Accepted. **Origin:** reconstructed; #108.

### ADR-004 The audit trail is append-only by IAM

- **Context:** the trail is the immutable history of every subject and the index of what S3 holds, yet deleting a notebook must destroy what happened inside it.
- **Decision:** every role touching `mv-audit` carries an explicit `Deny` on updates and deletes; the purge alone may delete, and it first marks the trail of the notebook closed (`S#{subscription}#TRAILCLOSED#{notebookId}`).
- **Rationale:** "we cannot alter the log" rather than "we do not". The close mark exists because the purge's own events reach the trail after it ends, through the outbox, and would otherwise populate an erased trail again.
- **Consequences:** grant helpers cannot be combined, since a `Deny` cancels the other's `Allow`: that is why `grantReadAndAppend` exists.
- **Date:** 2026-08-01, purge 2026-09-18. **Status:** Accepted. **Origin:** reconstructed; #149.

### ADR-005 A modular monolith, with the audit consumer and the agent apart

- **Context:** the design has one deployable per bounded context, and there was no load, team or cycle reason to pay for six.
- **Decision:** Access, Knowledge, Discovery reads, Audit reads and Portability ship as *CoreApi*, composed in one composition root; the audit consumer is a function with its own append-only role, and the agent is deployed apart.
- **Rationale:** hexagonal code makes a split a change of composition root, so postponing it costs nothing, except for audit, whose immutability is an IAM property of a dedicated role and would be lost inside a shared one.
- **Consequences:** services still never import each other; only the composition root knows two contexts.
- **Date:** 2026-08-26. **Status:** Accepted. **Origin:** reconstructed.

### ADR-006 A transactional outbox drained by DynamoDB Streams

- **Context:** the trail, the projections, the counters and the purge all live on events.
- **Decision:** every mutation writes its event as an `EVENT#` item in the same transaction; a relay on the stream of `mv-knowledge` and of `mv-access` publishes it to EventBridge, failing the batch when any entry is refused.
- **Rationale:** without it, "written but not published" is silent, and a silent gap is a hole in an append-only record. Delivery is at least once, so every consumer is idempotent: the trail by event, the counters by a `SEEN#` item, the projections by version.
- **Consequences:** a table that writes events without a drained stream loses them.
- **Date:** 2026-08-01. **Status:** Accepted. **Origin:** reconstructed.

### ADR-007 Delete is one mark, invalidity is inherited, a purge destroys

- **Context:** deleting a notebook or a folder may cover thousands of items, and a deletion must be definitive and stop being billed.
- **Decision:** deleting writes only on the unit deleted ([INV-08](#inv-08-deleting-is-definitive-and-invalidity-is-inherited)); a queue-fed purge later destroys content first and the item second.
- **Rationale:** writing nothing under the folder is what closes the race ADR-003 leaves open: a note landing in a removed folder is invalid on arrival. The purge runs in the reverse order of a write ([ADR-008](#adr-008-content-first-pointer-second)) so that a retry finds the item and redoes the work, where item first would leave bytes nothing can name.
- **Consequences:** every use case reaching a note checks the validity chain against the tree it loaded.
- **Date:** 2026-09-16. **Status:** Accepted. **Origin:** reconstructed; #140.

### ADR-008 Content first, pointer second

- **Context:** a write touches S3 and DynamoDB, with no transaction across them.
- **Decision:** the object is put first, then the transaction carrying its `ContentRef` in the item and in the event.
- **Rationale:** the order chooses the failure: an orphan object is invisible and harmless, where the reverse leaves a pointer to nothing on the hot path. The `ContentRef` travels in the event, so the trail records the exact revision and Discovery indexes the version that triggered it.
- **Consequences:** an object left by a failed transaction is never collected.
- **Date:** 2026-08-26. **Status:** Accepted. **Origin:** reconstructed.

### ADR-009 A CIMD proxy in front of Cognito, binding each token to its connector

- **Context:** claude.ai and chatgpt.com register themselves with the authorization server through CIMD, which Cognito does not speak, and a Cognito token cannot say which connector it was issued to.
- **Decision:** the agent serves the OAuth metadata and implements CIMD itself, forwarding to Cognito with one pre-registered app client and returning Cognito's tokens unchanged; at `/token` it binds the token to the connector in `mv-access` before handing it out. There is no registration endpoint. `/callback` does not send the code on: it shows a page of its own asking the person to allow the client (`services/agent/src/consent.ts`), and the code leaves only on the person's approval, a POST to `/callback` that carries the state of the flow and a signed consent bound to it (RN-AGT-088).
- **Rationale:** no new infrastructure, and no app client per registration in the pool. The binding is the only way the connector reaches an `Authorship`; an unbound token reads, but every write is refused, because an incomplete authorship would be permanent.
- **Consequences:** if Cognito ever speaks CIMD, the metadata points at Cognito and the proxy is deleted, with no registration state to migrate. The binding also names the connection a token belongs to, one authorization of a connector by a person, kept under the subscription as `CONNECTION#{userId}#{connectionId}` in `mv-access` (#695). Its tokens are renewed under it, and a token bound before connections existed gets one on its first renewal. When the person disconnects it, Access refuses every renewal of it, so the proxy answers `invalid_grant` and revokes the refresh tokens at Cognito; the core looks up the connection of every request made with a connector's token, reads included, and answers 401 `CONNECTION_REVOKED`, counting the refused attempts per hour for the Audit page (RN-AGT-089, RN-AUD-021). That is two reads of `mv-access` per request of a connector.
- **Date:** 2026-08-23, binding 2026-09-13. **Status:** Accepted. **Origin:** reconstructed; #113.

### ADR-010 Counters and storage usage are kept by the relay

- **Context:** the count of a folder's notes, the notebook counts and the storage a subscription uses change on every write, and the quota is enforced against the usage.
- **Decision:** the outbox relay applies each event's declared `storageDelta` and counts in one transaction guarded by a `SEEN#{event}` item; the delta is declared by the aggregate, not derived from the event type.
- **Rationale:** one usage item inside the user's transaction would be the contention ADR-003 forbids, across the whole account. The delta comes from the aggregate because one event type covers both a rename and a new body.
- **Consequences:** the quota lags by what is in flight; a drift is repaired by `recount-storage`.
- **Date:** 2026-08-29. **Status:** Accepted. **Origin:** reconstructed.

### ADR-011 Guidance and Template are aggregates of their own

- **Context:** both used to be fields of the notebook's `META` and of the `FOLDER` items, so writing a Template locked the tree and nothing could delete one.
- **Decision:** each is a `ContentSlot` at `GUIDANCE` or `FTPL#{folderId}`, written in the shape of a note's transaction under its own lock; the first write claims the key with `attribute_not_exists`.
- **Rationale:** zero or one per key is guaranteed by the key. The sort keys fall between `FOLDER#` and `META`, so the query of the tree still learns which folders have a Template.
- **Consequences:** no key of a slot may start with `FOLDER#`, which the tree loader reads as a folder.
- **Date:** 2026-09-15. **Status:** Accepted. **Origin:** reconstructed; #139.

### ADR-012 Search scans a text portrait of each note

- **Context:** a vector index cost about ten times the Markdown it indexed, and silently searched only the first page of results.
- **Decision:** Discovery keeps one `TEXT#` portrait per note, in its head when it fits one item and split into parts below the item limit otherwise, and every query scans the whole notebook, through every page; each search is measured.
- **Rationale:** an inverted index would make every write update postings, and the scan of a 2,000-note notebook costs about 1,000 read units. A scan that stops at the first page is the defect that sank the previous search.
- **Consequences:** replacing it is an adapter behind `ContentIndex`, justified by the measurements; any index is per subscription.
- **Date:** 2026-08-27. **Status:** Accepted. **Origin:** reconstructed.

### ADR-013 Discovery keeps its own projection of the notebook structure

- **Context:** the graph and the context an agent receives need the notebook's name and tree.
- **Decision:** Discovery projects notebook and folder events into `STRUCT` and `SFOLDER#` items and answers from them, never asking Knowledge.
- **Rationale:** asking Knowledge would invert the one dependency direction, core to projections, that makes every projection rebuildable from events.
- **Consequences:** a folder renamed reaches Discovery eventually.
- **Date:** 2026-08-26. **Status:** Accepted. **Origin:** reconstructed.

### ADR-014 Every projection of a note is gated by a version claim

- **Context:** the projector receives events at least once, in any order, and two projections of one note may run at once.
- **Decision:** before projecting, the projector claims the version in `S#{subscription}#PROJECTED` / `NOTE#{noteId}`, only forward, reads again after writing and projects again if a newer state was claimed; the marker of a note gone keeps 30 days.
- **Rationale:** thirty days outlives the queue's retention and a redrive of its dead letters; keeping it forever would grow one item per deleted note.
- **Consequences:** a shorter time to live lets a late event bring back the projections of a deleted note.
- **Date:** 2026-09-16. **Status:** Accepted. **Origin:** reconstructed; #141.

### ADR-015 Whether a link target is a file is decided when the graph is read

- **Context:** a file is kept and deleted without any note being rewritten.
- **Decision:** a target no note answers is stored as pending, and a reader sets aside the pending links a kept file answers (`ATTACH#{name}`, fed by `FileKept` and `FileDeleted`).
- **Rationale:** deciding when the note was written froze the answer: a note written before its picture was kept stayed pending. The rule feeding the projector must carry both file events, and a test compares it with the events handled, because a missing one fails only in AWS.
- **Consequences:** any new kind of target living apart from notes is resolved when the graph is read.
- **Date:** 2026-09-22. **Status:** Accepted. **Origin:** reconstructed; #185.

### ADR-016 Upload parts and kept files are served on hosts of the product

- **Context:** an agent's sandbox allows hosts one by one and cannot be asked to allow a bucket's name; a kept file must not run in the product's origin.
- **Decision:** `uploads.<zone>` and `files.<zone>` are CloudFront distributions in front of the content bucket that forward everything but `Host`, so S3 verifies the signature the API made. `files.` allows only reads, adds `nosniff` and a sandboxing CSP, uses a cache policy naming every query string, and answers CORS to the site's origin alone, for GET and HEAD without credentials, so the files page reads a kept file with `fetch` to check it against the person's original (RN-KNW-090), and it exposes `Content-Range`, so the import reads a kept export by ranges, its document and never its files (#484). `uploads.` answers one path itself, `GET /probe`, with `200` and the fixed body of `UPLOAD_PROBE` (`packages/contracts`), from a CloudFront Function at the viewer request, so the request reaches neither the bucket nor a Lambda; `whoami` names it to the agent with the origin of the host its function is given as `UPLOADS_ORIGIN` (#467).
- **Rationale:** nothing re-signs or sees the bytes in between. `CachingDisabled` drops the response-type parameters from the query and breaks the signature.
- **Consequences:** a presigning client uses `requestChecksumCalculation: 'WHEN_REQUIRED'`, or the parts are signed with the checksum of an empty body. The page reads a kept file with `cache: 'no-store'`, because a response cached for an `<img>` carries no CORS answer. Keeping the original in place of a kept file uses the existing routes, delete and then the upload in parts, since the upload refuses a name a file holds; the delete is sent only as the upload is declared, after the browser checked what the API would refuse, and a dropped upload resumes by the hash and the name (RN-KNW-091).
- **Date:** 2026-09-26, files 2026-09-28, CORS 2026-11-16. **Status:** Accepted. **Origin:** reconstructed; #241, #255, #466.

### ADR-017 The link graph is rebuilt by a Step Functions run, through the product's own write path

- **Context:** the rebuild ran on a workstation, one notebook after another, and stopped whenever the machine did.
- **Decision:** the state machine `mv-reproject-links` lists the live notebooks and rebuilds each in a Distributed Map iteration, 20 at once, with two retries and the failures named in its summary, through the ordinary projection code. Notebooks and results travel in the run's state, never in a bucket; a notebook that gained and lost no edge answers its counts alone, with no identifier, since a state carries 256 KB and the answers of 1558 notebooks with their identifiers passed it (#472).
- **Rationale:** a rebuild with its own path to the table would be a second, untested implementation of the projection, and a bucket keyed by run would be a key outside every subscription. A run reports by default, because replacing a graph nobody looked at makes a wrong graph the truth.
- **Consequences:** production starts it from the Actions tab, with a role that may start the run and reaches no table.
- **Date:** 2026-10-17. **Status:** Accepted. **Origin:** reconstructed; #311.

### ADR-018 PDFs and previews are the app's own page, opened by a server Chromium

- **Context:** a PDF must match what the print page lays out, and an agent's preview what the person reads. Since #522 the print page is opened only by this renderer: the interface reaches a note's PDF and never the page.
- **Decision:** a worker on `mv-print` opens the application's print or preview page in Chromium with the caller's access token, and refuses every request outside the app, its API, the files host and the fonts. It alone runs on x86_64.
- **Rationale:** one renderer for the screen, the print, the PDF and the preview; the caller's token means the page reads exactly what that person may read. The Chromium binary exists only for x86_64, and filtering egress keeps a note's image address from reaching the function's network.
- **Consequences:** prints and previews expire in a day and never count toward storage; a message is never retried.
- **Date:** 2026-10-01. **Status:** Accepted. **Origin:** reconstructed; #263.

### ADR-019 Documents in the structure of memorysmithapp-template, written from the code

- **Context:** the agent instructions had grown into a `CLAUDE.md` of about 8,700 words loaded whole in every session, and five documents of about 95,000 words that every change dragged along, much of it no longer true.
- **Decision:** the documents of [`memorysmithapp-template`](https://github.com/memorysmithapp/memorysmithapp-template) v0.3.0: `AGENTS.md` and `.claude/CLAUDE.md` at the root, `PRD.md`, `ARCHITECTURE.md` and `SDLC.md` in `docs/`, written from the code rather than migrated, holding only what the code cannot say.
- **Rationale:** text an agent loads that is no longer true misleads more than missing text. A document per question gives each fact one home, and identifiers (`RN-*`, `INV-*`, `ADR-*`) give the code something stable to cite where a section number breaks at the first renumbering.
- **Consequences:** a commit touches a document only when it changes a rule, an invariant or a decision ([`SDLC.md` §4.1](SDLC.md#41-when-a-commit-touches-each-document)); the Markdown specification is the one `memorysmithapp-markdown` publishes, and no longer has a copy here.
- **Date:** 2026-10-18. **Status:** Accepted. **Origin:** #319.

### ADR-020 The link graph answers one note from what is keyed under it

- **Context:** answering the links of one note, on every projected write and every `read_note`, read every `NOTE#`, `PENDING#`, `IMAGE#`, `ALIAS#` and `ATTACH#` item of its notebook, so an agent bulk-writing a notebook paid O(n²); and a write re-put every edge and portrait it derived, changed or not (#268).
- **Decision:** in the partition of a notebook, every `PENDING#`, `IMAGE#` and `ALIAS#` item has a mirror `FROM#{note}#…` under the note that wrote it, every name and alias a `NAME#{spelling}#{note}` entry, and a `GRAPH` item marks a partition that holds both completely. In a marked partition one note's targets are read under that note and resolved through `NAME#`, with the `NOTE#` items deciding, and a write puts only the edges, pending items and facets that changed; an unmarked partition is read and written as before. `reproject-links` rebuilds a partition into the marked layout (ADR-017), and a notebook's first write marks it when it holds no note yet; a write that finds a note in an unmarked partition reads the mark again, consistently, before writing the old layout, and every write keeps the `NAME#` entries whether or not its partition is marked.
- **Rationale:** the reads of one note become bounded by that note and not by its notebook, and a write that changes nothing derived writes nothing derived, without migrating a partition in place while it is being written.
- **Consequences:** every write path keeps a mirror and its item paired (`put` and `remove` are the only ones that write or delete either); a partition stays on the old reads until it is rebuilt. Linking is read-after-write on both sides: a note resolving what waits for it reads the waiting links consistently after indexing its spellings, and a write leaving a target pending reads that spelling again consistently after writing it, so two notes projected at once cannot both miss each other; an unmarked partition keeps its previous, narrower race until rebuilt.
- **Date:** 2026-10-18. **Status:** Accepted. **Origin:** #327, #328.

### ADR-021 What costs money in observability is a choice of the delivery, off by default

- **Context:** with no contracted users, no formal SLA and no incident on record, the alarms (22, above the free 10), the dashboards (`memorysmith-health` holds more than the 50 metrics the free allowance covers) and X-Ray (staging's functional suite takes the account past the free 100,000 traces a month) cost money every hour whether anybody looks or not (#338).
- **Decision:** what costs money is a choice of each delivery, off unless chosen: `alarms`, `dashboards` and `tracing`, the inputs of a manual run of *Staging* or *Production*, passed by `deliver` to the synthesis as context and never declared in `cdk.json`. A merge to `main` chooses none of them. What the free tier covers stays as it was: the logs and their month, the access logs, `ActivePeople` and its metrics, the budgets and the topic of production.
- **Rationale:** the code that defines the observability stays whole and proved, and costs nothing until somebody means to use it. A choice per delivery rather than per environment keeps a test of observability one run away; dashboards and alarms read metrics and logs that exist anyway, so turning them on shows the past too.
- **Consequences:** a delivery that does not choose something removes it, so a merge after a manual run turns everything off again. A trace is never recovered for a time when tracing was off; the correlation id in the logs covers that time. A manual run of *Production* delivers the released commit again, which `release-checks` admits because the tag names that very commit. Staging is delivered with alarms only when its environment on GitHub has an `ALARM_EMAIL`.
- **Date:** 2026-10-20. **Status:** Accepted. **Origin:** #338.

### ADR-022 The community catalog reads the author's subscription through its entry

- **Context:** a published model is public, visitors with no account included, yet every key starts with the subscription (INV-01) and the subscription comes from the token (INV-02); a visitor has neither. Copying a published version into a public key space would keep both invariants whole and add a storage cost to the platform for every model published (#356).
- **Decision:** publishing writes one entry at the level of the platform, `PK = CATALOG` in `mv-portability`, mapping a public identifier to the subscription, the model and the versions its author retains, with what the catalog shows and is searched by; withdrawing, by the author or the operator, deletes it. The public route is a function of its own, `PublicCatalog`, granted `GetItem` and `Query` on the `CATALOG` partition, the `status` attribute of the access table and `GetObject` on `s/*/models/*`, and nothing to write. A CloudFront distribution in front of it keeps an answer a minute; a withdrawal invalidates it, the API's one CloudFront permission.
- **Rationale:** the version is the snapshot already counted in the author's storage (#353), so publishing costs nobody storage, and the boundary is held by what the public function may reach rather than by a copy. A subscription that grants no access hides its models, read from its status.
- **Consequences:** INV-01 gains the catalog partitions as exceptions and INV-02 one read-only route that resolves a subscription from an entry. An operator's withdrawal deleted the entry and nothing of the author's (INV-12), and told the author by e-mail; since #439 only the author withdraws a model, and nobody reports one. The search reads the whole `CATALOG` partition per request, which the edge cache absorbs while the catalog is small.
- **Date:** 2026-10-25. **Status:** Superseded by ADR-028 in what the public route reads; the withdrawal by the operator and the reports went with #439. **Origin:** #356, #360.

### ADR-023 A Table is an aggregate of Knowledge, its rows in a partition of their own, read whole

- **Context:** an agent keeps structured data a note holds badly: rows written one at a time, checked against a type, filtered, sorted and paged (#366). Redshift, Aurora and Athena were weighed: each brings a fixed cost or a latency a page cannot wait for, and isolation as a clause of a query instead of the key (INV-01).
- **Decision:** a Table is an aggregate of Knowledge in `mv-knowledge`. Its schema is one item, `TABLE#{tableId}`, in the notebook's partition beside the guard of its name, both after `META` and so outside the range that loads the tree; its rows are items `ROW#{generation}#{rowId}` in a partition of their own, `S#{subscriptionId}#TABLE#{tableId}`, the values of each row one attribute of JSON text keyed by column identifier, beside `TSTAT`, the relay's count of rows and bytes (ADR-010). A row write is one transaction: the rows, their events and a check that the table is at the version the rows were validated against and not locked. A table with a key derives each row's identifier from the values of the key, so an upsert finds its row without a read. An alteration that rewrites the rows locks the table, writes the next generation and moves the table to it in one conditioned write; a reader sees one generation, never two. A read loads every row of the generation and filters, sorts and pages in the function, in the grammar of the search, which moved to the kernel for both contexts to read.
- **Rationale:** a table is bounded at 10,000 rows of at most 4 KB (PRD §8), and at that size reading it whole costs less than an index costs to keep, the same trade-off as ADR-012. The rows never contend with the notebook, and a number keeps every digit as text.
- **Consequences:** a filter over a large table reads up to 40 MB. A schema change of a full table rewrites every row in the request that asked for it. A row event names rows and columns and never a value, so the trail holds no copy of what deleting a row destroys. The purge takes the rows of a table deleted on its own (`TableDeleted`) and of a deleted notebook. A transfer carries a table inside `notebook.json`, its schema and its rows by column name (document version `1.3`), never as an entry of its own.
- **Date:** 2026-10-29. **Status:** Accepted. **Origin:** #366.

### ADR-024 A Dashboard is a definition kept beside the tables, its data computed on each read

- **Context:** a person wants to see the data an agent keeps in Tables the way Excel, Power BI or Project show it, and only an agent builds the view (#367, #368).
- **Decision:** a Dashboard is an aggregate of Knowledge: one item, `DASH#{dashboardId}`, in the notebook's partition beside the guard of its name, holding the definition as JSON text — a layout, period filters and components, each naming the table it draws from by identifier. The definition is checked whole against the tables when it is written. Reading it is one request that reads each table it draws from once and computes every component on the server: a value, groups of an aggregate (RN-KNW-078), or rows. A dashboard keeps no data, so deleting one removes its item at once, and the purge of a notebook removes them with its tree.
- **Rationale:** a definition that stores no data can never disagree with its tables, and an aggregate computed on the server sends a chart as a dozen numbers instead of ten thousand rows.
- **Consequences:** a dashboard over ten tables reads all of them on every read, which the limits keep bounded (PRD §8). A table renamed keeps drawing; a table deleted is said in place of its components. A definition is not counted in the space of the subscription: it is a few kilobytes and holds nothing the person wrote.
- **Date:** 2026-10-30. **Status:** Accepted. **Origin:** #367, #368.

### ADR-025 An installation is named by variables, and answers on the hosts AWS gave after a second pass

- **Context:** an organization wants the product in its own account, in its own region, with or without a domain, and the project's own installation must not move (#342). On the default endpoints a host exists only once its stack does, and the stacks need each other's: the identity needs the host of the connector for its callback, the connector the host of the API, and the API and the site each other's for CORS. Declaring them as cross-stack references is a cycle.
- **Decision:** with `INSTALLATION` set, every value comes from variables and `cdk.json` is not read. On the default endpoints the hosts are context the delivery reads from the outputs of the stacks; the first delivery synthesises with placeholders, deploys, reads what AWS gave and goes round once more, and every later delivery reads them before it synthesises. Outside us-east-1 the certificates that rule binds there live in a stack of their own, read across regions. The OIDC provider of the account is created by `install-account` and owned by no stack, so two installations can trust one.
- **Rationale:** variables are how a delivery already took its choices, and not reading `cdk.json` makes it impossible to deliver over `memorysmith.app` by leaving a name out. A second pass keeps every stack as it is, where moving the APIs and distributions to a stack of their own would rewrite the project's own templates.
- **Consequences:** the templates of production are unchanged by this. The first delivery on default endpoints serves placeholders between its two passes, and a host that changes takes one more pass, which `deliver` does on its own. The path is verified by synthesis and has not been delivered to another account.
- **Date:** 2026-10-30. **Status:** Accepted. **Origin:** #342.

### ADR-026 An identity of the organization's provider is linked to the account of its e-mail

- **Context:** an organization signs its people in through its own identity provider, federated into the pool over OIDC (#395). Left alone, Cognito creates for each identity a second user, named `<provider>_<sub of the provider>`, beside any account of the same e-mail; and the product finds an account by its e-mail as its username (a share finds its grantee that way, RN-ACC-031) and keys its links by `sub` (INV-02).
- **Decision:** a `PreSignUp` trigger links every identity of the provider, on its first sign-in, to the account of the pool holding its e-mail, with `AdminLinkProviderForUser`, creating that account with no password and no message when there is none. The tokens then name the account's own `sub`.
- **Rationale:** one account per e-mail keeps every lookup by e-mail and every link by `sub` as they are, so neither the directory nor the pre-token trigger changes, and preparing an account before the person ever signs in is only creating it. Verified on 2026-11-08 against two throwaway pools, one acting as the provider: the link made inside the trigger completes the first sign-in, also to an account that never set a password; the token names the existing `sub`; the mapping of the provider writes the linked account on every later sign-in; and the password sign-in of the admin API keeps working on a client that admits only the provider.
- **Consequences:** a second identity of the provider claiming an e-mail already linked is refused, never linked, so a person whose identity in the realm is recreated needs whoever operates the installation to unlink the old one first (`AdminDisableProviderForUser`). The provider's name is copied once, from `given_name`. The trigger has the five seconds Cognito gives any trigger, an `automatic` subscription included.
- **Date:** 2026-11-08. **Status:** Accepted. **Origin:** #395.

### ADR-027 An installation's own relay sends every message through one function

- **Context:** an organization may require that the e-mail of its installation leaves through its own SMTP relay instead of SES (#396). The pool cannot speak SMTP, and the product sent its own message, the withdrawal notice of the catalog, from the core, until #439 took the withdrawal by the operator away; a relay inside the organization's network is reachable only from a VPC that routes to it.
- **Decision:** with `MAIL=smtp`, one function of the *Identity* stack sends every message: it is the pool's custom email sender, decrypting under a KMS key of the installation the code the pool encrypts with the AWS Encryption SDK and writing it into the same message the custom message trigger writes for SES, and the core invoked it with `{ mail }` for the product's message until #439, which left the pool its one caller. Only that function joins the organization's VPC, when the installation names one.
- **Rationale:** one function is one place that reaches the relay, holds its password and joins a VPC, and one composer of the pool's messages keeps both services writing the same words (RN-ACC-042). The key policy names the account and the service rather than the pool, which names the key, so the two do not form a cycle. Verified on 2026-11-08 against a throwaway pool: that policy lets the pool encrypt, the function decrypts what it hands with the Encryption SDK, and the event carries the attributes of the account, `locale` included.
- **Consequences:** the code of a forgotten password depends on the relay answering; a relay that refuses or does not answer fails the request, and the log names its host and its answer, never the password. The function has fifteen seconds and the relay six of them. With `MAIL=ses`, nothing of this is in the templates.
- **Date:** 2026-11-08. **Status:** Accepted. **Origin:** #396.

### ADR-028 A notebook model is read where it is, and keeps no copy of itself

- **Context:** a model was versioned by hand, each version a full snapshot of the notebook counted in the author's storage (#353), and the public route read those snapshots (ADR-022). A model is a mold: a notebook created from it keeps no reference to it, so no older state is ever read again, and the snapshots piled up in storage nobody used. What the author wanted was a history of the changes, as a note has (#431).
- **Decision:** a model keeps no copy. Its owner, a model reader and the community read the model notebook where it is, through the reader an export uses, without file bytes; its history is the audit trail of the notebook, read through its index and reduced by `notebookHistoryOf`, in the domain of Audit, to what a created notebook would carry, an edit session as one change and the writes of the import that created a notebook from a model as that one creation; the composition root hands Portability the history so reduced, since Portability may not import Audit, and the overview of any notebook reads the same history through `GET /audit/notebooks/:v/history` (#446). A notebook created from a model is an import of a copy the worker writes into an upload of the caller's subscription when it runs, discarded once the import ends. The `PublicCatalog` function is granted `GetItem` and `Query` on the knowledge table and its indexes, `Query` on the indexes of the audit table and `GetObject` on `s/*/c/*`, in place of `s/*/models/*`, and still nothing to write; every read starts from an entry, which names the subscription and the notebook (INV-02). Declaring a model again says its entry again. The versions kept before are deleted by the function `mv-forget-model-versions`, whose role reaches only the portability table and `s/*/models/*`; the staging command and the workflow of production maintenance invoke it and reach neither, as the rebuild of the link graph is started (ADR-017, #434). The format of an export no longer writes them since `1.5`.
- **Rationale:** reading where the notebook is costs nothing to keep and shows every change at once, at the price of reading a whole notebook per request, which the edge cache of a minute absorbs for the public route. The boundary stays held by what the public function may reach and by the entry it starts from, rather than by a copy.
- **Consequences:** the public function reaches the knowledge items and the content of notes of any subscription, gated by code that reads only the notebook a catalog entry names: a defect there exposes more than a snapshot did. A change the owner makes reaches the catalog within the minute of the edge. What the model declares of itself is not in its history, because Portability publishes no events. A large model notebook makes the public read slower, and its function has twenty seconds.
- **Date:** 2026-11-10. **Status:** Accepted. **Origin:** #431.

### ADR-029 Who merges to main is the branch protection's

- **Context:** the team `contributors` has write on the repositories of the organization, and a contributor must not merge to `main` on their own. A `CODEOWNERS` file with a required code owner review was tried for it (#457): GitHub never lets the author of a pull request approve it, and the owner opens almost every pull request, so every merge of the owner's own became a bypass by *Organization admin* (#457 and #459 merged so), and a bypass that is routine stops being noticed.
- **Decision:** the ruleset `main` requires no approval and has no bypass actors; the branch protection of `main` restricts pushes, and so merges, to the team `maintainers`; no `CODEOWNERS` file requests a review. As decided for the organization in memorysmithapp-template#39.
- **Rationale:** for a member of the team the merge is a permission, so nothing is bypassed and the button stays green, and the restriction still refuses a contributor. A review requested by a file would be requested of nobody when the owner is the author, and its line would promise an approval that never happens.
- **Consequences:** a maintainer's merge is the review of a pull request to `main` ([`SDLC.md` §8](SDLC.md#8-tests-and-review)). A ruleset rule *Restrict updates* with the team as bypass actor was the alternative, set aside because a member's merge would then be a bypass.
- **Date:** 2026-11-16. **Status:** Accepted. **Origin:** #476.

### ADR-030 A `.notebook` is one zip streamed, each file an entry of its own

- **Context:** up to format `1.5` a `.notebook` was one JSON document with the bytes of every kept file base64 inside it, built as one string, zipped in the memory of the transfer worker and put to S3 whole, and read back the same way. A notebook holding a file of a few hundred megabytes passed the 1 GB of the worker and the longest string Node holds, which stood in front of lifting the 100 MB of a file (#464, #481).
- **Decision:** format `1.6`. The archive stays one zip for the person: `notebook.json` first, deflated, carrying everything but the bytes of a file, then each kept file as an entry of its own, `files/{n}/{name}`, stored, ZIP64 with its CRC-32 in a data descriptor and its size declared ahead in the ZIP64 field of the local header, the document naming the entry with its size and SHA-256 (RN-PRT-092). The zip is written and read by hand (`services/portability/src/adapters/zip.ts`), as before. The export streams each file from `S3FileStore.stream` through `zipStream` into `S3ArchiveStore.write`, a multipart upload in parts of at least 8 MiB, a single `PutObject` when the archive is smaller than one part, aborted when the archive fails. The import (`S3UploadStore.open`) reads the size and revision of the upload, its tail, ZIP64 end record and central directory, and the document, by ranged `GetObject` of that revision; it stages a stored file entry at `uploads/{upload}/entries/{n}` with `UploadPartCopy` of its range in parts of 1 GiB, or one `PutObject` under 8 MiB, inflates a deflated one while writing it in parts, and keeps it through `KeepAssembledFile`, the door of a file sent in parts, which reads its first bytes for the type, hashes the whole as it streams and copies it where a file lives. A kept export imported from where it is is copied in parts past 5 GiB. An archive of `1.5` or earlier is read as it was, its files kept through `KeepFile`. The browser reads an archive by `Blob.slice`, ZIP64 included, and never a file entry.
- **Rationale:** one file is what a person keeps as a backup. A zip in volumes and a `.notebook` beside loose files were set aside, because both turn one backup into several downloads that must be kept together. `fflate`, the one zip library of the workspace that streams, writes no ZIP64, and a size of a file of today or of tomorrow must not stop the archive. Storing the entries costs nothing, since a photo, a PDF or a video is compressed already. Staging under `uploads/` reuses the adoption of an upload in parts as it is, the worker already destroying by revision there, so no rule of the bucket reaches it (RN-PRT-028).
- **Consequences:** a 1 GiB file exported through a fake of the store peaked at about 200 MB of resident memory, the archive's parts and the document being what is held. An import writes each file twice inside the store, the stage and the file, and reads it once through the worker to hash it; a worker that dies between the stage and its destruction leaves the staged object behind, outside every record. The copy that adopts a staged file is one `CopyObject`, which stops at 5 GiB, and the 100 MB of `MAX_ASSEMBLED_BYTES` still bounds a file an import keeps, as it bounds one sent in parts. A failed export aborts its multipart upload, and one cut by the timeout of the worker leaves it open, since no rule of the bucket aborts an incomplete upload. The import dialog still downloads a kept export whole into the browser before reading its document by slices.
- **Date:** 2026-11-17. **Status:** Accepted. **Origin:** #481, #464.

### ADR-031 The system table is a view of the notes, answered from Discovery at read time

- **Context:** a dashboard over the notes themselves, notes by status or the due dates of the tasks, needed the agent to keep a Table repeating what the frontmatter already says, and the two drifted apart at the first write that touched one of them (#517). Discovery already projects the portrait of every note (`FACET#`) and its edges (`OUT#`), kept current by every write.
- **Decision:** every notebook has one system table, `system-notes`, with the identifier `000000000000000000000SYSNT` in every notebook, so a dashboard keeps drawing from it after a copy, a transfer or a model. It is never stored: `SystemAwareTableRepository` (`svc-knowledge/application/system-tables.ts`) wraps the `TableRepository` every use case of tables and dashboards reads through, and builds the table, once per request, from the notes Knowledge holds and from `NoteProjections`, a port of Knowledge the composition root answers with `DiscoveryNoteProjections` (`apps/core-monolith/src/note-projections.ts`) over the facet index and the link graph of the same subscription. A column is typed by the form its notes wrote it in, and a value Discovery calls `enum` is text, or a number when every note wrote one. The write use cases refuse it before they reach the store, and the wrapper refuses it again at the store. An export leaves it out, and an import finds the receiving notebook's own.
- **Rationale:** a copy in `mv-knowledge` would need a projection to keep it current, would count in storage, and would be a second source of the same fact; a view is exactly as current as search, and rebuildable with the rest of Discovery (PP5). Answering it in the composition root keeps Knowledge and Discovery from importing each other, as the note catalogue does in the other direction.
- **Consequences:** reading it costs a read of the notebook, of its notes, one `FACET#` query and one `OUT#` query, paid by every table call that resolves it, a `list` included. It holds the 10,000 most recently written notes, the ceiling of a table (ADR-023), and its description says how many were left out. It lags a write by the projection, as search does: a column of an attribute exists once a note declaring it is projected, so the import, which writes the notes and then the dashboards of an archive, tries a dashboard drawn from it again for up to a minute while the projection lands, and the transfer worker reads the Discovery table for it. The public catalog reaches no Discovery table, by least privilege, and sees the stored tables alone.
- **Date:** 2026-11-21. **Status:** Accepted. **Origin:** #517.

### ADR-032 The interface draws with tokens and primitives, kept by a lint

- **Context:** each screen of the frontend styled itself, in one stylesheet of more than 9,000 lines: literal colours beside the tokens, sixty font sizes in `px` and `rem` mixed, two dozen radii, and two buttons, `.button` and `.bar-button`, each with its own height, size and focus. A link dressed as a button underlined, because its class lost to `a:hover` on specificity, and the brand was drawn four ways (#544).
- **Decision:** the design system lives in `memorysmithapp-frontend`, its one consumer, and the code is its only home. `src/styles.css` stays one file, in cascade layers declared in order, `@layer tokens, base, primitives`: the tokens of both themes, from the brand book, with a type scale (`--text-*`) and radii (`--radius-*`); what an element looks like before any class; and the one button, whose variants are `primary`, `quiet`, `danger` and `bar`. Every screen is outside the layers, after the stylesheets of the renderer and of KaTeX, which the first note a screen draws places before the application's in the document (`src/shared/lib/reading-styles.ts`), never the entry (#547). A screen draws a button with `Button` or `ButtonLink` (`src/shared/components/Button.tsx`), or with `buttonClass` where the element has to be another; the brand is `BrandMark` or `BrandHeading`. `pnpm lint` runs `stylelint` with one rule of the repository, `memorysmith/token-values` (`stylelint/token-values.mjs`), which refuses a literal colour outside `@layer tokens`, a font size outside the type scale and a radius outside the radii, and an ESLint rule refuses the classes of a button written by hand in a component.
- **Rationale:** a package of its own would version a set of values with one consumer. A layer decides by order rather than specificity, so the base never fights a class and a screen overrides a primitive without raising its selector; the screens stay unlayered because an unlayered rule beats every layer, and the renderer's rules, unlayered and placed before them, keep the place in the cascade they had, whenever they arrive. A stylesheet per feature was set aside: its order in the bundle would become the cascade, which is how the lazy pages of #547 lost it once. A rule of the repository is the narrowest check that says what the tokens are, where a standard rule refuses every hex, the tokens' own included.
- **Consequences:** a value the scales do not have is added to the tokens first, in both themes where it is a colour. Spacing is not a token, and the lint does not read it. The managed login's copy on the password page keeps its own tokens (`--ml-*`), inside the token layer, since it follows Cognito and not the brand book. Bringing the sizes to the scale moved some by up to two pixels, and most cards' corners from 14 to 16 px.
- **Date:** 2026-11-23. **Status:** Accepted. **Origin:** #544.

### ADR-033 A Work session is a plan the core checks every connector write against

- **Context:** an agent wrote before it read: a note against a Template it never fetched, a file kept before the skill that says how, and every tool description saying "read first" was advice nothing enforced (#577). Making the rules of the skills checks of the server was the alternative, and the server reads no meaning in a note (INV-05).
- **Decision:** a Work session is an aggregate of Knowledge, `WorkSession` (`services/knowledge/src/domain/work/`), kept in a partition of the subscription's own, `S#{subscriptionId}#WORK`: one item `SESSION#{sessionId}`, written only over the version it was loaded at, and a pointer `NOTEBOOK#{notebookId}#SESSION#{sessionId}` from every notebook it touches, so a notebook lists its sessions with one Query. A session is a plan of intents; each intent is a kind from one table in the published language (`WORK_KIND_SPECS`, `packages/contracts/src/work-sessions.ts`), which says the skill read before it, the operations it releases and its steps, and which the composition root hands to a domain that imports none of it. The routes under `/knowledge/work-sessions` open a session, add an intent, record a call — the check before a write, the step after it, or a read — and close it. A write of the connector names its session in `x-memorysmith-work-session`; the core's middleware checks the session is the person's and open and records it in the write's `Authorship`, so the audit trail says which session wrote what with no table of its own. The same middleware gates every write made with a connector's token, whatever client sends it (#623): `CONNECTOR_ROUTES` (`apps/core-monolith/src/work-gate.ts`) places every route of Knowledge, Discovery, Audit and Portability that is not a `GET` in one of three classes — a `write`, mapped to the operations of `WORK_KIND_SPECS` it does and to where it lands (the notebook of its path, or of its body, and for a note its folder or the note), a `read` (a query, a search, a render, the activity of the graph, the routes of the sessions themselves), or an `interface` write no kind releases (an import, an export, a person's own tags, a ceiling, the notices of a transfer). `CheckWorkWrite` (`services/knowledge/src/application/work-sessions.ts`) answers a `write` with the same `WorkSession.check` a `check` call runs, through any one of the operations of its route, in every notebook it lands in, and records nothing; a write that names no session, or an `interface` write or a route the map does not list, is refused with `PRECONDITION_FAILED`, and a test walks the routes the app mounts against the map. The account is outside every plan (#646): the middleware of `/access` tells a connector's token by its app client, as `ResolveAuthorship` does, and refuses it every method that is not `GET`, `HEAD` or `OPTIONS` with `PRECONDITION_FAILED` and the reason `account`, whatever session it names, and every route of `/access/platform` as a person who is not its administrator, `404`, even when the token's person is; `GET /access/connector` and `GET /access/shared`, which the connector reads, stay open, and `/access/connector-bindings`, signed by the proxy's role and carrying no token of its own, answers before that middleware. A test walks every route `/access` mounts. Idleness is computed when a session is read, from its last call, never by a TTL. A purge of a notebook takes its pointers, and the sessions that touched it alone.
- **Rationale:** the plan is checked where the writes are, by the one service that knows a folder carries a Template, and the trail already keeps who wrote; a store or a context of its own would repeat both. The connector's check before a write is kept beside the core's gate because it is what answers the agent in the words of its tools and records the step once the write succeeded; refusing a connector's token anywhere but the connector was set aside, since it would move the person's token out of `Authorization` and couple the delivery of the two, and it still left the routes themselves open to a bug of the connector. Keeping the session in the person's subscription, beside none of the notebook's items, leaves the transactions of a note as they are (INV-10).
- **The connector:** every write tool takes `session` (`services/agent/src/mcp/catalog.ts` adds it to each tool that writes, so none is added without it); `McpToolAdapter` asks the core to check the write, runs it with the session on the caller, which the HTTP gateways send as the header, and records the step, and the three reads take it optional and record themselves (`services/agent/src/mcp/work.ts`). `begin_work`, `add_intent` and `finish_work` are tools of their own, and `finish_work` reads what the session wrote from the notebook's activity in the trail.
- **Consequences:** every write through the connector costs a check and a step, two writes of the session item, which an agent's parallel tools retry on a version conflict up to three times, and two reads of it by the core, which holds the session and gates the write. The reads a session records are still declared by its client: a client calling the API directly can record a read it never made, and the gate holds it to the plan, not to having read. A notebook of another subscription, reached through a share, is not loaded by the session, so a note written there waits on no Template. A session of a grantee lives in the grantee's subscription and is not listed by the notebook it wrote in.
- **Date:** 2026-12-03. **Status:** Accepted. **Origin:** #577, #623, #646.

### ADR-034 An agent profile is a Content Slot of the notebook, and an intent works as one

- **Context:** one Guidance held both the rules of a notebook, which hold for whoever writes in it, and the role an assistant plays there, so a notebook could not ask for an auditor that only reads and an organiser that keeps the folders at once (#586).
- **Decision:** an agent profile is a third `ContentSlot`, `AgentProfile` (`services/knowledge/src/domain/content-slot/`), at `PROFILE#{name in lower case}` in the notebook's partition, its body in the content store and its name and description on the item; it is written and deleted as a Guidance is, under the `administer` action, with `AgentProfileUpdated`, `AgentProfileDeleted` and `AgentProfilePurged`. An intent of a Work session names the profile it works as, resolved against the notebooks it names when it is declared; the intent keeps the notebook and the name, and reading the profile is a step the domain adds before the steps of its kind (`WORK_PROFILE_STEP`). The check of a write answers the profile of the intent it matched, the connector sends it in `x-memorysmith-agent-profile` beside the session, and the core records it in the write's `Authorship` (`agentProfile`) only when an intent of that session works as it.
- **Rationale:** a slot of its own gives a profile a revision guard, a history in the trail, a count in the storage and a purge, all of which a Guidance already has. The key sorts after `META`, outside the range that loads the aggregate, so the tree reads none of them and a Query on the prefix lists them. Carrying the profile beside the session in the authorship leaves every view of authorship reading one object, and the trail needs no table of its own.
- **The connector:** `list_agent_profiles`, `get_agent_profile`, `set_agent_profile` and `delete_agent_profile` are tools of their own, the two writes released by `design-notebook`. `begin_work` and `add_intent` read the profile of each new intent for the session and answer its definition, so the read the intent waits on is made before the agent sees the plan (`services/agent/src/mcp/work.ts`); the gate sets the profile on the caller beside the session, the HTTP gateways send it as the header, and the activity the graph shows carries it.
- **Portability:** the profiles travel in the document from format `1.9`, `notebook.agentProfiles`, with the Guidance and under its selection: `carried` drops them with it, and the trail of `AgentProfile*` events is asked against the Guidance. An import writes each through `PutAgentProfile` with `creating`, which asks `maintain` instead of `administer`, since the notebook is new and the importer is the one who made it; a model creating a notebook does the same, after `fillDocument` fills the description and the definition and leaves the name.
- **The interface:** the page `agent-profiles` of a notebook (`memorysmithapp-frontend/src/features/agent-profiles/`) lists the profiles and reads each body only when its card opens; it offers its writes under `permissions.administer`. The histories carry the profile as `agentProfile` beside `agent`, from the trail through `notebookHistoryOf`, and the community's reading of a model drops both.
- **Consequences:** the profile a write was made as is the name it had then: deleting a profile and declaring another of the same name is not told apart in the trail. A notebook reached through a share declares no profile to a session of the grantee, whose subscription holds none of the owner's items. Nothing of a profile's limits is checked.
- **Date:** 2026-12-03. **Status:** Accepted. **Origin:** #586.

### ADR-035 A person's tags live in the person's subscription, reached outside the notebook's path

- **Context:** tags let a person find notebooks (#601). The notebook's own tags are a fact of the notebook, but a person also tags notebooks for themselves, a notebook shared from another subscription included, and nobody else may see those words.
- **Decision:** the notebook's own tags are an attribute of the aggregate, `tags` on its `META` item, set whole by `TagNotebook` (`administer`) and recorded as `NotebookTagged`. A person's tags are kept by `PersonalTagStore` (`DynamoPersonalTagStore`) in a partition of the person's subscription, `S#{subscriptionId}#PTAGS#{userId}`, one item `NOTEBOOK#{notebookId}` per notebook tagged, deleted when its tags are none. Their routes are `/knowledge/personal-tags` and `/knowledge/personal-tags/{notebookId}`, outside `/knowledge/notebooks/`, because the core reads a path under it for a shared notebook under the subscription that owns the notebook; the composition root checks that the person reaches the notebook, in their subscription or through an accepted share, before a write. A person's tags on a model of the community (#653) are kept in the same partition, one item `MODEL#{publicId}` per model tagged, each listing a Query on the prefix of its sort key; their routes are `/knowledge/community-tags` and `/knowledge/community-tags/{publicId}`, and the composition root checks, before a write, that the catalog shows the model (`ReadCatalogModel`: an entry, of a subscription that grants access). The form of a tag, its comparison and the filter are one module of the published language, `packages/contracts/src/tags.ts`, read by the services, the connector and the interface alike.
- **Rationale:** in the owner's partition, a reader's words would be held by the owner's subscription and purged with the notebook; in the reader's, they are the reader's data, as INV-01 reads, and a notebook from another subscription takes them without a key of that subscription. A personal tag changes nothing of the notebook, so it records no event and leaves no trail.
- **Consequences:** a personal tag outlives the share or the notebook it named: the listing still answers it, and the interface and the connector show it only on a notebook the person still reaches. The export carries the notebook's own tags from format `1.10`, and `fillDocument` writes the notebook of a model field by field, so a notebook created from a model starts with none.
- **Date:** 2026-12-04. **Status:** Accepted. **Origin:** #601, #653.

### ADR-036 The Audit page merges the notebooks a person reaches, read where each lives

- **Context:** the trail was read one notebook at a time, and a person asked for one place where everything that happened across their notebooks is read and filtered (#602), the reads of the agents and the Work sessions included, neither of which is an entry of the trail.
- **Decision:** `GET /audit/timeline` answers `GetTimeline` (`services/audit/src/application/timeline.ts`) over a list of sources, one per notebook, that the composition root builds on every page (`apps/core-monolith/src/timeline.ts`): the notebooks of the subscription the person reads, each notebook shared with them and open under the subscription that owns it, and for the owner every notebook the subscription ever had that is gone. Each source answers lines from three stores: the trail by `GSI1` (`NOTEBOOKACT`), the Work sessions by their pointer, and a copy of each read of an agent that `DynamoActivityLog` keeps beside the two-minute entry of the graph, at `READ#{instant}#{ulid}` in the notebook's partition of `mv-discovery`, with a TTL of 90 days. The page merges them newest first, filters by kind, who, profile and session, and pages by the instant and identifier of its last line. A deleted notebook is found in `S#{subscriptionId}#NOTEBOOKLIFE`, one item per notebook, written by the consumer of the trail with each entry of the notebook that names it. The query, its filters and its cursor are one module of the published language, `packages/contracts/src/api/audit-timeline.ts`.
- **Rationale:** the trail is append-only by IAM, so an index by subscription would leave every entry already written without its key; a source per notebook reads the existing index and keeps the reach a question of Access and Knowledge, asked anew on every page. A read is not a change, so it stays out of the trail (INV-06), in the subscription of the notebook it was made in.
- **Consequences:** a page reads every notebook it covers over its period, so with no period it reads the last 90 days. A notebook purged before the registry existed is not listed among those gone. A read made in a notebook shared with somebody is kept in the owner's subscription, where its notebook is.
- **Date:** 2026-12-04. **Status:** Accepted. **Origin:** #602.
