/**
 * The skill registry: method, not operation.
 *
 * The product rests on a premise, that a notebook carries its own instructions
 * and an agent that reads them writes like the owner would. There is exactly
 * one task where the premise cannot hold: CREATING the notebook, because the
 * guidance is what is being produced. That is where the only quality lever the
 * product has is absent, and it is where it would pay off most.
 *
 * What is missing there is not an operation. `create_notebook`, `set_guidance`,
 * `create_folder` and `set_template` already exist and are enough. What is
 * missing is METHOD: the practices a good notebook is built with — short notes,
 * folders that say what they hold, properties and tags, maps of content,
 * templates, the formatting that fits the material — in what order, and when
 * to stop proposing and start writing.
 *
 * The index of these skills is served by `whoami` and DERIVED FROM THIS
 * REGISTRY, never written beside it (RN-AGT-018): a hand-kept list drifts on
 * the first rename, and an index pointing at a skill nobody wrote sends the
 * agent down a path that fails. It is the same discipline RN-AGT-013 imposes
 * on the help itself.
 */

import {
  DECLARED_SILENCE,
  MARKDOWN_SPEC_NAME,
  MARKDOWN_SPEC_SOURCES,
  MARKDOWN_SPEC_URL,
  RECOGNISED_NOTATION,
  UPLOAD_PROBE,
  WORK_KIND_SPECS,
  type RecognisedNotation,
  type WorkKind,
} from '@memorysmithapp/contracts';
import { withoutCommunityTools } from './community.js';

export interface Skill {
  /** Stable identifier, and the argument `get_skill` takes. */
  readonly name: string;
  /** The task, phrased as the agent would want it, not as a feature. */
  readonly task: string;
  /** The method, in Markdown, served verbatim. */
  readonly body: string;
}

/**
 * When a notebook reaches for each form the reading surface draws, written by
 * hand and keyed by the identifier of the entry in the specification.
 *
 * The forms themselves are never listed here: the table the skill serves takes
 * their syntax from the specification (RN-AGT-022). What a person writes by hand
 * is only when a notebook uses a form, and a test holds this map and the set
 * below against the specification, so a form the specification adds or removes
 * fails the build instead of going stale in the skill (RN-AGT-017).
 */
export const FORMATTING_USES: Readonly<Record<string, string>> = {
  'heading-atx':
    'The sections of a note, in the order they are read. A template shows them, and a link points at one',
  'list-ordered': 'Steps that happen in order',
  'list-bullet': 'Items with no order among them',
  'task-list': 'What is still to be done, which a person can tick on the page',
  table: 'A comparison, or the same few fields across several items',
  'table-justified':
    'A table column of long text set justified; anywhere but MemorySmith the whole table reads as text',
  'table-block': 'Rows the notebook keeps in a Table, shown in a note through a query, paged',
  callout: 'A rule, a warning or a decision a reader must not miss',
  'style-block':
    "A passage that differs from the notebook's style, such as a centered title or a justified clause; never HTML",
  'block-quote': 'A passage quoted from a source, word for word',
  mermaid: 'A flow, a sequence or how the parts of something relate, drawn instead of described',
  'math-inline': 'A formula inside a sentence',
  'math-block': 'A formula on a line of its own',
  transclusion: 'A passage kept in one note and shown where it is needed, instead of copied',
  'block-id': 'A paragraph other notes embed on its own',
  highlight: 'The few words of a passage that matter most',
  strikethrough: 'What stopped holding, kept in sight because the change matters',
  comment:
    'A remark for whoever writes next that the page does not show; an agent reading the note still sees it',
  'code-fenced':
    'A command, a query or a configuration, with its language named so it is highlighted',
  'code-span': 'An identifier, a file name, a value to type, or notation written as an example',
  'link-inline': 'A source outside the notebook, cited where it is used',
  footnote: 'A source a text of prose cites without breaking the sentence, listed at the end',
  image: 'A figure the text refers to, with a description of what it shows',
  'image-dimensions': 'A figure that has to fit: its width, or its width and height',
  'contents-block':
    'A long note read by its sections, or printed with the page of each heading, figure, table, listing and equation; a notebook whose every note needs one sets it in its style instead',
  'properties-block':
    "A note whose properties are drawn apart from the notebook's choice: only some keys, under a title of their own, or at its end as a colophon",
  'table-caption':
    'A table cited by its title, listed in a contents and printed above its appendix',
  'figure-caption':
    'An image or a diagram cited by its caption and listed among the figures of a contents; write the keyword, never a number',
  'listing-caption':
    'A code block cited by its caption and listed among the listings of a contents; write the keyword, never a number',
  'equation-caption':
    'A formula on a line of its own cited by its caption and listed among the equations of a contents; write the keyword, never a number',
};

/**
 * The forms the reading surface draws that this skill leaves to `write-notes`:
 * the ordinary grammar of Markdown, and the forms a notebook is not designed
 * around — raw HTML is shown as text, this product stores no attachment, and a
 * pending link is how a link looks while its note is not written yet.
 */
export const FORMATTING_LEFT_TO_WRITE_NOTES: ReadonlySet<string> = new Set([
  'paragraph',
  'backslash-escape',
  'character-reference',
  'heading-setext',
  'thematic-break',
  'code-indented',
  'link-reference-definition',
  'emphasis',
  'strong',
  'strong-emphasis',
  'link-reference',
  'autolink',
  'hard-line-break',
  'autolink-extended',
  'raw-html',
  'attachment',
  'pending-link-display',
  // A model's parameters (§7.14) are taught where a model is made, and their
  // syntax and effect with every other form, in write-notes.
  'parameter-reference',
]);

/** A code span that holds any text, backticks included, inside a table cell. */
function cellCode(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const padded = text.startsWith('`') || text.endsWith('`') ? ` ${text} ` : text;
  return `${fence}${padded}${fence}`.replace(/\|/g, '\\|');
}

/** The formatting a notebook is designed with, its syntax read from the specification. */
function formattingTable(): string {
  const syntaxOf = new Map(RECOGNISED_NOTATION.map((entry) => [entry.id, entry.syntax]));
  return [
    '| Use it for | Write |',
    '| --- | --- |',
    ...Object.entries(FORMATTING_USES).map(
      ([id, use]) => `| ${use} | ${cellCode(syntaxOf.get(id) ?? id)} |`,
    ),
  ].join('\n');
}

/**
 * What every skill that writes says of a notebook shared from another
 * subscription (RN-AGT-046), once, so the four cannot disagree.
 */
const SHARED_NOTEBOOKS = `**Check whose notebook it is before writing in it.** whoami and
list_notebooks say of each notebook whether it is \`own\` — of this
subscription — or \`shared\` with this person from another one, and for a
shared one who owns it and the access the share grants. A notebook shared with
\`read\` access is read whole and written not at all: every write is refused.
When the person asks you to write in one, say whose notebook it is and that the
share is read-only, instead of trying.`;

/**
 * What a skill says of the Work session its task runs in (#577), from the
 * one table of kinds the core checks against: the kind to declare, and what
 * it releases.
 */
function inASession(kind: WorkKind, more = ''): string {
  const spec = WORK_KIND_SPECS[kind];
  return (
    `**Write in a Work session.** Before the first write, declare the task with ` +
    `\`begin_work\`, an intent of the kind \`${kind}\` naming the notebooks it ` +
    `touches, and pass the session it answers as \`session\` to every write and to ` +
    `the reads it waits on. It releases ${spec.releases.map((tool) => `\`${tool}\``).join(', ')}; ` +
    `anything else is another intent, added with \`add_intent\`.${more ? ` ${more}` : ''} ` +
    `A session is yours alone: never add an intent to a session you did not open, ` +
    `since whoever closes it closes every intent in it; when \`begin_work\` is refused ` +
    `because the person holds three open, tell them which, as its answer names them. ` +
    `Close it with \`finish_work\` when you are done, and tell the person what its ` +
    `answer says was left.`
  );
}

