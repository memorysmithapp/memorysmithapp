import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AGENT_PROFILE_LIMIT, type AgentProfileSummaryDto } from '@memorysmithapp/contracts';
import { ApiError, messageKeyOf } from '../../shared/api/error-mapper';
import { queryKeys } from '../../shared/api/query-keys';
import { useLiveInterval } from '../../shared/api/live';
import {
  deleteAgentProfile,
  getAgentProfile,
  listAgentProfiles,
  putAgentProfile,
} from '../../shared/api/source';
import { ActionWord } from '../../shared/components/ActionWord';
import { Button } from '../../shared/components/Button';
import { ChevronRightIcon, PencilIcon, PlusIcon, TrashIcon } from '../../shared/components/icons';
import { MarkdownField, ReadOnlyMarkdown } from '../../shared/components/NoteContent';
import { TemplateSkeleton } from '../../shared/components/skeletons';
import { useDocumentTitle } from '../../shared/components/document-title';
import { BarButton, NotebookBar, contextCrumbs } from '../structure/NotebookBreadcrumb';
import type { NotebookOutletContext } from '../structure/NotebookLayout';
import { useNotebookId } from '../structure/route-ids';
import { profileDraftProblem, profileSkeleton, type ProfileDraft } from './profile-draft';

/**
 * The agent profiles of a notebook (#586, RN-KNW-105): the roles an assistant
 * works as in it, each a card of its own with its description and its
 * definition, read by whoever reads the notebook. Whoever administers the
 * notebook declares, rewrites and deletes them here, as the connector does;
 * a name is not changed, since the history keeps the name a write was made
 * as.
 */
export function AgentProfilesPage() {
  const { t } = useTranslation();
  const notebookId = useNotebookId();
  const { structure } = useOutletContext<NotebookOutletContext>();
  const administer = structure.permissions.administer;
  const [adding, setAdding] = useState(false);

  useDocumentTitle(t('agentProfiles.title'), structure.notebook.name);

  const live = useLiveInterval();
  const listed = useQuery({
    queryKey: queryKeys.agentProfiles(notebookId),
    refetchInterval: live,
    queryFn: () => listAgentProfiles(notebookId),
  });
  const profiles = listed.data ?? [];

  return (
    <>
      <NotebookBar crumbs={contextCrumbs(notebookId, t, t('agentProfiles.title'))}>
        {/* A new profile is an action of the page, at the right of its bar as
            the actions of a note are (#657): whoever administers the notebook,
            below the limit, and not while one is being written. */}
        {administer && listed.isSuccess && !adding && profiles.length < AGENT_PROFILE_LIMIT ? (
          <BarButton
            icon={<PlusIcon />}
            label={t('agentProfiles.newShort')}
            title={t('agentProfiles.new')}
            onClick={() => setAdding(true)}
          />
        ) : null}
      </NotebookBar>
      <article className="content-pane is-wide agent-profiles-page">
        <p className="page-intro">{t('agentProfiles.intro')}</p>
        {listed.isPending ? (
          <TemplateSkeleton />
        ) : listed.isError ? (
          <p className="status">{t(messageKeyOf(listed.error))}</p>
        ) : (
          <>
            {/* The form of a new profile opens under the bar, where its
                button is, not after the last profile (#657). */}
            {administer && adding ? (
              <ProfileForm
                notebookId={notebookId}
                taken={profiles.map((profile) => profile.name)}
                onDone={() => setAdding(false)}
              />
            ) : null}
            {profiles.length === 0 && !adding ? <p>{t('agentProfiles.empty')}</p> : null}
            {profiles.map((profile) => (
              <ProfileCard
                key={profile.name}
                notebookId={notebookId}
                profile={profile}
                administer={administer}
              />
            ))}
            {administer && profiles.length >= AGENT_PROFILE_LIMIT ? (
              <p className="hint">{t('agentProfiles.limit', { count: AGENT_PROFILE_LIMIT })}</p>
            ) : null}
          </>
        )}
      </article>
    </>
  );
}

/** One profile, folded to its name and description; open, its definition. */
function ProfileCard({
  notebookId,
  profile,
  administer,
}: {
  notebookId: string;
  profile: AgentProfileSummaryDto;
  administer: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The definition is read when the card opens, each profile on its own.
  const whole = useQuery({
    queryKey: queryKeys.agentProfile(notebookId, profile.name),
    queryFn: () => getAgentProfile(notebookId, profile.name),
    enabled: open,
  });

  const remove = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await deleteAgentProfile(notebookId, profile.name);
      await client.invalidateQueries({ queryKey: queryKeys.agentProfiles(notebookId) });
    } catch (error) {
      setFailure(t(messageKeyOf(error)));
      setBusy(false);
    }
  };

  return (
    <details
      className="template-card agent-profile-card"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronRightIcon className="template-card-chevron" />
        <span className="template-card-title">{profile.name}</span>
        <span className="template-card-hint">{profile.description}</span>
      </summary>
      <div className="template-card-body">
        {editing && whole.data ? (
          <ProfileForm
            notebookId={notebookId}
            existing={whole.data}
            taken={[]}
            onDone={() => setEditing(false)}
          />
        ) : whole.data ? (
          <ReadOnlyMarkdown markdown={whole.data.content} />
        ) : whole.isError ? (
          <p className="status">{t(messageKeyOf(whole.error))}</p>
        ) : (
          <TemplateSkeleton />
        )}
        {administer && !editing && whole.data ? (
          <div className="agent-profile-actions">
            {asking ? (
              // Deleting asks in place, saying what stays: the history keeps
              // the name the writes were made as.
              <div className="transfers-confirm" role="group">
                <p>
                  <strong>{t('agentProfiles.deleteAsk', { name: profile.name })}</strong>{' '}
                  {t('agentProfiles.deleteConsequence')}
                </p>
                <div className="transfers-confirm-actions">
                  <Button variant="quiet" small disabled={busy} onClick={() => setAsking(false)}>
                    {t('agentProfiles.keep')}
                  </Button>
                  <Button
                    variant="danger"
                    confirming
                    small
                    disabled={busy}
                    onClick={() => void remove()}
                  >
                    {t('agentProfiles.deleteForGood')}
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <Button variant="quiet" small onClick={() => setEditing(true)}>
                  <ActionWord icon={<PencilIcon />} word={t('agentProfiles.edit')} />
                </Button>
                <Button variant="danger" small onClick={() => setAsking(true)}>
                  <ActionWord icon={<TrashIcon />} word={t('agentProfiles.delete')} />
                </Button>
              </>
            )}
          </div>
        ) : null}
        {failure ? <p className="field-hint is-wrong">{failure}</p> : null}
      </div>
    </details>
  );
}

