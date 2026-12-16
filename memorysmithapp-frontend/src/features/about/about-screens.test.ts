/**
 * The screens the About page names (#401): every one of them said in both
 * languages, and none of the ones the interface serves left out.
 */

import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en_US.json';
import pt from '../../i18n/locales/pt_BR.json';
import { definitionKey, INTERFACE, screensOf } from './about-screens';

describe('what the About page says you will find', () => {
  it('names the screens the interface serves today', () => {
    expect(INTERFACE).toEqual(
      expect.arrayContaining(['files', 'tables', 'dashboards', 'model', 'sharing', 'community']),
    );
  });

  it('says each one in both languages', () => {
    for (const locale of [en, pt]) {
      const said = locale.about.interface as Record<string, { term?: string; definition?: string }>;
      for (const key of INTERFACE) {
        expect(said[key]?.term, key).toBeTruthy();
        expect(said[key]?.definition, key).toBeTruthy();
      }
    }
  });

  it('names the agent profiles and the Work sessions, and says what each lever holds (#587)', () => {
    expect(INTERFACE).toEqual(expect.arrayContaining(['profiles', 'sessions']));
    for (const locale of [en, pt]) {
      const levers = locale.about.levers;
      for (const part of [
        'heading',
        'body',
        'sessions',
        'closing',
        'profiles',
        'taught',
      ] as const) {
        expect(levers[part], part).toBeTruthy();
      }
    }
    expect(en.about.levers.profiles).toContain('Claude as Smith');
    expect(pt.about.levers.profiles).toContain('Claude como Smith');
    expect(pt.about.interface.transfers.definition).toContain('perfis de agente');
  });

  it('says that an archive carries the tables, the dashboards and the model', () => {
    expect(en.about.interface.transfers.definition).toContain('dashboards');
    expect(pt.about.interface.transfers.definition).toContain('Modelo de caderno');
  });

  it('names no community on an installation with it off', () => {
    expect(screensOf(true)).toEqual(INTERFACE);
    expect(screensOf(false)).not.toContain('community');
    for (const locale of [en, pt]) {
      for (const key of screensOf(false)) {
        const said = definitionKey(key, false)
          .split('.')
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], locale);
        expect(said, key).toBeTruthy();
        expect(String(said), key).not.toMatch(/communit|comunidade/i);
      }
    }
    expect(definitionKey('model', true)).toBe('about.interface.model.definition');
  });
});