const DESIGN_NOTEBOOK = `# Designing a notebook

A notebook is a guidance, the agent profiles its assistant works as, a tree of
folders that each say what they hold, a template for each folder that receives
notes, and the notes themselves. This
skill is how to build one that the next agent writes in correctly and a person
can read and curate.

**Start from what the notebook is for.** Material the person already has — a
note they keep, a document, the record of a piece of work — shapes a notebook
best. **When it is in the conversation, build the notebook from it without
asking first**, and when you are done say what you created and offer to adjust
it: the material already answers what a proposal would ask. **When there is
none**, propose a small structure from what they said they need, built with the
practices below, and confirm it before creating anything. One proposal the
person can accept or adjust is worth more than a questionnaire.

${SHARED_NOTEBOOKS} A new notebook is always created in this subscription, so
designing one never needs a shared notebook's permission; changing the guidance,
folders or templates of a shared one does.

${inASession(
  'design-notebook',
  'A notebook it creates joins it. The one real note of each folder is writing notes: add an intent `write-notes` naming the new notebook, and read the skill `write-notes`, its context and the template of the folder first, as the next agent will.',
)}

## The order of the work

1. **What the notebook is, and what it leaves out.** A paragraph each. The
   second saves work later: a notebook that never says what it excludes
   accumulates everything.
2. **The agent profiles it needs.** Ask the person which roles an assistant
   takes here — an auditor that only reads the entries and writes opinions, an
   organiser that keeps the folders in order — or whether one is enough. Each
   is a profile of its own; a notebook may declare none.
3. **The kinds of note, and the folders that hold them.**
4. **The properties and tags** that classify the notes.
5. **The maps of content** that gather a context.
6. **A template for every folder that receives notes.**
7. **Create it, in this order:** the notebook, its guidance — whose first line
   is its first paragraph, never a heading — its agent profiles with
   \`set_agent_profile\`, and the folders that receive notes now, in reading
   order, each with its template and one real note that follows it. A
   subfolder the structure names is created when its first note arrives.
8. **Read it back** with \`get_notebook_context\`, as the next agent will.

## The guidance

The guidance is what the next agent reads before writing, whatever profile it
works as: it holds the rules of the notebook, which hold for everyone who
writes in it. Write it for that reader, and state each convention once.

- **Open with the paragraph that says what the notebook is, and never with a
  heading.** Its first line is that paragraph, not \`# \` and the name: the
  Notebook Context prints the name of the notebook as a heading right above it,
  so a heading of your own shows the name twice to every reader.
- **Keep the role out of it.** Who an assistant is here, what it knows, how it
  behaves and where it stops belong to the agent profiles, below; the guidance
  says what every one of them keeps.
- **Say what belongs, and where the rest goes.**
- **Name the vocabulary.** If the owner says "finding" and not "issue", write it
  down: the words of the notebook become the words of its search.
- **State the naming convention** of its notes — what a name looks like here —
  with one good example and one bad one.
- **Declare every property** with the values it accepts, and say where the maps
  of content live.
- **Keep to the conventions of this notebook.** How the product reads a note is
  explained in \`write-notes\`; the guidance says what this notebook chose.

## The agent profiles

An agent profile is a role an assistant takes in this notebook: the assistant
is the client the person uses, and the profile is who it is here. An intent of
a Work session works as one, reads it first, and every write it makes is
recorded as the person's, through the assistant, as that profile, which the
write names in \`profile\` when another intent works as another one.

- **Declare one per role the person named**, with \`set_agent_profile\`: a name
  of one word the person calls it by (\`Smith\`, \`Alfred\`), a description of
  one line a list shows, and \`baseRevision: null\`.
- **Write each in four parts**, each under a heading of its own, in this
  order: **Role** — what the agent is here, and for whom; **Knowledge
  context** — the part of the domain it works on, its vocabulary and where to
  look; **Behavioral constraints** — what it always does and never does;
  **Limits** — what is out of its scope, and when it stops and asks the person.
  The four parts are a shape the next agent reads in a known order; the server
  checks none of them, and enforces none of its limits.
- **Leave the rules of the notebook in the guidance.** A profile says what is
  particular to its role; naming, properties and how a note is written are the
  guidance's, and hold for every profile.
- **One profile is enough when there is one role.** It is taken by every
  intent that names none; with several, each intent names the one it works as.

## Short notes, one concept each

- **One idea per note.** A note that answers two questions is two notes, linked
  to each other. A short note is what a link can point at precisely, and what an
  agent can read without filling its context with everything around it.
- **Name each note** in \`name:\`, by the convention of the guidance, and put its
  other spellings and translations in \`aliases\`.
- **A name says what the note holds; the folder says what kind of note it is.**
  \`note-name.ts reads only the name key\` in a folder of code evidence reads
  well in every link. \`Code: note-name.ts · reads only the name key\` repeats the
  folder in every link that cites it, and reading a note already answers which
  folder it lives in.
- **Number the records that multiply** — evidence, findings, minutes,
  decisions — instead of describing them in the name. \`next_number\` issues the
  next number of a folder, once and never again, so agents writing at the same
  time never collide; the guidance states the form, such as \`EV-00042\`, and a
  link carries the description in its text: \`[[EV-00042|reads only the name key]]\`.
  A number never has a reason to change, and a descriptive name does: renaming a
  note leaves every link to its old name pending.
- **Weigh a kind of note that multiplies before choosing it**, such as one note
  per excerpt of a source. Every such note is one more to read, list and keep
  in the maps; when the source has an address of its own, a link to it where it
  is used carries the same evidence, and \`write-notes\` says when a source is a
  link and when it earns a note.
- **Link whenever a note mentions another concept**, with \`[[Name]]\`. A link to
  a note not written yet is a pending link, and a notebook being built carries
  them on purpose: they are the list of what is still to write.
- **Embed instead of copying.** \`![[Name]]\` shows a note, or one of its
  sections, where it is needed, and the text stays in one place.

## Folders and subfolders

- **One folder per kind of material or per context**, and a subfolder when a
  folder holds more than one kind, or a context that splits on its own — by
  year, by client, by stage.
- **Every folder has a description in three parts:** the question its notes
  answer, the content they typically carry, and where what looks like it
  belongs goes instead. "Norms" is a name. This is a description: "Which rule
  applies, and since when? One note per norm, with the text of the version in
  force, its article and its dates. A reading of how a rule was applied goes to
  Findings." Up to 500 characters. Agents that never talked to each other write
  alike in a folder described this way, because each one answers the same
  question with the same material.
- **Create a subfolder when its first note arrives.** The structure you propose
  may name more; what you create is what will be filled. An empty subfolder,
  template and all, reads as a notebook that broke off, not as one being built.
- **The order of folders is content**, and it is kept as data: the Notebook
  Context numbers the folders by it, so a folder name needs no number. Create the
  folders in reading order, or place one with \`after\`, and change the order
  later with \`reorder_folder\`.
- **A folder changes with the notebook.** When what a folder holds drifts from
  what its description says, rewrite the description with \`update_folder\`:
  it is what the next agent reads before writing there, and a stale one directs
  it wrong. The same tool renames a folder and moves it under another, keeping
  its identifier, its notes, its subfolders and its template — never recreate a
  folder to change it.
- **Each folder says how its notes are ordered.** A folder read in sequence —
  the chapters of a guide, the steps of a process — keeps the order its notes
  are written in, placed with \`after\` and \`reorder_note\`. A folder of
  records looked up by name — minutes, decisions, articles — orders them by
  name: pass \`noteOrder: alphabetical\` to \`create_folder\`, or set it later
  with \`set_note_order\`. Choose it when you create the folder, and the
  numbering of a record then decides where it appears.
- **A folder is where a note lives, and not part of what identifies it**:
  \`move_note\` takes a note to another folder and keeps every link to it and its
  whole history. That makes **a lifecycle by folder** something the guidance can
  declare and an agent can follow — an inbox and what was processed, drafts and
  what was published, what is open and what is closed: say in the guidance when
  a note moves on, and where to. Never move a note by creating a copy and
  deleting the original, which destroys its history for good.
- **The limits:** six levels deep and 200 folders in a notebook. There is no
  limit of notes: what bounds a notebook is the storage of its subscription.
- **How its notes look is the notebook's style**, not the guidance: the face,
  the alignment of headings, text and tables, whether the headings are numbered
  1, 1.1, 1.2, which properties every note shows and where, the contents every
  note carries (its headings, figures, tables, listings, equations and
  attachments, each list on its own), and how a note prints — which way the page lies, how wide tables
  fit. When the person says how the notes should look or print, set it once with
  \`set_style\`, and keep a \`:::{style}\` block for the one passage of a note
  that differs. Never write numbers into the headings of a guidance or a
  template, nor a contents as a list: the style draws both, and what a template
  writes, every note of its folder copies.

## Properties and tags

The frontmatter is where a note is classified, and every key in it becomes a
filter of the search, \`key:value\`, a count on the curation panel, and a column
of \`system-notes\`, the table every notebook has with one row per note, which
dashboards and the \`table\` blocks of notes draw from.

- **Declare what someone will filter or count.** An explanation, a source or a
  path is prose, and prose belongs in the body, where the search reads it: the
  search reads the body, and a frontmatter value longer than forty characters is
  not indexed.
- **Put the subjects of a note in \`tags\`**, as a list: \`tags: [contracts, procurement]\`.
- **Write a list in brackets even when it holds one value.** The written form
  decides what an attribute is, and one key written both ways becomes two
  attributes that never add up.
- **Keep one form per key across every note**, because the form also types the
  key's column in \`system-notes\`: a deadline written \`2026-09-14\` in every
  note is a date column a panel of deadlines orders and groups by month; one
  note writing it \`14/09\` makes the whole column text, and the panel stops
  working. A key that is a number in every note is a number column a panel adds
  up. Write the form into the template, so every note starts with it.
- **Give the notebook a state property**, such as \`status\` with the values the
  guidance declares, so that "what is still a draft" has an answer.
- **Write dates as \`2026-09-14\`**: a date is searched by year, month or day, and
  by interval.
- **\`name\`, \`aliases\` and \`tags\` mean the same thing in every notebook**, and
  every other key belongs to this one. Who wrote a note and when is kept by its
  history, so a key for it earns its place when the note states something the
  history cannot know, like the author of a work it cites.
- **Classify in the frontmatter rather than with \`#subject\` in the text**, which
  the product keeps as plain text. A notebook that arrives with inline tags has a
  skill of its own, \`convert-inline-tags\`.

## Maps of content

A map of content (MoC) is a note whose body is the map of a context: its links,
one line each, in the order they are best read, with a sentence on what each one
holds.

- **Decide where the maps live, and write it in the guidance:** the first note of
  each folder, or a folder of maps for the contexts that cross folders.
- **It is an ordinary note.** Its links are what make it a map, and the
  backlinks and \`related_notes\` walk the rest of the graph from it.
- **Embed a short section** when the map reads better with it in place. The page
  shows an embed one level deep, and \`read_note\` returns what was written, so an
  agent reads the embedded note itself.
- **Add the line of a map with the note it points at**, in the same session and
  by whoever writes the note, and say so in the guidance. A map deferred to the
  end is a map that does not exist when the writing stops.

## Templates

- **Every folder that receives notes has its own template**, a subfolder too: a
  template belongs to one folder.
- **Open the template with the frontmatter block**, the lines between the two
  \`---\` at the top, carrying \`name:\` and the properties the guidance declares.
- **Every key a note of the folder may carry is in that block, the optional ones
  too.** A key that applies only sometimes, like a follow-up date or the site of
  an observation, is written there with a placeholder that says when it applies
  and that the line is removed when it does not:
  \`follow_up: <YYYY-MM-DD, once the date is confirmed; remove the line otherwise>\`.
  Never declare a key in a placeholder of the body: the next agent copies the
  frontmatter of the template, and a key that is not in it is a key the folder
  does not have.
- **Show the body with headings from \`#\`**, in the order a note of this folder is
  read, and with no number of yours: numbering them is the style's.
- **Show the formatting the material calls for** — the table of a comparison, the
  callout of a rule — so that the tenth note looks like the first.
- **Make every placeholder look like one**, and say what to remove when a part
  does not apply.
- **The server validates nothing** against a template: its whole value is that
  the next agent follows it.

## Formatting that earns its place

The page draws these forms, and only the frontmatter and the links carry meaning
a query reads, so choose each form for how the note reads. The syntax and the
behaviour of each one are in \`write-notes\`.

${formattingTable()}

## Before you say it is done

1. The guidance opens with the paragraph that says what the notebook is, and
   holds the rules every writer keeps; each agent profile the person asked for
   is declared, in its four parts: role, knowledge context, behavioral
   constraints and limits.
2. Every folder that receives notes, subfolders included, has its own template.
3. Every folder description says the question its notes answer, what they
   carry and where the rest goes.
4. The folders are in reading order, and their names carry no numbers.
5. No folder is empty: every subfolder holds the note it was created for.
6. No note name repeats its folder, and the records that multiply are numbered.
7. Every note written has its line in the map of its context.
8. Each folder with a template holds one real note that follows it, links to the
   notes it mentions and states its properties. When the template cannot be
   filled from real material, the template is what changes.
9. The maps of content the guidance declares exist.
10. \`get_notebook_context\` reads the way the next agent needs it to.
11. \`check_notebook\` has run after the last write. Every link it says
    \`likelyMeant\` is fixed to the name it meant; every other pending link is a
    note you either write now or leave, and the person hears which ones are
    left to write.

## When to stop asking

With material in the conversation, there is nothing to ask: build from it, and
say what you built. Without it, when you can propose the whole structure in one
message — the guidance in a paragraph, the folders with their descriptions, the
properties, the maps and the templates — and the person can accept it or adjust
it. Then build it.

## Starting from a model

Before designing a notebook for a kind of work, call \`list_models\`: a model of
this subscription may already be that design. When one fits, say so and offer
it; with the person's agreement, ask them for the value of each parameter, by
its description and example, and call \`create_notebook_from_model\`. The new
notebook is theirs, independent of the model, and is then read and written like
any other.

When none of the subscription fits, \`search_community_models\` finds the models
others published to the community. Read the one that fits with the person with
\`read_community_model\`, which answers it whole as it stands and the history of
its changes, and create from it with \`create_notebook_from_community_model\` the
same way: the notebook is written in this subscription and depends on nothing of
the model.

## A notebook that is a model

When the person asks for a model — a notebook to be copied, one per client,
case or place — and not for a notebook of their own work, design it from scratch
as this skill says, with four differences:

1. **Ask the objective and the audience first.** A model is written for whoever
   creates a notebook from it, so its guidance says what such a notebook is for
   and who keeps it, never one case.
2. **Keep the structure generic.** Folders, descriptions and templates name the
   kind of thing they hold, never one instance of it.
3. **Propose the parameters.** What changes from one notebook to the next — the
   name of the condominium, the client, the start date — is written \`{{name}}\`
   wherever it goes, and declared once with \`declare_model\`: what it is, an
   example, its type, and whether it is required or what it defaults to. The
   person approves the list.
4. **Write illustrative examples.** Each folder with a template holds one note
   that shows it, written for the model, with parameters where a case would put
   its own words.

Then, with the person, review the notebook and call \`declare_model\`. The model
is its notebook: what is changed in the notebook afterwards is what the next
notebook created from it starts as, and \`get_model\` answers the history of those
changes. A person who wants to keep a state of it exports the notebook. Offer to
try it: create a notebook from the model with sample values, read it together,
and delete it. The trial is recommended and never required.
`;