/** A profile as it is stored: what a conflict shows beside the edit. */
interface StoredProfile {
  name: string;
  description: string;
  content: string;
  revision: string;
}

/**
 * Declares a profile, or rewrites one on the revision it was read at: a name
 * only when it is new, its description and its definition always. A new one
 * starts from the four parts the skills write (RN-AGT-084).
 *
 * A rewrite refused because the profile changed elsewhere (#593) keeps what
 * was typed, shows the profile as it is now, and lets the person save theirs
 * over it, on its revision, or take the stored one and drop theirs.
 */
export function ProfileForm({
  notebookId,
  existing,
  taken,
  onDone,
}: {
  notebookId: string;
  existing?: StoredProfile;
  /** The names already declared, which a new profile cannot take. */
  taken: readonly string[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [draft, setDraft] = useState<ProfileDraft>(
    existing
      ? { name: existing.name, description: existing.description, content: existing.content }
      : { name: '', description: '', content: profileSkeleton(t) },
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The revision the next save rewrites, and the profile as it is now when a
  // save was refused because it changed elsewhere.
  const [base, setBase] = useState<string | null>(existing?.revision ?? null);
  const [stored, setStored] = useState<StoredProfile | null>(null);
  // Taking the stored profile replaces the definition from outside the
  // editor, which then starts again from it (#650).
  const [replaced, setReplaced] = useState(0);
  const problem = profileDraftProblem(draft, existing ? [] : taken);

  const save = async (over: string | null = base) => {
    if (problem) {
      setFailure(t(problem.key, problem.values));
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await putAgentProfile(notebookId, draft.name.trim(), {
        description: draft.description.trim(),
        content: draft.content,
        baseRevision: over,
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.agentProfiles(notebookId) }),
        client.invalidateQueries({ queryKey: queryKeys.agentProfile(notebookId, draft.name) }),
      ]);
      onDone();
    } catch (error) {
      if (existing && error instanceof ApiError && error.code === 'CONFLICT') {
        try {
          setStored(await getAgentProfile(notebookId, existing.name));
        } catch (reading) {
          // Gone meanwhile, or unreadable: said as the API said it.
          setFailure(t(messageKeyOf(reading)));
        }
      } else {
        setFailure(t(messageKeyOf(error)));
      }
      setBusy(false);
    }
  };

  const saveOver = () => {
    if (!stored) return;
    setBase(stored.revision);
    setStored(null);
    void save(stored.revision);
  };

  const takeStored = () => {
    if (!stored) return;
    setDraft({ name: stored.name, description: stored.description, content: stored.content });
    setBase(stored.revision);
    setStored(null);
    setReplaced((count) => count + 1);
  };

  return (
    <form
      className="agent-profile-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {existing ? null : (
        <div className="field">
          <label>
            <span className="field-label">{t('agentProfiles.name')}</span>
            <input
              value={draft.name}
              maxLength={40}
              autoFocus
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <span className="field-hint">{t('agentProfiles.nameHint')}</span>
        </div>
      )}
      <div className="field">
        <label>
          <span className="field-label">{t('agentProfiles.description')}</span>
          <input
            value={draft.description}
            maxLength={300}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
        </label>
      </div>
      {/* Markdown, written in the editor of a note (#650); a div, not a
          label, around an editor that is no single control. */}
      <div className="field agent-profile-definition">
        <span className="field-label">{t('agentProfiles.definition')}</span>
        <MarkdownField
          key={replaced}
          markdown={draft.content}
          onChange={(content) => setDraft((current) => ({ ...current, content }))}
        />
      </div>
      {failure ? <p className="field-hint is-wrong">{failure}</p> : null}
      {stored ? (
        <div className="agent-profile-conflict" role="alert">
          <p>
            <strong>{t('agentProfiles.conflictTitle')}</strong> {t('agentProfiles.conflictMessage')}
          </p>
          <p className="field-label">{t('agentProfiles.storedNow')}</p>
          <p className="template-card-hint">{stored.description}</p>
          <div className="agent-profile-stored">
            <ReadOnlyMarkdown markdown={stored.content} />
          </div>
          <div className="agent-profile-actions">
            <Button variant="quiet" small disabled={busy} onClick={takeStored}>
              {t('agentProfiles.takeStored')}
            </Button>
            <Button variant="primary" small disabled={busy} onClick={saveOver}>
              {t('agentProfiles.saveOver')}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="agent-profile-actions">
        <Button variant="quiet" small disabled={busy} onClick={onDone}>
          {t('agentProfiles.cancel')}
        </Button>
        <Button variant="primary" small type="submit" disabled={busy || stored !== null}>
          {t('agentProfiles.save')}
        </Button>
      </div>
    </form>
  );
}
