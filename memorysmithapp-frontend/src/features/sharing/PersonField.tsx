import { useId, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { EnterpriseMemberDto } from '@memorysmithapp/contracts';
import { Avatar } from '../../shared/components/Avatar';
import { faceProps, memberName, useMemberFaces, useMemberSearch } from '../members/members';

/**
 * The e-mail of the person a notebook is shared with (#256). For a member of
 * the enterprise subscription it is also a combobox over the members of the
 * organization (#707, RN-ACC-050): from two letters typed the server offers
 * at most twenty, by name and e-mail (#738), the arrows move through them and
 * Enter or a click takes one, which writes its e-mail in the field. Any other
 * e-mail is still typed as it always was.
 *
 * The list is drawn as the list of the field of several values (#629), with
 * the face of each member as the menu of the person draws their own.
 */
export function PersonField({
  value,
  onChange,
  searchMembers,
  self,
}: {
  value: string;
  onChange: (email: string) => void;
  /** Whether to offer the members: only inside the enterprise subscription. */
  searchMembers: boolean;
  /** The person sharing, who is never offered. */
  self: string | undefined;
}) {
  const { t } = useTranslation();
  const id = useId();
  const listId = `${id}-members`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const offered = useMemberSearch(value, searchMembers, self);
  const faces = useMemberFaces(offered);
  const shown = open && offered.length > 0;

  function take(member: EnterpriseMemberDto): void {
    onChange(member.email);
    setOpen(false);
    setActive(-1);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (!searchMembers) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setActive((at) => Math.min(at + 1, offered.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((at) => Math.max(at - 1, 0));
    } else if (event.key === 'Enter' && shown && active >= 0) {
      // Enter takes the member lit; with none lit it sends the form, as before.
      event.preventDefault();
      const member = offered[active];
      if (member) take(member);
    } else if (event.key === 'Escape' && shown) {
      // Taken here, so the dialog around the field stays open.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <div className="field share-person-field">
      <label className="field-label" htmlFor={id}>
        {t('sharing.dialog.email')}
      </label>
      <div className="share-person-control">
        <input
          id={id}
          type="email"
          value={value}
          autoComplete="off"
          placeholder={t('sharing.dialog.emailPlaceholder')}
          {...(searchMembers
            ? {
                role: 'combobox',
                'aria-expanded': shown,
                'aria-controls': listId,
                'aria-autocomplete': 'list' as const,
                'aria-activedescendant': shown && active >= 0 ? `${listId}-${active}` : undefined,
                'aria-describedby': `${id}-hint`,
              }
            : {})}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(event) => {
            onChange(event.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
        />
        {shown ? (
          <div className="chip-select-pop">
            <ul
              id={listId}
              className="chip-select-list"
              role="listbox"
              aria-label={t('sharing.dialog.members')}
            >
              {offered.map((member, at) => (
                <li
                  key={member.userId}
                  id={`${listId}-${at}`}
                  role="option"
                  aria-selected={at === active}
                  className={`chip-select-option share-member${at === active ? ' is-active' : ''}`}
                  onMouseEnter={() => setActive(at)}
                  onMouseDown={(event) => {
                    // The focus stays in the field until the member is taken.
                    event.preventDefault();
                    take(member);
                  }}
                >
                  <Avatar
                    email={member.email}
                    size={24}
                    source={faceProps(member, faces).avatarSource}
                    picture={faceProps(member, faces).picture}
                    name={member.name}
                  />
                  <span className="share-member-who">
                    <span className="share-member-name">{memberName(member)}</span>
                    {member.name?.trim() ? (
                      <span className="share-member-email">{member.email}</span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      {searchMembers ? (
        <span id={`${id}-hint`} className="field-hint">
          {t('sharing.dialog.pickMember')}
        </span>
      ) : null}
    </div>
  );
}