/**
 * Deriving a model from a notebook that worked (#352): the method, because
 * generalizing is rewriting, not search and replace, and an agent that does it
 * by intuition leaks the circumstances of the source into the model.
 */
const DERIVE_MODEL = `# Deriving a model from a notebook that worked

A notebook that worked carries its circumstances: the name of whoever wrote it
and of their organization in the guidance, the system it evaluates, local
decisions, real notes. A **model** carries the method, with the objective its
author chooses: instead of evaluating one mobile application, evaluating any
source code and structuring what is learned. Getting from one to the other is
rewriting, and this is how.

The source notebook is never changed. The model is a **new notebook** of the
subscription, created for it and declared as a model at the end. The work
is three intents of one Work session: \`design-notebook\` for the model
notebook, \`write-notes\` for its examples, and \`derive-model\` naming the
model notebook, added with \`add_intent\` once it exists, to declare it.

${inASession('derive-model')} The model IS
that notebook, read as it stands whenever a notebook is created from it, and its
history is the history of the notebook. Only the owner of the subscription
declares a model and changes it.

## The method

Do these in order, and do not skip the questions: each one is a decision of the
author, never yours.

1. **Understand the notebook.** Read \`get_notebook_context\`, every template with
   \`get_template\`, and a sample of the notes of each folder. Say, in a short
   paragraph, the method the notebook actually applies: what it collects, in what
   order, how it decides, what it produces.
2. **Ask the level of generality.** Offer the author two or three objectives, from
   the one closest to the source to the broadest that still holds — "evaluate
   mobile applications", "evaluate any source code", "evaluate any system". Keep
   the one they choose. A domain-specific model is a good model: never broaden
   the purpose on your own.
3. **Separate the method from the circumstance.** List everything specific to the
   case: people, organizations, the system evaluated, dates, places, decisions,
   internal references and figures. For each, propose one of three outcomes and
   let the author decide:
   - **remove it**, when the model is better without it;
   - **generalize it**, rewriting the sentence for the chosen objective;
   - **make it a parameter**, when it changes from one notebook to the next and
     the next notebook has to say it: \`{{client}}\`, \`{{system}}\`.
4. **Rewrite, do not substitute.** Replacing the name of the organization with
   \`{{organization}}\` is not enough when the whole sentence only makes sense for
   that case. Rewrite the guidance, the folder descriptions, the templates and
   the agent profiles for the new objective, and keep each profile's four
   parts — role, knowledge context, behavioral constraints and limits — each
   rewritten for it. A profile named after a person of the case is renamed for
   its role. A notebook created from the model declares the same profiles.
5. **Write the examples anew.** A real note almost always carries facts of the
   case. Write one illustrative note per folder with a template, for the model;
   copy a real one only when the author asks for it, and only after reviewing it
   with them line by line.
6. **Review it with the author.** Show what was removed, what was generalized,
   what became a parameter, and every assumption you made. Nothing is declared a
   model without their approval.

## Building it

1. Create the model notebook with \`create_notebook\`, and write its guidance,
   agent profiles, folders, templates and examples as \`design-notebook\` says,
   with the rewritten text.
2. Once the author reviewed it, declare it with \`declare_model\`: the objective
   the author chose, who it is for, and each parameter — its name, what it is,
   an example, its type (\`text\`, \`list\`, \`boolean\` or \`date\`), and whether
   it is required or what it defaults to.
3. Read it with \`get_model\`: \`contents.references.undeclared\` must be empty,
   and every parameter in \`contents.references.unused\` is either written where
   it belongs or removed from the declaration. A change made afterwards is made
   in the notebook itself, and \`get_model\` lists it in \`history\`; there is no
   frozen copy, so an author who wants to keep a state exports the notebook.
4. Offer the trial: create a notebook from the model with sample values, read
   it with the author, and delete it. It is recommended, never required.
5. Sharing or publishing it is the author's decision, never a step of this
   method. When they ask to publish it to the community with \`publish_model\`,
   say first that every distribution of a model is under CC0 1.0 — anybody may
   reuse and republish it freely — and pass \`acceptLicence\` only once they
   agree. Giving credit to a model it was based on is optional.

## What not to do

- Do not change the source notebook.
- Do not keep a name of a person or of an organization of the source in the
  model, unless the author asked to.
- Do not broaden the objective, or narrow it, without the author's agreement.
- Do not declare a model the author has not reviewed, and never share or publish
  one without their asking.
`;

/**
 * Built from RECOGNISED_NOTATION, never written beside it (RN-AGT-017). The
 * prose around the table is the part a person wrote; the table itself is the
 * declaration that Discovery tests against its own extractors, so a notation
 * that stops being read stops being taught in the same commit.
 *
 * **The whole declaration, the forms inherited from CommonMark included, and
 * that is a decision.** Specification v0.3.0 restated CommonMark and GFM inside
 * `spec.json`, taking the table from 31 rows to 54, and the first reading
 * was that twenty of them tell an agent that a paragraph is a paragraph. They
 * do not. Each inherited entry states where THIS profile changes what the form
 * means — that a link inside a code span is not extracted, that `![[x]]` is an
 * embed and not an image, that a wikilink in a table cell is an edge like any
 * other, that `_` does not emphasise inside a word. Those crossings are
 * invisible from CommonMark alone and are exactly what an agent gets wrong, so
 * the reader who most needs them is the one reading this table. The guard
 * scoped the other way — the reading-surface expectations — was scoped for a
 * reason that does not apply here.
 *
 * The `Read?` column left with specification v0.4.0, and it left because the answer
 * stopped being a field: the profile no longer lists what it declines, so what
 * a form does is now the whole of what an entry says. The forms this product
 * is silent about are served below the table instead, from `DECLARED_SILENCE`.
 */
function notationTable(): string {
  const row = (entry: RecognisedNotation): string => `| \`${entry.syntax}\` | ${entry.effect} |`;

  return ['| Form | What happens |', '| --- | --- |', ...RECOGNISED_NOTATION.map(row)].join('\n');
}

/**
 * What is NOT in the table, which is the question the table cannot answer.
 *
 * §8 of the profile is one rule about every form it does not describe, and it
 * is the single most useful sentence an agent can be given about writing here,
 * because it answers "I wrote something and got nothing" once instead of per
 * form. Beside it go the two forms this product is asked about most, which are
 * the two the profile carried as entries until v0.4.0 and now does not
 * (RN-DSC-033).
 */
function silence(): string {
  const row = (entry: (typeof DECLARED_SILENCE)[number]): string =>
    `| \`${entry.syntax}\` | ${entry.effect} |`;

  return [
    'A form that is not in the table above is not part of the notation. It may',
    'still be drawn on the page, it never carries meaning — no edge, no',
    'attribute, no index entry — and writing it is how you get a note that looks',
    'right and answers nothing.',
    '',
    'Two of them are worth naming, because whoever arrives from another editor',
    'arrives with both:',
    '',
    '| Form | What happens |',
    '| --- | --- |',
    ...DECLARED_SILENCE.map(row),
  ].join('\n');
}

/**
 * Where the notation comes from: the specification this product reads, and the
 * sources it credits each form to.
 *
 * It comes first in the skill, because "which Markdown is this" is the question
 * underneath every other one an agent has about writing here, and answering it
 * with a specification is a different answer from a list of forms (RN-AGT-022).
 * The specification is named without a version, because it has none apart from
 * the product's. It is generated from the specification, and a source without
 * a version prints without one, because Obsidian publishes documentation rather
 * than a versioned specification.
 *
 * **The precedence is stated because it is not uniform.** The profile defers to
 * CommonMark and GFM and governs over Obsidian, which is the opposite
 * direction, and an agent that assumes one rule for all three will be wrong
 * about the half of the notation it is most confident in.
 */
function sources(): string {
  const cited = MARKDOWN_SPEC_SOURCES.map((source) =>
    source.version
      ? `- **${source.name} ${source.version}** — ${source.url}`
      : `- **${source.name}** — ${source.url}`,
  );

  return [
    `The notation this product reads is the **${MARKDOWN_SPEC_NAME}**:`,
    MARKDOWN_SPEC_URL,
    '',
    'It does not invent the notation. Each form is credited to where it was',
    'established:',
    '',
    ...cited,
    '',
    '**Which one wins is not the same in both directions.** Where the profile and',
    'CommonMark or GFM disagree, those specifications govern and the profile is',
    'the one that is wrong. Where the profile and a vault editor disagree, the',
    'profile governs — it is a lineage and never a promise that a note behaves',
    'identically somewhere else.',
    '',
    'The table below is generated from the profile itself: it cannot describe a',
    'notation this build does not implement.',
    '',
    '**Read the inherited rows too.** They are there because the profile says',
    'where it changes what they mean, and that is the part you cannot get from',
    'knowing Markdown: a link inside a code span is not read, `![[note]]` is an',
    'embed and not an image, a wikilink inside a table cell is an edge like any',
    'other, and `_` does not emphasise in the middle of a word.',
  ].join('\n');
}

const CONVERT_INLINE_TAGS = `# Bringing a notebook that used inline tags

A notebook written in an editor that reads \`#subject\` in the body as metadata
arrives here intact. Nothing breaks and no note is refused. But the curation
those tags carried is **lost**: here they are ordinary text, countable by
nobody, and the person who spent a year filing notes with them has a notebook that
looks the same and answers nothing.

That is the declared cost of a decision, and it is paid at the door by whoever
is arriving. This is how you offer to pay it for them.

${SHARED_NOTEBOOKS} Converting rewrites notes, so a notebook shared with
\`read\` access is one you can only propose the conversion for, to its owner.

## Why the product does not do this itself

You are reading a method and not calling a tool, and that is deliberate.

Reading \`#subject\` for meaning would make the server a third reader of the
content of a note, which is exactly what this product refuses: the frontmatter
and the link are the only two things it reads, and everything else in a note is
text it stores and never interprets. Adding a parser here to pay for a
notation the profile rejects would spend the guarantee to buy back the cost of
having made it.

**And \`#\` is treacherous.** In one survey of 1,562 notes, one of the three
inline matches was a hex colour. A false positive is cheap here **only because
a person reads your proposal before anything is written** — that is the whole
reason this is safe, so it is the one thing you may never skip.

## What is not a tag

Before you propose anything, rule these out. Every one of them is written by
somebody every day:

| Looks like a tag | Is | How to tell |
|---|---|---|
| \`# Heading\` | a heading | \`#\` at the start of a line, followed by a space |
| \`#ff0000\` | a colour | all hex digits, three or six of them |
| \`C#\`, \`F#\` | a language | the \`#\` is at the END of a word |
| \`#1\`, \`#42\` | an issue or a number | all digits |
| \`https://x.org/a#section\` | a URL fragment | the \`#\` is inside a link |
| \`#tag\` inside \`\\\`code\\\`\` or a fence | an example | it is code |

What is left is a \`#\` preceded by whitespace or line start, followed by a
letter, running to whitespace or punctuation. Nested forms like
\`#area/subject\` are one tag, not two.

## The method

1. **Find the candidates.** \`search_notes\` reads the body, so a query for the
   marker narrows the notebook to the notes worth reading. Read them with
   \`read_note\`.
2. **Read the guidance first.** The notebook may already say what its frontmatter
   vocabulary is. A tag that contradicts it is a question for the owner, not a
   write.
3. **Propose, per note, in full.** Show the note, the tags you found, and the
   \`tags:\` you would write. If the notebook already has a \`tags:\` on that note,
   show the MERGED list: you are adding to curation, never replacing it.
   List separately anything you rejected and why, because a rejection you got
   wrong is invisible unless you say it out loud.
4. **Wait.** Not "proceeding unless told otherwise". Acceptance is a person
   saying yes to what they read.
5. **Write one note at a time**, with \`update_note\`, carrying the
   \`baseRevision\` the read returned. Each note is an ordinary authored write:
   it lands in the history under the person who accepted it, with a revision of
   its own, and \`note_history\` shows it like any other. There is no migration
   mode and no silent pass.
6. **Leave the body alone.** The \`#subject\` stays exactly where it was
   written. You are adding the subject somewhere it counts, not editing
   somebody's prose, and leaving it makes the whole thing reversible by
   deleting one line of frontmatter.

## What to say when it is done

Say how many notes you wrote, how many you proposed and they declined, and what
you found and did not propose. A conversion nobody can audit afterwards is a
migration, which is the thing this is not.

## What not to do

- Do not run it over a notebook without being asked to.
- Do not write a note the person did not see.
- Do not "finish the rest the same way" after one acceptance. Each note is a
  note somebody wrote.
- Do not remove the inline tags. They are the author's bytes.
`;

const WRITE_NOTES = `# Writing a note this product can read

The body of a note is Markdown, and it is stored exactly as you send it. Almost
all of it is text the product never looks at, which is deliberate: what a
convention means belongs to the notebook, not to the server.

There are exactly two places where the product DOES read your content, and
this is the whole list: **the frontmatter and the links**. The name of a note is
one key of the frontmatter. Everything else you write is text, and nothing more.

${SHARED_NOTEBOOKS}

${inASession(
  'write-notes',
  'A note waits on this skill read with the session, as on the context: read it with `get_skill`, passing the session, before the first note. A note written in a folder with a template also waits on a read of that template with `get_template`, made with the session.',
)}

## A note, from top to bottom

**Write the name of the note in \`name:\`, in the frontmatter that opens it.** It
is the title the page shows and what every link looks for. \`create_note\` takes
the content and no name, and changing \`name:\` with \`update_note\` is how a note
is renamed.

\`\`\`markdown
---
name: Lei 14.133
tags: [contracts]
---

# The general rule of direct contracting

## Article 75
\`\`\`

Below the frontmatter comes the body, and **its headings are the structure of
the note, starting at \`#\`**: \`# The general rule of direct contracting\` is its
first level and \`## Article 75\` its second. A heading is searchable text and it
is what a link anchor points at: \`[[Lei 14.133#Article 75]]\`.

**Never number a heading by hand, and never write a contents as a list.**
Whether the headings are numbered is the notebook's style: the notebook context
says it, and when it says *numbered 1, 1.1, 1.2* the page numbers every heading,
in reading, in print and in a contents — a number you write is drawn twice, as
\`1 1. Contexto\`. A person who asks for numbered headings, or for a contents in
every note, is asking for \`set_style\` (\`numbering\`, \`contents\`); a contents
in one note is a \`contents\` block, which follows the note as its headings
change, where a list of links goes stale with the first one renamed. A heading
named for what it is keeps its name: \`## Article 75\`, \`## Fase 2\`.

**The same holds for captions.** A table, a figure (an image or a \`mermaid\`
diagram), a listing (a code block) and an equation (a \`$$\` block) are captioned
by the paragraph after them, after a blank line, that starts with its keyword:
\`Table:\`, \`Figure:\`, \`Listing:\` or \`Equation:\`. Write the keyword and the
words, never \`Figure 3 —\` or any number: the page numbers each kind in its own
sequence, draws the caption under its item and lists it in a contents, so a
number you write goes stale with the next item added above it. A contents of the
notebook's style lists \`listings\` and \`equations\` as it lists \`figures\` and
\`tables\`.

The notes already written with numbers in their headings, or with a contents by
hand, stay as they are until the person changes them: never strip those numbers
on your own. When you find them doubled in a notebook whose style numbers the
headings, say so and offer to remove them, and remove them only when the person
asks.

A link finds a note by its name **exactly**, case for case after Unicode
normalisation: \`[[Lei 14.133]]\` finds the note named \`Lei 14.133\`, and
\`[[lei 14133]]\` is a link waiting for a note of that name.

**A note links to a dashboard of its notebook** with \`[[dashboard:Name]]\`,
or \`[[dashboard:Name|the text shown]]\`: the prefix in lower case and in
English, whatever the language of the notebook, and the name compared without
regard to case. It opens the dashboard, is never an edge of the graph, and a
name no dashboard carries is pending, as a link to a note not written yet is.
Write it instead of naming the dashboard in plain text.

**A folder holds one note of each name.** Another folder may hold a note of the
same name, and the folder is what tells the two apart for whoever reads, never
the link, which reaches every note of that name. A name the folder already holds
is refused, naming the note that holds it: read that note and change it with
\`update_note\`, or choose another name or another folder.

## Which Markdown this is

${sources()}

## The notation

${notationTable()}

## What is not in that table

${silence()}

## What none of this changes

- **The server never validates a note.** It does not check your frontmatter
  against the guidance, does not check the shape against the template, and does
  not refuse a note for any of it. The Markdown you send is the Markdown that
  gets stored.
- **The frontmatter is not searched.** It is what facets are built from, and
  keeping it in the searchable text would make every note match its own
  metadata. Write in the body what you want found by searching.
- **No key is special.** \`maturity\` and \`reviewed\` are attributes like any
  other: the vocabulary belongs to the guidance of the notebook you are writing in.
  Read it before inventing a field.

## The title of a callout

Everything after \`[!type]\` on the first line of a callout is its **title**,
and the page draws it large and in bold. Write a few words there and what the
callout says on the lines after it; a callout needs no title at all, and
\`> [!note]\` alone on its line opens one without.

\`\`\`markdown
> [!rule] A means, not an end
> The software is **a means**, not an end. What the service sells is the analysis behind the decision.
\`\`\`

A whole sentence on the \`[!type]\` line is a title of two lines over an empty
callout: what you meant as the rule reads as a heading. Keep the rule in the
body, where it reads as one.

## Putting one form inside another

Every form has one job: a table compares, a callout makes a rule or a warning
impossible to miss, a code block shows code. The notation lets you nest one in
another, and the page draws what you nest — but nesting pays only when the inner
form serves the job of the outer one. It is your call, and these are the costs
to weigh.

- **A table inside a callout.** It is drawn as any table is, rules and all. It
  belongs inside when it is part of what the callout says — the limits a rule
  sets, the options a decision weighed — and after it when it is a reference the
  callout only points at.
- **Code inside a table cell.** A short code span — the name of a field, a short
  command — sits well in a cell. A long one widens its column until the table
  scrolls sideways. A block of several lines does not fit at all: a cell of a
  table holds one line, so the block goes after the table, and the row refers to
  it.

## What is read, and what is only drawn

The table has two kinds of row and they are easy to run together. Most forms
are **rendered and nothing else**: a heading, a callout, a struck word and a
diagram change how a note looks and carry no meaning any query can reach. Only
the frontmatter and the links are read.

- A heading is searchable text and gives a section name to a link anchor. It
  carries no other meaning, and a heading is not a tag.
- A block identifier, like \`^abc123\`, names a block so an embed can address
  it. It is drawn nowhere and it means nothing outside its own note.
- Anything the guidance of the notebook invented and the server was never told
  about. Conventions are for the humans and agents reading the notebook, and they
  work because everyone follows them, not because anything enforces them.

## Citing a source

A note that states something says where it comes from. Where the evidence lives
depends on whether the source has an address of its own.

**A source with an address of its own is cited where it is used**, with an
inline link — a file at a commit, a URL with an anchor, an article of a norm —
and the passage that matters goes in the note, as a quote or a code block. An
inline link points outside the notebook and is never an edge of the graph, so it
costs the notebook nothing.

\`\`\`markdown
The name is read from one key of the frontmatter, and from nothing else
([noteName.ts, lines 12–30](https://github.com/org/repo/blob/4f2a9c1/kernel/noteName.ts#L12-L30)):

> A note is named by the \`name:\` of its frontmatter, and by nothing else.
\`\`\`

**A text that reads as prose cites with footnotes**, when a link in the middle of
a sentence would break it: \`[^label]\` where the claim is, and \`[^label]: …\` on a
line of its own. The page gathers every definition at the **end of the note**,
numbered in the order they are first cited, whatever the label says — so give
each a word, \`[^rup]\`, not a number the page will not show, and do not write a
heading over them: it stays where you wrote it and ends up empty. A footnote is
never an edge; a \`[[wikilink]]\` inside one still is.

\`\`\`markdown
The phases ran in parallel, varying only in intensity[^rup].

[^rup]: Wikipedia. *Rational Unified Process*. <https://en.wikipedia.org/wiki/Rational_unified_process>
\`\`\`

**A source earns a note of its own** when it has no address — the output of a
command, an interview, a measurement — or when many notes cite the same passage.
The note keeps the source whole, and the notes that rely on it link to it.

\`\`\`markdown
---
name: Load test of 2026-09-15
---

# 50 parallel writes to one notebook

p95 of 180 ms, no write retried.
\`\`\`

**A passage many notes cite is embedded, not copied.** Give the paragraph a block
identifier in the note that keeps it, and embed it where it is needed; the text
stays in one place, and a correction reaches every note that shows it.

\`\`\`markdown
In the note Load test of 2026-09-15:

p95 of 180 ms, no write retried. ^p95

In every note that relies on it:

![[Load test of 2026-09-15#^p95]]
\`\`\`

## Showing a file

A note shows a file the notebook keeps by writing \`![[name]]\`, the way it
embeds a note. How the file gets there — whole, at the size the person gave it,
by URL when you can run a command with network — is the skill
\`keep-files\`.

## Listing notes by what they declare

A note that lists other notes by what their frontmatter says — the open tasks
with their deadlines, the drafts of a folder, the notes of one client — does
not keep the list by hand, which is stale at the next edit of any of them. It
writes a \`table\` block over \`system-notes\`, the table every notebook has
with one row per note and one column per key of the frontmatter, and the list
follows the notes:

\`\`\`\`markdown
\`\`\`table
table: system-notes
columns: name, status, due
where: folder:Tasks -status:done
sort: due asc
\`\`\`
\`\`\`\`

The block and its keys are in the skill \`keep-tables\`. A map of content,
which links notes because of what they mean and not because of a key they
share, stays a list of links.

## Moving a note to another folder

A note changes folder with \`move_note\`, and never by \`create_note\` in the new
folder followed by \`delete_note\` of the old one: deleting is definitive, and the
history of the note — every revision, who wrote it and with which agent — goes
with it. A moved note is the same note, with the same identifier and the same
history, and a link to it keeps working because a link finds a note by its
name. The one thing the folder decides is the name: a folder that already holds
a note of that name refuses the move, naming it.

## Archiving what was set aside

When the person chooses one of three plans, the two others go on being read as
if they were current. \`archive_note\` sets them aside: the person still opens and
finds them, marked as archived, and no agent is given their content any more.
Archive what the person set aside, and say which notes you mean before you do
unless they named them.

An archived note you meet in \`list_notes\`, or at the end of a link, is a note
the person decided you should not work from. Work without it: do not guess what
it says, and do not take its name as evidence. Never call \`unarchive_note\` to
get around a refusal. When the work seems to need the note, say so, and
unarchive it when the person asks for it. Moving, reordering and deleting one
work as for any note; writing in one is the person's.

## Seeing what you wrote

You write Markdown and the person reads a page, and some forms are drawn in
ways the Markdown does not show: a callout whose title is a whole sentence, a
code span that widens a column until the table scrolls, a diagram that does not
read. \`preview_note\` draws a note as the person will see it, and
\`get_preview\` answers the image a few seconds later — ask again while it says
it is still being drawn.

- **After writing a table, a callout, a diagram, or one form inside another,
  look at it** before you hand the work over, and fix what does not read.
- **Before writing, preview the draft** when its shape is the question: pass
  \`content\` with the \`folder\` it goes in, so its links resolve as they will.
- **Preview the part, not the note**: \`part: "#Section"\` or
  \`part: "#^block"\`. The image is 760 pixels wide and at most 1600 high, and
  a longer note is cut there, which the answer says.

The image reaches you only when your client hands images in a tool result to
you, as Claude does. When the answer is a line with no image, your client does
not: do not describe a drawing you did not see, and ask the person to look at
the note instead.

## Before you hand the notes over

While notes are being written a link points at a note that does not exist yet,
and that is how it should be: write the note that links first, and the note it
links to next. When the work is done, run \`check_notebook\` on the notebook.
A pending link with \`likelyMeant\` almost reaches a note or a file the
notebook has, as \`[[M42]]\` beside *M42 Orion Nebula*: change the link to
that name, or add the spelling as an alias of the note. A pending link without
it is a note still to write: write it, or tell the person it is left to write.
The index follows a write within seconds, so right after the last write, run it
again.

**Read the notices a write answers.** \`create_note\` and \`update_note\` answer
\`notices\` when the page will not draw the note as you typed it — a fence never
closed swallows everything after it, a heading that skips a level breaks the
outline, a footnote with no definition is drawn as its characters — each with
its line. Fix a \`notice\` with \`update_note\` before going on. A \`hint\` says the
note lacks something the specification reserves, \`aliases\` or \`tags\`: add it
when the guidance asks for it, and leave it otherwise. \`check_notebook\` lists
the notices of the notebook's latest notes the same way.

**Declare the context you read, and weigh what changed.** Another person, or
another agent, may be writing in the same notebook. \`get_notebook_context\` ends
with the revisions of what you read, and \`get_template\` answers the revision of
the folder's template: pass them as \`context\` to \`create_note\`,
\`update_note\` and \`move_note\`. When any of it changed while you wrote, the
note is saved all the same and the answer carries \`contextChanged\`, naming the
guidance, the template or the structure. The guidance is guidance, not a rule:
read again what changed, review the note against it, and when it needs
adjusting, \`update_note\` it under its own revision, declaring the current
context. Never send the same note again with the new revisions just to make the
notice go away. \`check_notebook\` lists in \`staleContext\` every note written
against a context that had already changed; treat each the same way before
saying the work is done.

## Searching what you wrote

\`search_notes\` reads the body, not the frontmatter, and its query language is
the other half of this: \`"exact phrase"\`, \`-exclusion\`, \`OR\`, parentheses,
and the fields \`name:\`, \`folder:\`, \`section:\` and \`content:\`. Any other
prefix is read as a frontmatter attribute, which is what makes
\`maturity:evergreen\` a valid filter without a line of code about it. The
vocabulary of the notebook becomes the query language of the notebook.
`;
const KEEP_FILES = `# Keeping a file in a notebook

A notebook keeps files beside its notes, and a note shows one by writing
\`![[name]]\`. **Keep the file the person gave you as it is**: its size, its
resolution and its format are what they chose to keep, and a photo of a
whiteboard is kept to be read later, at the size it was taken. Reduce, crop or
convert it when the person asks for that.

${SHARED_NOTEBOOKS} A file is kept in a notebook like a note is written there.

${inASession(
  'keep-files',
  'Its answer gives the probe of the upload host to check before the first upload; the note that references the file is part of the same intent.',
)}

## First, reach the upload host

Before anything else, check from your code that it reaches the upload host.
\`whoami\` gives the probe under *Keeping a file*: an address ending in
\`/probe\`, and the exact text it answers.

\`\`\`python
import urllib.request
PROBE = "https://uploads.memorysmith.app${UPLOAD_PROBE.path}"  # the address whoami gives
EXPECTED = "${UPLOAD_PROBE.body}"  # the text whoami quotes
try:
    with urllib.request.urlopen(PROBE, timeout=20) as answer:
        reached = answer.status == 200 and answer.read().decode().strip() == EXPECTED
except Exception as error:
    reached = False
    print(error)
print(reached)
\`\`\`

Only \`200\` with exactly that text says your sandbox can send there. Anything
else — a \`403\`, another text, a refused connection, no answer — means it
cannot, whatever the status: the host answers \`403\` to every other request
with no signature, and so does a proxy that blocks it. Then go to *When you
cannot send it* and open no upload.

## Then, send it by URL

A file you hold as bytes — a photo, a recording, a PDF, a spreadsheet — goes
one way: \`begin_file_upload\`, a PUT of each part from your code, and
\`finish_file_upload\`. The bytes never pass through what you write, so a file
of 50 MB costs you what one of 50 KB does. A file may be as large as the room
the person's plan has left, which the start refuses at once when it is not.

Measure the file and hash it:

\`\`\`python
import hashlib
data = open("whiteboard.jpg", "rb").read()
print(len(data), hashlib.sha256(data).hexdigest())
\`\`\`

Call \`begin_file_upload\` with the notebook, the name a note will address, the
type, that size, that hash and a **purpose** — a sentence the person recognises
in Transfers, such as *photo of the whiteboard of the planning meeting, for its
minutes*. The answer carries \`targets\`: one address per part, each part
8 MiB, the last one shorter. Send every part with a plain PUT of its bytes and
nothing else:

\`\`\`python
import urllib.request
PART = 8 * 1024 * 1024
targets = [...]  # the targets begin_file_upload answered, as they came
for target in targets:
    n = target["part"]
    chunk = data[(n - 1) * PART : n * PART]
    request = urllib.request.Request(target["url"], data=chunk, method="PUT")
    urllib.request.urlopen(request).read()
\`\`\`

Then call \`finish_file_upload\`. It joins the parts, and keeps the file when the
whole hashes to what you declared and its bytes are of the type you declared;
its answer is the reference to write in a note. Its check is the whole check:
what is kept is byte for byte what you hashed. A large file takes longer to hold
to its hash than one call waits: the answer is then \`status: "finishing"\`.
Call \`file_upload_status\` every few seconds until it answers the reference, or
why the file was not kept; never send the parts again for it.

## A few kilobytes of text

An SVG or a small CSV is text: \`keep_file\` takes it in one call, in
\`content\`, every character exactly as you were given it, nothing reformatted.
\`keep_file\` answers the size and the SHA-256 of what was kept. Never write
base64 by hand for anything: it slips even on a few hundred bytes, and a file
with one byte changed is not the person's file.

## When you cannot send it

When the probe did not answer its text, no attempt of yours will change that,
and no other route exists. **Open no upload**, and do not try to send the bytes
in a call. Write the reference \`![[name]]\` where the file belongs, with the
name the person gave it, and tell the person two things: that their assistant
needs network access to the upload host, a setting the About page of
MemorySmith names for each assistant, and that they can attach the file
themselves from the note's editor, under that name. The note draws it the
moment it is kept; \`list_files\` says when it is. A change of that setting
reaches a new conversation, not the one already open.

An attempt you give up on is thrown away with \`discard_file_upload\`, so none is
left open in Transfers reserving room.

## What you hold is the file you received

When you see a picture in the conversation but have no file of it, you have its
appearance and not its bytes: ask the person for the file itself.

**Keep a file under the name the person gave it**, spaces and accents
included: a name is found by the person who gave it. What you hold may carry
another name than the one the person sees — a prefix, or a generic name such as
\`image.jpg\` — so take the name from what the person said, or ask. Change it
only when the guidance of the notebook declares a pattern for the names of its
files.

What you hold is **the file you received**: call it that, and not *the
original*, since you cannot see what the person has. When the person gives a
size or a SHA-256 of their file, compare before keeping anything, and when they
differ say so with both values and keep nothing until they choose. MemorySmith
keeps exactly what you send, and the person can check a kept file against their
original on the files of the notebook.

**A file the notebook already keeps is the one the person means only when its
size matches** — and its SHA-256, when you can compute it. \`list_files\`
answers the bytes and the hash of every file, which is what tells a file apart
from another of a similar name. When they do not match, say so with both
values, and point the note at the file the person is going to keep rather than
at the one that is there.

## When your client stands in the way

- **A tool \`whoami\` lists and your client does not show**: the client kept
  the list it read before. \`whoami\` says how the person refreshes it in the
  client you run in; the refreshed list reaches a new conversation, where the
  upload is found again as below.
- **A PUT refused after the probe answered** — a connection cut, an address
  expired — is resumed: \`file_upload_status\` signs fresh addresses for the
  parts still missing.

## Following an upload, and resuming one

\`file_upload_status\` says which parts arrived and which are missing, and signs
a fresh address for every missing part — addresses last an hour. An upload has no deadline: the person sees it in Transfers, with what it
is for, until it becomes a file. Before starting one, read
\`list_file_uploads\`: an upload of the same file, found by the SHA-256 of the
whole, is resumed with \`file_upload_status\` rather than sent again, from this
conversation or another.

\`finish_file_upload\` answers why when it cannot keep the file. Parts missing,
a name the notebook already keeps, a notebook you no longer reach: the upload
stays open, so send the parts, or tell the person what stands in the way, and
finish again. Bytes that do not hash to what you declared end the upload: hash
the file again, start a new upload, and tell the person the failed one is in
Transfers to delete.

## Showing it

Write the reference the finish answered where the note needs the file,
\`![[whiteboard.jpg]]\`. An image, an audio and a video are drawn in the page;
everything else is a card with a download. \`list_files\` says what the notebook
keeps already, so a note points at the file that is there instead of a second
copy of it.

## Giving it back

When the person asks for a file the notebook keeps, call \`read_file\` with the
file as \`list_files\` names it. Up to 4 MB it answers the content, an image as
an image, a text as text and anything else as an embedded resource, so you
can read it; and always a \`downloadUrl\` that saves the file under its own
name for an hour. Hand the person that link: it is the file, whatever its
size, and it is how they get one above 4 MB.

## Before you say it is done

Run \`check_notebook\`. Besides the links, it lists \`openUploads\`, the uploads
not finished, and \`unshownFiles\`, the files kept that no note names. Finish an
upload or throw it away with \`discard_file_upload\`: leave none open without
telling the person why. A file no note shows may be kept on purpose, such as the
source of a figure: say which ones to the person. A pending link to a file is
one the person still has to attach from the editor: say so.
`;
const KEEP_TABLES = `# Keeping structured data in a Table

A notebook keeps Tables beside its notes: rows of typed data a note shows
through a query. Use a table for what has rows — expenses, readings, an
inventory, the tasks of a project, the lines of a bank statement — and a note
for what is read as prose. A Markdown table typed into a note is a picture of
data: nothing checks it, nothing filters it, and every change rewrites the note.

${SHARED_NOTEBOOKS} Writing rows is writing content; creating, altering and
deleting a table is maintaining the notebook.

${inASession('keep-tables')}

## Before anything

Read \`get_notebook_context\`: it names the tables the notebook already has,
with their columns. Rows go into the table that is already there for them;
\`list_tables\` gives each schema whole.

**What the notes already say is not a table to keep.** Every notebook has
\`system-notes\`, one row per note with its name, folder, last update, how
many links reach it and leave it, and one column per attribute of its
frontmatter. A count of notes by status, the due dates of the tasks, the
notes nobody links to: query it, and never create a table that repeats the
frontmatter, which drifts the moment one is written without the other. It is
read only, and no table may be named with the prefix \`system-\`.

## Where the rows come from

Whichever way they come, **the person sees the columns before the table
exists**: their names, their types, what goes in each and the key, and you
create the table only after they answer. A person who asked you to build it
asked for the result, not for columns they never saw, and a table created on a
schema they would have changed is one you alter or delete afterwards.

1. **A file the person has: a CSV or an Excel workbook.** Keep it whole, the
   way the skill \`${'keep-files'}\` says — \`begin_file_upload\` and its parts, or
   \`keep_file\` with \`content\` for a small CSV — or, when the file is with
   the person and not with you, ask them to attach it from a note's editor and
   find it with \`list_files\`. Then call
   \`import_table\` with the file and no table: it writes nothing and answers
   the schema the sheet suggests, the column each header becomes, and the
   first rows. Show that to the person, change what they want changed, create
   the table, and call \`import_table\` again with the table. Every line is
   checked before the first is written, so a file with one bad line is refused
   whole, naming the line: fix it in the file, or widen the column, and import
   again.
2. **No file: a page on the screen, a PDF you read, what the person tells
   you.** You are the one who turns it into rows. Propose the columns from
   what you read, with two or three of the rows as they would be written, and
   wait for the answer. Then create the table and write the rows with
   \`insert_rows\`, up to 50 a call, each an object by column name.

## The schema

Write it in JSON Schema, and describe every column: the description is what
the next agent reads to know what goes there. Prefer the narrowest type that
holds the data — a date as \`{ "type": "string", "format": "date" }\`, an amount
as a number, a status as a string with \`enum\` — because a filter compares by
type: \`amount:>100\` compares numbers only in a number column. Show the person
the schema before \`create_table\`, in words and not as JSON, and wait for their
answer.

## The key, and reading the same data twice

When rows have an identity — a bank line is its date, description and amount,
or an identifier the bank prints — declare it as the \`key\`. Then write with
\`mode: "upsert"\`: reading the same statement tomorrow changes the rows it
already holds and adds only the new ones, and nothing is duplicated. Without a
key, every row written is a new row.

## Changing what is there

\`update_rows\` and \`delete_rows\` name a row by its \`rowId\`, as
\`query_table\` prints it, or by the values of its key. A column of the key is
never changed in place: delete the row and insert it again. \`alter_table\`
changes the schema and never leaves a row invalid: when it refuses, it names
the rows that do not fit, and you fix those first. Deleting rows or a table is
definitive; say how many go and ask before you do it.

## Reading

\`query_table\` filters in the language of the search — \`status:paid\`,
\`date:2026-10\`, \`amount:30..200\`, \`-status:cancelled\` — sorts and pages.
Read the data through it, never by copying rows into a note.

## Showing a table in a note

A note shows a table with a \`table\` block, which holds the question and never
the answer, so the note is always as current as its rows:

\`\`\`\`markdown
\`\`\`table
table: gastos
columns: data "Data", descricao "Descrição", valor "Valor", status
where: status:pendente data:2026-10
sort: data desc
page: 20
total: valor
\`\`\`
\`\`\`\`

Only \`table\` is required. \`columns\` names the columns drawn, in order, each
optionally followed by the label the reader sees, in double quotes — a comma
inside the quotes included — which the header, the sort button and the row
opened whole use; a column with no label shows its name. \`where\` is the
language of \`query_table\`, \`sort\` is columns each with \`asc\` or \`desc\`,
\`page\` goes up to 100 rows, and \`total\` sums a number column that is
drawn, over every row the filter returns. \`format\` writes a number column
that is drawn as its digits, with no separator between thousands —
\`format: safra plain\` — so a year reads 2023 and not 2,023 or 2.023; \`plain\`
is the only format. The answer of a write says, as \`notices\`, what the block
got wrong.

The notes themselves are shown the same way, from \`system-notes\`: a note that
lists the tasks not done yet, nearest deadline first, is

\`\`\`\`markdown
\`\`\`table
table: system-notes
columns: name, status, due, folder
where: -status:done
sort: due asc
\`\`\`
\`\`\`\`

and it is as current as the notes, with nobody keeping it.
A table renamed does not rewrite the notes that name it: find them with the
*Tables* page and update them.
`;

const BUILD_DASHBOARDS = `# Building a dashboard

A Dashboard shows the Tables of a notebook the way a spreadsheet, Power BI or
Project would: indicators, charts, a table of rows, a Gantt, a Kanban, side by
side and under one filter. **Only you build it**: the person asks in plain
words — "a panel of my expenses by category and by month" — and never sees
the definition. It keeps no data: every component asks its table when the
dashboard is read, so a row you change shows at the next read.

${SHARED_NOTEBOOKS} Building and changing a dashboard is maintaining the
notebook.

${inASession('build-dashboards')}

## Before anything

\`list_tables\` gives each table with its columns and types: a dashboard can
only draw what they hold. \`list_dashboards\` says whether one already shows
the data, which you then change with \`update_dashboard\` instead of copying.

A panel about the notes themselves — notes by status, by folder, by month of a
date in their frontmatter, a Kanban of the tasks, the notes with no backlink —
draws from \`system-notes\`, the table every notebook has with one row per
note. Filter it by \`folder\` when only one folder's notes belong. Its column
of an attribute appears a few seconds after the first note declaring it is
written: a definition naming it before then is refused naming the column, and
is accepted when tried again.

## The definition

\`\`\`json
{
  "layout": "header-two-columns",
  "refreshSeconds": 300,
  "filters": [{ "id": "periodo", "type": "period", "column": "data", "label": "Mês", "default": "2026-10" }],
  "components": [
    { "id": "total", "type": "kpi", "slot": "header", "title": "Gasto no mês",
      "source": { "table": "gastos", "measure": "sum(valor)" },
      "options": { "format": "currency", "currency": "BRL" } },
    { "id": "categorias", "type": "donut", "slot": "left", "title": "Por categoria",
      "source": { "table": "gastos", "group": "categoria", "measures": ["sum(valor)"] } },
    { "id": "semanas", "type": "bar", "slot": "right", "title": "Por semana",
      "source": { "table": "gastos", "group": "data:week", "measures": ["sum(valor)"] } },
    { "id": "contas", "type": "kanban", "slot": "footer", "title": "Contas a pagar",
      "source": { "table": "contas" }, "options": { "lane": "status", "card": "descricao" } },
    { "id": "maiores", "type": "table", "slot": "footer", "title": "Maiores gastos",
      "source": { "table": "gastos" },
      "options": { "columns": ["data", "categoria", "valor"], "pageSize": 5,
        "sort": [{ "column": "valor", "direction": "desc" }],
        "rules": [{ "column": "valor", "kind": "bar" }] } }
  ]
}
\`\`\`

- **layout**: \`one-column\` (slot \`main\`), \`two-columns\` (\`left\`, \`right\`),
  \`three-columns\` (\`left\`, \`middle\`, \`right\`), \`header-two-columns\`
  (\`header\`, \`left\`, \`right\`, \`footer\`), \`sidebar\` (\`side\`, \`main\`), or
  \`grid\`, where each component says \`"grid": { "x", "y", "w", "h" }\` on 12
  columns. On a phone every layout becomes one column.
- **filters**: a period over a date column, applied to every component whose
  table has that column; \`default\` is the period it opens on, as \`2026\`,
  \`2026-10\` or \`2026-10-29\`.
- **source**: the table by name, a \`where\` in the language of the search,
  and what the type adds up: \`count()\`, \`sum(col)\`, \`avg(col)\`, \`min(col)\`,
  \`max(col)\`, grouped by a column or by a period, \`data:month\`.

## The components

- **kpi**: one \`measure\`; \`options.compareWhere\` is the filter of the value it
  is compared with, as last month; \`options.goal\` a number it is measured
  against.
- **pie**, **donut**: one measure by group. **bar**: measures by group,
  \`options.stacked\`, \`percent\`, \`horizontal\`. **line**, **area**: a measure
  over a period, \`options.smooth\`. A chart grouped by a column draws its
  groups in the order of the column's \`enum\`, a value outside it last and no
  value after it, and otherwise in time or alphabetical order;
  \`options.order\` lists the values in an order of your own, as
  \`["baixa", "média", "alta"]\`, on a bar, pie, donut, line, area, combo,
  waterfall, funnel or treemap. Write it for a scale whose column has no enum,
  as a frontmatter key read from \`system-notes\`.
- **table**: rows; \`options.columns\`, the names of the columns it shows,
  \`names\`, the heading of each, \`sort\`, always a list,
  \`[{ "column": "valor", "direction": "desc" }]\` (a text such as
  \`"valor desc"\` is refused), \`pageSize\`, and \`rules\` to format a number
  column: \`{ "column": "valor", "kind": "bar" }\`, a bar from zero, a colour
  \`scale\` or \`icons\`, or \`{ "column": "safra", "kind": "plain" }\`, with no
  digit grouping, for a year or a code: \`2023\`, not \`2.023\`.
- **gantt**: \`options.title\`, \`start\`, \`end\`, and \`progress\` (0 to 100) and
  \`group\` when the table has them.
- **kanban**: \`options.lane\`, the column whose values are the lanes — an
  \`enum\` gives them their order, each of its values a lane even with no card,
  and a value outside it comes last — and \`card\`, \`detail\` and \`color\`;
  \`options.lanes\` lists the lanes in an order of your own instead.
- **text**: \`options.markdown\`, to title, explain or close the panel.
- **wbs**: a tree from an outline code column, \`options.code\` as \`1\`,
  \`1.2\`, \`1.2.3\`, with \`title\`; \`progress\` (0 to 100) on the rows
  rolls up from child to parent, weighted by \`weight\` when the table has it.
- **matrix**: a pivot table: its rows in \`source.group\`, one measure, its
  columns in \`options.across\` (a column or a period, \`data:month\`), with
  the totals of each row and column unless \`options.totals\` is false. Rows
  and columns follow the \`enum\` of their column, and otherwise come in time
  or alphabetical order; \`options.rowOrder\` and \`columnOrder\` list the
  values in an order of your own, as \`["alta", "média", "baixa"]\`. Every
  value of the enum is a row or a column, empty where no row falls, so a risk
  matrix keeps its shape; a value the \`where\` of the component filters away
  on that column, as \`status:aberto\` does \`fechado\`, stays out.
- **combo**: a group and two measures or more: bars, and lines for the measures
  in \`options.lines\`, the last one when it says none.
- **waterfall**: one measure by group, each bar starting where the last one
  ended, for what adds up to a result; \`options.total\` closes with the sum.
- **funnel**: one measure by group, for stages that narrow: in the order of
  the column's \`enum\` or of \`options.order\`, and the largest first when
  neither gives one.
- **treemap**: one measure by group, as areas, for the parts of a whole with
  too many groups for a pie.
- **scatter**: a point per row, from the number columns \`options.x\` and
  \`y\`, with \`size\`, \`color\` and \`label\` when the table has them.
- **heatmap**: a matrix in colour: its rows in \`source.group\`, one measure,
  its columns in \`options.across\`, ordered and filled with the enum's values
  as a matrix's, the first row on top; each cell shows its value unless \`options.labels\` is false, and a
  legend under it says what each shade means.
- **calendar**: one measure grouped by day, \`data:day\`, as the days of the
  year coloured by value.
- **gauge**: one measure against \`options.goal\`.
- **timeline**: the events of a table in order, \`options.date\` and
  \`title\`, with \`detail\` and \`group\`.

A click on a mark of a chart filters the rest of the dashboard: every other
component whose table has the column that chart groups by keeps the rows of that
group, and a second click clears it. It needs nothing in the definition, so
group charts by columns the tables share. \`read_dashboard\` and
\`preview_dashboard\` take \`cross\`, \`{ "component", "key" }\`, to see the
same thing.

A legend reads the name of the column measured. \`options.names\` says it in the
person's words, \`{ "sum(receita)": "Receita" }\`: write it on any chart of
several measures. A table heads each column with the column's name as the table
writes it — over \`system-notes\`, the frontmatter key, \`name\` or \`situacao\` —
and \`options.names\` heads it in the person's words, \`{ "name": "Tarefa",
"situacao": "Situação" }\`: nothing in the table or in the notes changes, so
never rename a key in the notes for a heading.

Every value can be formatted: \`options.format\` as \`number\`, \`currency\` with
\`currency\`, or \`percent\`, and \`decimals\`. On a chart whose measures are of
different kinds, as an amount and a count, \`options.formats\` gives each
measure its own, keyed as \`options.names\` is:
\`{ "sum(valor)": { "format": "currency", "currency": "BRL" }, "count()": { "format": "number" } }\`.
A measure it does not list takes the component's format. A combo's left axis
takes the format of its bars and its right axis that of its lines, and each
tooltip and label the format of its own measure.

## Showing it

**Look at it before you call it done**: \`preview_dashboard\` draws it whole as
a computer shows it, and \`get_preview\` answers the PNG. Fix what reads badly
— a chart squeezed into a narrow column, a Kanban with one lane, a title that
says nothing — and look again. Pass \`locale\`, \`pt_BR\` for a person who speaks Portuguese, so it is drawn as they
read it. Then tell the person where it is —
*Dashboards* in the menu of the notebook, and any note that links to it with
\`[[dashboard:Name]]\`, as the skill \`write-notes\` says — and read it with
\`read_dashboard\` to say what it shows. A component whose table
is gone, or whose filter no longer fits a changed schema, says so: fix the
definition rather than leaving it.
`;

/**
 * The skill a text names outside the registry, as a constant of it: a
 * description that cites a skill by a literal would still cite it the day it is
 * renamed, and send the agent to a `NOT_FOUND`.
 */
export const DESIGN_NOTEBOOK_SKILL = 'design-notebook';
export const KEEP_FILES_SKILL = 'keep-files';
export const DERIVE_MODEL_SKILL = 'derive-model';
export const KEEP_TABLES_SKILL = 'keep-tables';
export const BUILD_DASHBOARDS_SKILL = 'build-dashboards';

/**
 * One skill per task, and only tasks the reading path does not teach. The path
 * itself stays inline in `whoami`, because spending a round trip to learn it
 * would be friction against the very thesis of the connector. A skill is worth
 * something only when it is read before its task, which is why the index
 * travels in the handshake as well as in `whoami` (RN-AGT-028): an agent that
 * goes from the list of notebooks straight to a write never calls `whoami`.
 */
export const SKILLS: readonly Skill[] = [
  {
    name: DESIGN_NOTEBOOK_SKILL,
    task: 'Design a notebook from scratch: its guidance, its folders and their templates',
    body: DESIGN_NOTEBOOK,
  },
  {
    name: DERIVE_MODEL_SKILL,
    task: 'Derive a notebook model from a notebook that worked: keep the method, leave the circumstance',
    body: DERIVE_MODEL,
  },
  {
    name: 'write-notes',
    task: 'Write a note this product can read: the notation it interprets, and the notation it does not',
    body: WRITE_NOTES,
  },
  {
    name: KEEP_FILES_SKILL,
    task: 'Keep a file in a notebook — a photo, a recording, a document — whole, at its own size',
    body: KEEP_FILES,
  },
  {
    name: KEEP_TABLES_SKILL,
    task: 'Keep structured data in a Table — from a CSV, an Excel file or what is on the screen — and read it back, or read what the notes declare from system-notes',
    body: KEEP_TABLES,
  },
  {
    name: BUILD_DASHBOARDS_SKILL,
    task: 'Build a dashboard over the tables of a notebook, or over its notes themselves — indicators, charts, a Gantt, a Kanban — from what the person asks',
    body: BUILD_DASHBOARDS,
  },
  {
    name: 'convert-inline-tags',
    task: 'Bring a notebook that used inline #tags: propose the equivalent frontmatter, note by note',
    body: CONVERT_INLINE_TAGS,
  },
];

/**
 * What a skill says of the community catalog, which an installation with its
 * community off leaves out, since none of its tools is served there: the
 * paragraph that finds models others published, and the step that publishes
 * one, said without it.
 */
const COMMUNITY_PASSAGES: ReadonlyArray<readonly [string, string]> = [
  [
    `When none of the subscription fits, \`search_community_models\` finds the models
others published to the community. Read the one that fits with the person with
\`read_community_model\`, which answers it whole as it stands and the history of
its changes, and create from it with \`create_notebook_from_community_model\` the
same way: the notebook is written in this subscription and depends on nothing of
the model.

`,
    '',
  ],
  [
    `5. Sharing or publishing it is the author's decision, never a step of this
   method. When they ask to publish it to the community with \`publish_model\`,
   say first that every distribution of a model is under CC0 1.0 — anybody may
   reuse and republish it freely — and pass \`acceptLicence\` only once they
   agree. Giving credit to a model it was based on is optional.`,
    `5. Sharing it is the author's decision, never a step of this method. Say first
   that every distribution of a model is under CC0 1.0 — anybody may reuse and
   republish it freely. Giving credit to a model it was based on is optional.`,
  ],
];

/** The body of a skill as this installation serves it, without the community where it is off. */
export function skillBodyOf(skill: Skill, community: boolean): string {
  if (community) return skill.body;
  return withoutCommunityTools(
    COMMUNITY_PASSAGES.reduce((body, [said, unsaid]) => body.replace(said, unsaid), skill.body),
  );
}

export function skillNamed(name: string): Skill | undefined {
  return SKILLS.find((skill) => skill.name === name);
}

/**
 * The index, one line per skill, derived from the registry (RN-AGT-018). The
 * handshake and `whoami` print the same lines, so the two can never disagree
 * about which skills exist.
 */
export function skillIndex(): string[] {
  return SKILLS.map((skill) => `- \`${skill.name}\` — ${skill.task}`);
}
