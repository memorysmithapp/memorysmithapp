/**
 * Every page of the interface, in the locale of the project that runs it. Which
 * pages there are is read from the router, so a page added without a case fails
 * the Quality stage.
 */

import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiToken } from '../support/accounts.js';
import { Api } from '../support/api.js';
import { eventually } from '../support/eventually.js';
import { signInOnManagedLogin } from '../support/managed-login.js';
import { expect, speak, test } from './fixtures.js';
import type { Locator, Page } from '@playwright/test';

test.describe('signing in', () => {
  test('[page:/login] [page:/auth/callback] hands a person to the managed login and back, signed in', async ({
    page,
    state,
    appLocale,
    words,
  }) => {
    await speak(page, state, appLocale);
    const authorize = page.waitForRequest((request) =>
      request.url().startsWith(`${state.surfaces.auth}/oauth2/authorize`),
    );
    await page.goto(`${state.surfaces.site}/login`);

    const asked = new URL((await authorize).url());
    expect(asked.searchParams.get('code_challenge_method')).toBe('S256');
    expect(asked.searchParams.get('redirect_uri')).toBe(`${state.surfaces.site}/auth/callback`);
    expect(asked.searchParams.get('lang')).toBe(appLocale === 'pt_BR' ? 'pt-BR' : 'en');

    await signInOnManagedLogin(page, state.accounts.owner);
    await page.waitForURL(`${state.surfaces.site}/`, { timeout: 60_000 });
    await expect(page.getByRole('heading', { name: words.home, level: 1 })).toBeVisible();
  });

  test('[page:/auth/callback] says why a sign-in did not complete, and offers to try again', async ({
    page,
    state,
    appLocale,
    words,
  }) => {
    await speak(page, state, appLocale);
    await page.goto(
      `${state.surfaces.site}/auth/callback?error=access_denied&error_description=${encodeURIComponent('Refused by a functional case')}`,
    );

    await expect(page.getByText('Refused by a functional case')).toBeVisible();
    await expect(page.getByRole('button', { name: words.tryAgain })).toBeVisible();
  });

  test('[page:/auth/callback] says in the language of the interface that the provider did not authorize the sign-in', async ({
    page,
    state,
    appLocale,
    words,
  }) => {
    await speak(page, state, appLocale);
    // As Cognito forwards a refusal of Microsoft's consent (#730).
    const description =
      'The user has denied access to the scope requested by the client application.; error=access_denied';
    await page.goto(
      `${state.surfaces.site}/auth/callback?error=access_denied&error_description=${encodeURIComponent(description)}`,
    );

    await expect(page.getByText(words.signInDeclined)).toBeVisible();
    await expect(page.getByText('error=access_denied')).toHaveCount(0);
    await expect(page.getByRole('button', { name: words.tryAgain })).toBeVisible();
  });

  test('[page:/auth/callback] says in the language of the interface that the provider could not finish the sign-in', async ({
    page,
    state,
    appLocale,
    words,
  }) => {
    await speak(page, state, appLocale);
    // As Cognito forwards a server_error of Microsoft (#733).
    const description = 'Error response from Identity Provider; error=server_error';
    await page.goto(
      `${state.surfaces.site}/auth/callback?error=server_error&error_description=${encodeURIComponent(description)}`,
    );

    await expect(page.getByText(words.signInUnavailable)).toBeVisible();
    await expect(page.getByText('error=server_error')).toHaveCount(0);
    await expect(page.getByRole('button', { name: words.tryAgain })).toBeVisible();
  });
});

test.describe('the pages of an account', () => {
  test('[page:/] shows the space of the subscription, and says which environment and version this is', async ({
    app,
    state,
    words,
  }) => {
    await app.goto(`${state.surfaces.site}/`);

    // Home is the space of the subscription; the notebooks have a page of
    // their own (#418).
    await expect(app.getByRole('heading', { name: words.home, level: 1 })).toBeVisible();
    await expect(app.getByRole('heading', { name: words.space })).toBeVisible();
    await expect(app.locator('.home-counts')).toBeVisible();
    await expect(app.locator('article.notebook-card')).toHaveCount(0);
    await expect(app).toHaveTitle(`[${state.environment}] MemorySmith`);
    await expect(app.locator('.environment-banner')).toContainText(
      state.version ? `Staging · ${state.version}` : 'Staging',
    );

    /**
     * And the window holds the whole shell: the banner is a ROW of it, not
     * something fixed over the page with a padding on the body to make room —
     * which is a document taller than the window, scrolling the layout and no
     * content at all (#158). What scrolls is what has content: the sidebar of a
     * notebook, and the middle.
     */
    const scrolls = await app.evaluate(() => {
      // This suite is typed for Node, so the document is named rather than
      // assumed: what runs here runs in the browser.
      const page = globalThis as unknown as {
        document: { documentElement: { scrollHeight: number; clientHeight: number } };
      };
      const root = page.document.documentElement;
      return root.scrollHeight > root.clientHeight + 1;
    });
    expect(scrolls, 'the document scrolls, and nothing of it needs to').toBe(false);
    if (state.version) {
      await app.locator('button.user-menu-trigger').click();
      await expect(app.locator('p.user-menu-version')).toHaveText(
        `${words.version} ${state.version}`,
      );
    }
  });

  test('draws one head on every page outside a notebook, the one the shelves use (#415)', async ({
    app,
    state,
  }) => {
    const paths = ['/', '/notebooks', '/models', '/community', '/transfers', '/profile'];
    // The community has no page where the environment keeps none (RN-PRT-097).
    for (const path of paths.filter((each) => state.community || each !== '/community')) {
      await app.goto(`${state.surfaces.site}${path}`);
      const head = app.locator('main header.page-heading .shelf-heading h1');
      await expect(head, `the head of ${path}`).toBeVisible();
      // And no other title of the first level beside it.
      await expect(app.locator('main h1'), `one title on ${path}`).toHaveCount(1);
    }
  });

  test('[page:/notebooks] lists the notebooks of the account as cards, by name (#198, #418)', async ({
    app,
    notebook,
    state,
    words,
  }) => {
    await app.goto(`${state.surfaces.site}/notebooks`);

    // Its name with how many it holds, the action beside it, and what the
    // page is for behind a `?` (#418), which opens only when asked, even on a
    // first visit: nothing was remembered of one (#454).
    const heading = app.getByRole('heading', { name: words.notebooks, level: 1 });
    await expect(heading).toBeVisible();
    await expect(heading.locator('.shelf-count')).toHaveText(/^\d+$/);
    await expect(app.locator('.shelf-help-box')).toHaveCount(0);
    await app.locator('button.shelf-help').click();
    await expect(app.locator('.shelf-help-box')).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(app.locator('.shelf-help-box')).toHaveCount(0);
    // A mouse resting on the `?` opens it with no click, and leaving puts it
    // away (#422).
    await app.mouse.move(0, 0);
    await app.locator('button.shelf-help').hover();
    await expect(app.locator('.shelf-help-box')).toBeVisible();
    await app.mouse.move(0, 0);
    await expect(app.locator('.shelf-help-box')).toHaveCount(0);
    const card = app.locator('article.notebook-card', { hasText: notebook.name });
    await expect(card).toBeVisible();
    // The card is drawn with its graph, which is decoration and says so (#198).
    await expect(card.locator('svg.card-graph')).toHaveAttribute('aria-hidden', 'true');
    // By name in the reader's language.
    const names = await app.locator('article.notebook-card h2').allTextContents();
    const collator = new Intl.Collator(words.locale, { sensitivity: 'base', numeric: true });
    expect(names).toEqual([...names].sort((a, b) => collator.compare(a, b)));
    await expect(app).toHaveTitle(`[${state.environment}] ${words.notebooks} · MemorySmith`);
  });

  test('[page:/notebooks] shows the notebooks as a list, in the order chosen, and the browser keeps it (#600)', async ({
    app,
    notebook,
    state,
  }) => {
    await app.goto(`${state.surfaces.site}/notebooks`);
    const controls = app.locator('.shelf-controls');
    await expect(controls).toBeVisible();
    // The list: the same cards, laid as rows.
    await controls.locator('[role="radio"]').nth(1).click();
    await expect(app.locator('.shelf-grid.is-list')).toBeVisible();
    await expect(app.locator('article.notebook-card', { hasText: notebook.name })).toBeVisible();
    // By the number of notes, most first.
    await controls.locator('.select-menu-button').click();
    await controls.locator('.select-menu-option[data-value="notes"]').click();
    const counts = async () =>
      (
        await app.locator('article.notebook-card .notebook-card-meta .is-long').allTextContents()
      ).map((meta) => Number(/\d+/.exec(meta)?.[0] ?? '-1'));
    const most = await counts();
    expect(most).toEqual([...most].sort((a, b) => b - a));
    // Reversed, fewest first.
    await controls.locator('.shelf-direction').click();
    await expect(controls.locator('.shelf-direction')).toHaveAttribute('aria-pressed', 'true');
    const fewest = await counts();
    expect(fewest).toEqual([...fewest].sort((a, b) => a - b));
    // The browser keeps it: the page opens as it was left.
    await app.reload();
    await expect(app.locator('.shelf-grid.is-list')).toBeVisible();
    await expect(controls.locator('.select-menu-button')).toHaveAttribute('value', 'notes');
    await expect(controls.locator('.shelf-direction')).toHaveAttribute('aria-pressed', 'true');
  });

  test("[page:/notebooks] tags a notebook from its card, its own and the person's, and filters by them (#601)", async ({
    app,
    notebook,
    state,
  }) => {
    await app.goto(`${state.surfaces.site}/notebooks`);
    const card = app.locator('article.notebook-card', { hasText: notebook.name });
    await card.locator('button.notebook-card-more').click();
    await app.locator('.notebook-card-menu [role="menuitem"]').nth(1).click();
    const form = app.locator('form.tags-form');
    await expect(form).toBeVisible();
    // Its own tag and one of the person's, each with Enter.
    const own = form.locator(`#notebook-tags-${notebook.notebookId}`);
    await own.fill('semester:1');
    await own.press('Enter');
    const mine = form.locator(`#personal-tags-${notebook.notebookId}`);
    await mine.fill('functional');
    await mine.press('Enter');
    await form.locator('button[type="submit"]').click();
    await expect(form).toHaveCount(0);
    // The card shows both, the person's drawn apart.
    await expect(card.locator('.tag-chip', { hasText: 'semester:1' })).toBeVisible();
    await expect(card.locator('.tag-chip.is-personal', { hasText: 'functional' })).toBeVisible();
    // A key alone finds every value, and the filter is a link.
    await app.goto(`${state.surfaces.site}/notebooks?tag=semester:`);
    await expect(
      app.locator('.tag-filter .chip-select-chip', { hasText: 'semester:' }),
    ).toBeVisible();
    await expect(card).toBeVisible();
    await app.goto(`${state.surfaces.site}/notebooks?tag=semester:1&tag=functional`);
    await expect(card).toBeVisible();
    await app.goto(`${state.surfaces.site}/notebooks?tag=no-such-tag-601`);
    await expect(card).toHaveCount(0);
    await expect(app.locator('.home-empty')).toBeVisible();
    // Two tags, one of them carried: All hides the notebook, Any shows it (#645).
    await app.goto(`${state.surfaces.site}/notebooks?tag=semester:1&tag=no-such-tag-645`);
    await expect(card).toHaveCount(0);
    const match = app.locator('.tag-filter [role="radiogroup"]');
    await match.locator('[role="radio"]').nth(1).click();
    await expect(card).toBeVisible();
    await expect(app).toHaveURL(/match=any/);
  });

  test('[page:/audit] lists what happened in a notebook as a table, and keeps a filter in the address, the order chosen and Clear at hand (#602, #629, #647)', async ({
    app,
    notebook,
    state,
  }, testInfo) => {
    await app.goto(`${state.surfaces.site}/audit?notebook=${notebook.notebookId}&kind=notebooks`);
    const lines = app.locator('table.audit-lines tr.audit-line');
    await expect(lines.first()).toBeVisible();
    await testInfo.attach('audit.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await expect(lines.first()).toContainText(notebook.name);
    // The notebook and the kind filtered are chips of their fields (#629).
    const chips = app.locator('.audit-filters .chip-select-chip');
    await expect(chips.filter({ hasText: notebook.name })).toHaveCount(1);
    await app.reload();
    await expect(lines.first()).toBeVisible();
    expect(new URL(app.url()).searchParams.get('kind')).toBe('notebooks');

    // Oldest first is kept in the address, and the timeline still answers.
    await app.locator('.audit-order .select-menu-button').click();
    await app.locator('.audit-order .select-menu-option[data-value="oldest"]').click();
    await expect.poll(() => new URL(app.url()).searchParams.get('order')).toBe('oldest');
    await expect(lines.first()).toBeVisible();

    // Clear takes every filter out and keeps the order.
    await app.locator('.audit-filters-foot button', { hasText: /^(Clear|Limpar)$/ }).click();
    await expect(chips).toHaveCount(0);
    await expect.poll(() => new URL(app.url()).search).toBe('?order=oldest');
  });

  test('[page:/] offers the notebooks read in last, each with the note read in it (#424)', async ({
    app,
    notebook,
    state,
    words,
  }) => {
    // Nothing read in this browser yet: Home offers nothing to continue.
    await app.goto(`${state.surfaces.site}/`);
    await expect(app.locator('main header.page-heading h1')).toBeVisible();
    await expect(app.locator('.continue-reading')).toHaveCount(0);

    await app.goto(notebook.page(`/notes/${notebook.noteId.toLowerCase()}`));
    await expect(app.locator('.notebook-breadcrumb .crumb.is-notebook')).toHaveText(notebook.name);
    await app.locator('nav.top-menu a.top-menu-item[href="/"]').click();

    const section = app.locator('.continue-reading');
    await expect(section.getByRole('heading', { name: words.resume })).toBeVisible();
    // Each card says the notebook, the folder and the title of the note (#428).
    const card = section.locator('a.continue-card', { hasText: notebook.name });
    await expect(card.locator('.continue-card-folder')).toHaveText('Findings');
    await expect(card.locator('.continue-card-title')).toHaveText('Checklist');
    await card.click();
    await expect(app).toHaveURL(new RegExp(`/notes/${notebook.noteId}$`, 'i'));
  });

  test('[page:/] keeps the menu in a row of its own on every page, the whole width outside a notebook, and finds notebooks from Search (#414, #418)', async ({
    app,
    notebook,
    state,
    words,
  }, testInfo) => {
    await app.setViewportSize({ width: 1440, height: 900 });

    // The menu is the second row of the header, on every page of the frame,
    // the community and About included; a sidebar only inside a notebook.
    for (const path of [
      '/',
      '/notebooks',
      '/models',
      ...(state.community ? ['/community'] : []),
      '/transfers',
      '/audit',
      '/about',
      '/profile',
    ]) {
      await app.goto(`${state.surfaces.site}${path}`);
      await expect(app.locator('.app-menu-row nav.top-menu')).toBeVisible();
      await expect(app.locator('aside')).toHaveCount(0);
    }
    const items = app.locator('nav.top-menu .top-menu-item');
    // Community is an entry only where the environment keeps one (RN-PRT-097).
    await expect(items).toHaveCount(state.community ? 7 : 6);
    // Each entry carries its icon.
    for (const item of await items.all()) await expect(item.locator('svg')).toHaveCount(1);
    // The slogan left the header.
    await expect(app.locator('.app-header .tagline')).toHaveCount(0);
    await app.goto(`${state.surfaces.site}/notebooks`);
    await expect(app.locator('button.user-menu-trigger')).toBeInViewport({ ratio: 1 });
    expect((await app.locator('.app-shell').boundingBox())?.width ?? 0).toBeLessThanOrEqual(1440);
    await testInfo.attach('shell-notebooks.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    // The search of the first row finds a notebook by its name; Ctrl K takes
    // the focus to it from anywhere.
    const field = app.locator('.app-header .global-search input[type="search"]');
    await expect(field).toBeVisible();
    await expect(field).not.toBeFocused();
    await app.keyboard.press('ControlOrMeta+k');
    await expect(field).toBeFocused();
    await field.fill(notebook.name);
    const hit = app.locator('.global-search-group a', { hasText: notebook.name }).first();
    await expect(hit).toBeVisible();
    await testInfo.attach('shell-search.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await hit.click();
    await expect(app).toHaveURL(new RegExp(`/notebooks/${notebook.notebookId.toLowerCase()}`));
    await expect(field).toHaveValue('');
    await expect(app.locator('.global-search-results')).toHaveCount(0);

    // Inside a notebook, its sidebar sits under the menu,
    // and it folds to its icons by a choice the browser remembers.
    const sidebar = app.locator('aside#notebook-sidebar');
    await expect(sidebar).toBeVisible();
    // The way back to the notebooks is the menu above, and only it (#422).
    await expect(sidebar.locator('a[href="/notebooks"]')).toHaveCount(0);
    // Only what is above the fold scrolls (#519): scrolled to its end, the
    // fold has not moved, and the column itself never scrolls.
    const fold = sidebar.locator('button.sidebar-fold');
    const resting = (await fold.boundingBox())?.y;
    await sidebar.locator('.sidebar-scroll').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    expect((await fold.boundingBox())?.y).toBe(resting);
    expect(await sidebar.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
    await fold.click();
    await expect(sidebar).toHaveClass(/is-collapsed/);
    expect((await sidebar.boundingBox())?.width ?? 0).toBeLessThanOrEqual(64);
    // Folded, the icons fit the column, so no scroll bar is drawn beside them (#422).
    expect(
      await sidebar.locator('.sidebar-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await app.reload();
    await expect(app.locator('aside#notebook-sidebar')).toHaveClass(/is-collapsed/);
    await testInfo.attach('shell-notebook-folded.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await app.locator('aside#notebook-sidebar button.sidebar-fold').click();
    await expect(app.locator('aside#notebook-sidebar')).not.toHaveClass(/is-collapsed/);
    await testInfo.attach('shell-notebook.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    // On a phone the header is one row, and the menu is a list behind its ☰.
    await app.setViewportSize({ width: 390, height: 844 });
    await app.goto(`${state.surfaces.site}/about`);
    await expect(app.locator('.app-menu-row')).toHaveCount(0);
    await app.locator('button.mobile-menu-trigger').click();
    await expect(app.locator('#mobile-menu nav.top-menu')).toBeVisible();
    await expect(app.locator('#mobile-menu .top-menu-item.active')).toHaveText(words.aboutMenu);
    await testInfo.attach('shell-phone.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
  });

  test('lays the notebooks in a grid on the margins of the page, on a computer and on a phone (#212, #213, #418)', async ({
    app,
    notebook,
    state,
  }) => {
    const edges = async (selector: string) => {
      const box = await app.locator(selector).first().boundingBox();
      expect(box, selector).not.toBeNull();
      return { left: box!.x, right: box!.x + box!.width };
    };

    // A computer: the grid spans the heading, edge to edge.
    await app.setViewportSize({ width: 1280, height: 800 });
    await app.goto(`${state.surfaces.site}/notebooks`);
    await expect(app.locator('article.notebook-card', { hasText: notebook.name })).toBeVisible();
    const head = await edges('.shelf-heading');
    const grid = await edges('.shelf-grid');
    expect(Math.abs(grid.right - head.right)).toBeLessThanOrEqual(1);
    expect(Math.abs(grid.left - head.left)).toBeLessThanOrEqual(1);

    // A phone: one card a row, resting on the left margin where the title starts.
    await app.setViewportSize({ width: 390, height: 800 });
    await app.goto(`${state.surfaces.site}/notebooks`);
    await expect(app.locator('article.notebook-card').first()).toBeVisible();
    const title = await edges('.shelf-heading');
    const first = await edges('article.notebook-card');
    expect(Math.abs(first.left - title.left)).toBeLessThanOrEqual(1);
    expect(first.right).toBeLessThanOrEqual(390);
  });

  test('opens the user menu as a menu: arrows move, the theme changes at once, Esc closes it (#201)', async ({
    app,
    state,
    words,
  }) => {
    await app.goto(`${state.surfaces.site}/`);
    const trigger = app.locator('button.user-menu-trigger');
    await trigger.click();
    const menu = app.getByRole('menu', { name: words.accountMenu });
    await expect(menu).toBeVisible();

    // Opened by a click, no item wears the ring of a keyboard; the first arrow
    // key takes the focus to the first item, and the next one moves on (#204).
    const first = menu.getByRole('menuitemradio').first();
    await expect(first).not.toBeFocused();
    await app.keyboard.press('ArrowDown');
    await expect(first).toBeFocused();
    await app.keyboard.press('ArrowDown');
    await expect(first).not.toBeFocused();

    // What is chosen is filled; choosing takes effect with nothing to save.
    const dark = menu.getByRole('menuitemradio', { name: words.themeDark });
    await dark.click();
    await expect(dark).toHaveAttribute('aria-checked', 'true');
    await expect(app.locator('html')).toHaveAttribute('data-theme', 'dark');
    await menu.getByRole('menuitemradio', { name: words.themeLight }).click();
    await expect(app.locator('html')).toHaveAttribute('data-theme', 'light');

    await app.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('chooses the tables and dashboards of an export as the other species, and holds a dashboard without its table (#399)', async ({
    app,
    owner,
    state,
    words,
    appLocale,
  }) => {
    const said = {
      en_US: {
        part: 'Part of it',
        choose: 'Choose items',
        tab: 'Tables and dashboards',
        schemaOnly: 'Schema only',
      },
      pt_BR: {
        part: 'Parte dele',
        choose: 'Escolher itens',
        tab: 'Tabelas e painéis',
        schemaOnly: 'Só o schema',
      },
    }[appLocale];
    const name = `Tables ${randomBytes(4).toString('hex')}`;
    const { notebookId } = await owner.ok<{ notebookId: string }>('POST', '/knowledge/notebooks', {
      name,
      description: 'A notebook a web case exports in part.',
    });
    try {
      await owner.ok('POST', `/knowledge/notebooks/${notebookId}/tables`, {
        name: 'costs',
        description: 'Costs.',
        schema: {
          type: 'object',
          properties: { amount: { type: 'number' } },
          required: ['amount'],
        },
      });
      await owner.ok('POST', `/knowledge/notebooks/${notebookId}/dashboards`, {
        name: 'Total',
        definition: {
          components: [{ type: 'kpi', source: { table: 'costs', measure: 'sum(amount)' } }],
        },
      });
      await app.goto(`${state.surfaces.site}/notebooks`);
      const card = app.locator('article.notebook-card', { hasText: name });
      await card.getByRole('button', { name: words.moreActions }).click();
      await app.getByRole('menuitem', { name: words.exportNotebook }).click();
      const dialog = app.locator('.transfer-dialog');

      // The whole notebook states what goes, and offers no box to touch.
      await expect(dialog.locator('.chooser-scope input[type="checkbox"]')).toHaveCount(0);
      await expect(dialog.locator('.chooser-scope-row.is-tables')).toBeVisible();

      // Part of it: the tables and dashboards are chosen in a tab of their own.
      await dialog.getByRole('radio', { name: said.part }).check();
      await dialog
        .locator('.chooser-scope-row.is-tables')
        .getByRole('radio', { name: said.choose })
        .click();
      await expect(dialog.getByRole('tab', { name: new RegExp(`^${said.tab}`) })).toHaveAttribute(
        'aria-selected',
        'true',
      );

      // What goes of a table is the same segmented control as beside it (#404).
      const schemaOnly = dialog
        .locator('.tables-panel .is-table')
        .getByRole('radio', { name: said.schemaOnly });
      await schemaOnly.click();
      await expect(schemaOnly).toHaveAttribute('aria-checked', 'true');

      // A dashboard whose table stays out is marked, and holds the export.
      const start = dialog.getByRole('button', { name: words.startExport, exact: true });
      await dialog.locator('.tables-panel .is-table').getByRole('checkbox').uncheck();
      await expect(dialog.locator('.tables-panel .is-dashboard.is-twin')).toBeVisible();
      await expect(start).toBeDisabled();
      await dialog.locator('.tables-panel .is-dashboard').getByRole('checkbox').uncheck();
      await expect(start).toBeEnabled();
      await app.keyboard.press('Escape');
    } finally {
      await owner.call('DELETE', `/knowledge/notebooks/${notebookId}`);
    }
  });

  test('exports a notebook from its card, and its owner deletes it there after saying so (#199)', async ({
    app,
    owner,
    state,
    words,
  }) => {
    const name = `Delete ${randomBytes(4).toString('hex')}`;
    const { notebookId } = await owner.ok<{ notebookId: string }>('POST', '/knowledge/notebooks', {
      name,
      description: 'A notebook a web case deletes.',
    });
    await app.goto(`${state.surfaces.site}/notebooks`);
    const card = app.locator('article.notebook-card', { hasText: name });
    const more = card.getByRole('button', { name: words.moreActions });

    // Export lands in the dialog with this notebook already chosen.
    await more.click();
    await app.getByRole('menuitem', { name: words.exportNotebook }).click();
    // Chosen already, so the picker waits behind *Choose notebook* (#432, #444).
    await expect(app.locator('.transfer-dialog .export-chosen strong')).toHaveText(name);
    await app.keyboard.press('Escape');

    // Deleting asks on the card, and keeping it puts the card back as it was.
    await more.click();
    await app.getByRole('menuitem', { name: words.deleteNotebook }).click();
    await expect(card.getByRole('heading', { name: new RegExp(name) })).toBeVisible();
    await card.getByRole('button', { name: words.keep }).click();
    await expect(card.getByRole('button', { name: words.moreActions })).toBeVisible();

    await more.click();
    await app.getByRole('menuitem', { name: words.deleteNotebook }).click();
    await card.getByRole('button', { name: words.deleteForGood }).click();
    await expect(app.locator('article.notebook-card', { hasText: name })).toHaveCount(0);
    const gone = await owner.call('GET', `/knowledge/notebooks/${notebookId}`);
    expect(gone.status).toBe(404);
  });

  test('[page:/about] says what the product is, and where an agent is pointed at it', async ({
    app,
    state,
    words,
  }, testInfo) => {
    await app.goto(`${state.surfaces.site}/`);

    // From the menu of the header, which is where it lives once it has opened
    // by itself: the fixture account has been here before (#167, #418).
    await app
      .locator('nav.top-menu')
      .getByRole('link', { name: words.aboutMenu, exact: true })
      .click();
    await app.waitForURL(`${state.surfaces.site}/about`);

    await expect(app.getByRole('heading', { name: words.aboutHeading })).toBeVisible();
    await expect(app.getByRole('heading', { name: words.aboutConnector })).toBeVisible();
    // The address of THIS environment, published by its own configuration:
    // a page that shows the wrong one sends every agent somewhere else.
    // The endpoint, not the host: a client pointed at the host finds no server (#180).
    await expect(app.locator('.about-connector code')).toHaveText(`${state.surfaces.mcp}/mcp`);

    // One client at a time: the steps of the other are a tab away (#216).
    const panel = app.locator('#about-clients-panel');
    await expect(panel.locator('li')).toHaveCount(5);
    const first = await panel.locator('li').first().textContent();
    await app.locator('#about-clients-tab-chatgpt').click();
    await expect(app.locator('#about-clients-tab-chatgpt')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(panel.locator('li').first()).not.toHaveText(first ?? '');

    // Gemini needs nothing but the address: five steps, no prompt and no
    // Client ID, since Google hosts its document (#685). How it sends a file
    // was not tried, so it has no tab among the files.
    await app.locator('#about-clients-tab-gemini').click();
    await expect(panel.locator('li')).toHaveCount(5);
    await expect(panel.locator('.about-prompt, .about-client-id')).toHaveCount(0);
    await expect(app.locator('#about-files-tab-gemini')).toHaveCount(0);
    await testInfo.attach('about-gemini.png', {
      body: await panel.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    // Muse's tab is a prompt to paste, naming this environment's server (#665).
    await app.locator('#about-clients-tab-muse').click();
    await expect(panel.locator('li')).toHaveCount(4);
    await expect(panel.locator('.about-prompt pre')).toContainText(`${state.surfaces.mcp}/mcp`);
    // The tool Muse creates a connection with takes no Client ID, whatever the
    // prompt says: its form asks the person, who copies the URL of the
    // document this environment's connector publishes for it (#665, #666).
    await expect(panel.locator('.about-client-id code')).toHaveText(
      `${state.surfaces.mcp}/clients/muse-ai.json`,
    );

    // What sending a file through an assistant needs, and the host its parts
    // go to, the one a client that allows hosts one by one is asked for (#244).
    await expect(app.locator('.about-uploads code')).toHaveText(
      `uploads.${new URL(state.surfaces.site).host}`,
    );
    await expect(app.locator('#about-files-panel li')).toHaveCount(3);

    // Installable from a phone's browser (#526): the page names its manifest,
    // which the site serves as one, with the icons an installed app needs.
    const manifest = await app.evaluate(
      () =>
        (
          globalThis as unknown as {
            document: { querySelector(s: string): { href: string } | null };
          }
        ).document.querySelector('link[rel="manifest"]')?.href ?? '',
    );
    const served = await fetch(manifest);
    // Served as JSON: the site's upload types a file by its extension.
    expect(served.headers.get('content-type')).toContain('json');
    const declared = (await served.json()) as {
      display: string;
      start_url: string;
      icons: Array<{ sizes: string }>;
    };
    expect(declared.display).toBe('standalone');
    expect(declared.start_url).toBe('/');
    expect(declared.icons.map((icon) => icon.sizes)).toEqual(['192x192', '512x512']);
    for (const icon of declared.icons) {
      const src = new URL((icon as unknown as { src: string }).src, state.surfaces.site).toString();
      expect((await fetch(src)).headers.get('content-type')).toBe('image/png');
    }
    // Every screen the interface serves, each named once (#401), the agent
    // profiles and the Work sessions among them (#587).
    // The community is one of them only where the environment keeps one.
    await expect(app.locator('.about-list > div')).toHaveCount(state.community ? 14 : 13);
    await testInfo.attach('about-screens.png', {
      // The whole page: a picture of the list alone is crossed by the head that stays on top.
      body: await app.screenshot({ fullPage: true, animations: 'disabled' }),
      contentType: 'image/png',
    });
    // And the foot says which version this is, beside the way in.
    if (state.version) {
      await expect(app.locator('.about-version')).toContainText(state.version);
    }
  });

  test("[page:/profile] [page:/profile/password] offers no profile and no password on the open edition, whose name and face are the provider's (#705)", async ({
    app,
    state,
    words,
  }) => {
    await app.goto(`${state.surfaces.site}/`);
    await app.locator('button.user-menu-trigger').click();
    // The menu still signs out, and offers neither page.
    await expect(app.getByRole('menuitem', { name: words.profileMenu })).toHaveCount(0);
    await expect(app.getByRole('menuitem', { name: words.passwordMenu })).toHaveCount(0);
    await app.keyboard.press('Escape');

    // An address typed by hand leads home, to the notebooks.
    for (const page of ['/profile', '/profile/password']) {
      await app.goto(`${state.surfaces.site}${page}`);
      await app.waitForURL((url) => !url.pathname.startsWith('/profile'));
    }
  });

  test('[page:/members] offers the members of an organization to nobody outside its enterprise subscription, from the menu or at the address (#707)', async ({
    app,
    state,
    words,
  }) => {
    // Staging is of the open edition: no session there is a member's storage.
    await app.goto(`${state.surfaces.site}/`);
    await app.locator('button.user-menu-trigger').click();
    await expect(app.getByRole('menuitem', { name: words.membersMenu })).toHaveCount(0);
    await app.keyboard.press('Escape');

    await app.goto(`${state.surfaces.site}/members`);
    await expect(app.getByText(words.notFound, { exact: true })).toBeVisible();
    await expect(app.locator('.members-list')).toHaveCount(0);
  });

  test('[page:/invitations] is reached from the menu of the person, and [page:/no-invitations] by the link of a message (#741)', async ({
    app,
    state,
    words,
  }) => {
    await app.goto(`${state.surfaces.site}/`);
    await app.locator('button.user-menu-trigger').click();
    await app.getByRole('menuitem', { name: words.invitationsMenu }).click();
    await expect(app).toHaveURL(`${state.surfaces.site}/invitations`);
    await expect(app.getByRole('heading', { name: words.invitationsMenu, level: 1 })).toBeVisible();

    await app.goto(`${state.surfaces.site}/no-invitations#${'x'.repeat(43)}`);
    await app.getByRole('button', { name: words.receiveNoOther }).click();
    await expect(app.getByText(words.receivesNoOther)).toBeVisible();
  });

  test('[page:/notebooks/:notebookId] opens a notebook on its overview: the notebook in numbers and what changed last (#417)', async ({
    app,
    notebook,
    state,
    words,
  }, testInfo) => {
    await app.goto(notebook.page());

    // The trail names the page and no heading repeats it (#225).
    const trail = app.locator('.notebook-bar .notebook-breadcrumb');
    await expect(trail.locator('.crumb.is-notebook')).toHaveText(notebook.name);
    await expect(trail.locator('.crumb.is-last')).toHaveText(words.overview);
    // It starts on the shelf the notebook is on, the way back to it (#422).
    await expect(trail.locator('a.crumb.is-shelf')).toHaveAttribute('href', '/notebooks');
    await expect(app.getByRole('heading', { level: 1 })).toHaveCount(0);
    // Ten cards of one size, five to a row, in the order of the sidebar, each
    // with the icon the sidebar draws (#423, #427, #429).
    const stats = app.locator('.overview-stats .overview-stat');
    await expect(stats).toHaveCount(10);
    await expect(stats.locator('.overview-stat-icon svg')).toHaveCount(10);
    await expect(app.locator('.overview-stats .skeleton')).toHaveCount(0);
    const leads = await app
      .locator('.overview-stats a.overview-stat-link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
    expect(
      leads.filter((href) => !href.startsWith('#')).map((href) => href.split('/').pop()),
    ).toEqual(['guidance', 'folders', 'templates', 'attachments', 'tables', 'dashboards', 'graph']);
    const widths = await stats.evaluateAll((cards) =>
      cards.map((card) => Math.round((card as unknown as { offsetWidth: number }).offsetWidth)),
    );
    expect(new Set(widths).size).toBe(1);
    // Its lists are tabs, Lately open first, each panel twenty rows tall (#447),
    // the Work sessions the last (#577).
    await expect(app.locator('.overview-tabs [role="tab"]')).toHaveCount(5);
    await expect(app.locator('#overview-tab-lately')).toHaveAttribute('aria-selected', 'true');
    await expect(
      app.locator('#overview-panel').locator('a.overview-row', { hasText: 'Checklist' }),
    ).toBeVisible();
    const tall = await app.locator('#overview-panel').evaluate((panel) => panel.clientHeight);
    await app.locator('#overview-tab-orphans').click();
    await expect(app).toHaveURL(/#overview-orphans$/);
    expect(await app.locator('#overview-panel').evaluate((panel) => panel.clientHeight)).toBe(tall);
    await testInfo.attach('overview-tabs.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    // Never read here before, so there is nothing to continue.
    await expect(app.locator('a.overview-resume')).toHaveCount(0);
    await expect(app).toHaveTitle(`[${state.environment}] ${notebook.name} · MemorySmith`);
  });

  test('[page:/notebooks/:notebookId/context] opens the Context of a notebook: the trail and its four parts (#493)', async ({
    app,
    notebook,
    words,
  }) => {
    await app.goto(notebook.page('/context'));

    const trail = app.locator('.notebook-bar .notebook-breadcrumb');
    await expect(trail.locator('.crumb.is-last')).toHaveText(words.context);
    // Parts of the same weight, each a way into a page of its own (#227), the
    // agent profiles after the Guidance (#586), the style of the notebook the
    // last (#493).
    const cards = app.locator('a.context-card');
    await expect(cards).toHaveCount(5);
    await expect(cards.filter({ hasText: words.guidance })).toBeVisible();
    await expect(cards.filter({ hasText: words.folders })).toBeVisible();
    // The folders come before the Templates that hang on them, here and in
    // the sidebar (#488).
    const order = ['guidance', 'agent-profiles', 'folders', 'templates', 'style'];
    const pageOf = (hrefs: string[]) => hrefs.map((href) => href.split('/').pop());
    expect(
      pageOf(
        await cards.evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? '')),
      ),
    ).toEqual(order);
    const sidebar = app.locator('aside#notebook-sidebar');
    expect(
      pageOf(
        await sidebar
          .locator('#notebook-nav-parts a.nav-row')
          .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? '')),
      ),
    ).toEqual(order);
    // The sidebar leads to it, and to the overview above it.
    await expect(sidebar.locator('a.nav-row', { hasText: words.context })).toHaveClass(/active/);
    await sidebar.locator('a.nav-row', { hasText: words.overview }).click();
    await expect(app).toHaveURL(notebook.page());
  });

  test('[page:/notebooks/:notebookId] offers the note last read first, every time the notebook is entered (#417)', async ({
    app,
    notebook,
    state,
    words,
  }) => {
    await app.goto(notebook.page());
    const last = app.locator('.notebook-bar .notebook-breadcrumb .crumb.is-last');
    await expect(last).toHaveText(words.overview);

    await app.locator('aside#notebook-sidebar .tree-folder a', { hasText: 'Findings' }).click();
    await app.locator('a.note-row', { hasText: 'Checklist' }).click();
    // The trail of a note ends at its folder, so the address says which it is.
    const checklist = new RegExp(`/notes/${notebook.noteId}$`, 'i');
    await expect(app).toHaveURL(checklist);

    // Out to the notebooks and back in, inside the application: the notebook
    // opens on its overview, and the note last read is its first item.
    for (let round = 0; round < 2; round++) {
      await app.locator('nav.top-menu a.top-menu-item[href="/notebooks"]').click();
      await expect(app).toHaveURL(`${state.surfaces.site}/notebooks`);
      await app
        .locator('article.notebook-card', { hasText: notebook.name })
        .locator('a.notebook-open')
        .click();
      await expect(last).toHaveText(words.overview);
      const resume = app.locator('a.overview-resume');
      await expect(resume).toContainText(words.resume);
      await expect(resume).toContainText('Checklist');
      await resume.click();
      await expect(app).toHaveURL(checklist);
    }

    // From inside, the name of the notebook is a request for its overview.
    await app.locator('.notebook-bar .notebook-breadcrumb .crumb.is-notebook').click();
    await expect(last).toHaveText(words.overview);
  });

  test('[page:/notebooks/:notebookId/folders] lists the folders of a notebook with what each keeps, from the Context and from the content of the menu (#749)', async ({
    app,
    notebook,
    state,
    words,
  }) => {
    await app.goto(notebook.page('/folders'));

    const trail = app.locator('.notebook-bar .notebook-breadcrumb');
    await expect(trail.locator('.crumb.is-last')).toHaveText(words.folders);
    // One page with two ways in, both marked on it and neither inside a folder (#749).
    const ways = app.locator('aside#notebook-sidebar a.nav-row[href$="/folders"]');
    await expect(ways).toHaveCount(2);
    await expect(ways.first()).toHaveClass(/active/);
    await expect(ways.last()).toHaveClass(/active/);
    const row = app.locator('a.folder-row', { hasText: 'Findings' });
    await expect(row).toBeVisible();
    await expect(app).toHaveTitle(
      `[${state.environment}] ${words.folders} · ${notebook.name} · MemorySmith`,
    );

    // The whole row opens the folder.
    await row.click();
    await expect(app).toHaveURL(notebook.page(`/folders/${notebook.folderId.toLowerCase()}`));
    await expect(ways.first()).not.toHaveClass(/active/);
    await expect(ways.last()).not.toHaveClass(/active/);
    // And the trail leads a level up, back to the folders.
    await trail.locator('a.crumb', { hasText: words.folders }).click();
    await expect(app).toHaveURL(notebook.page('/folders'));
  });

  test('searches the notes of the notebook open from the search of the header, and closes it with Esc wherever the focus went (#192, #418)', async ({
    app,
    notebook,
  }) => {
    await app.goto(notebook.page());

    // Inside a notebook the search of the header searches its notes too, first.
    const box = app.locator('.app-header .global-search input[type="search"]');
    await box.fill('Checklist');
    const results = app.locator('.global-search-results');
    await expect(results).toBeVisible();
    await expect(
      results.locator('.global-search-group').first().locator('a', { hasText: 'Checklist' }),
    ).toBeVisible();
    await expect(results.locator('.search-hint')).toBeVisible();

    // A click outside puts the list away and keeps the query (#232); the
    // field brings it back.
    await app.locator('aside#notebook-sidebar .sidebar-notebook').click();
    await expect(results).toBeHidden();
    await expect(box).toHaveValue('Checklist');
    await box.focus();
    await expect(results).toBeVisible();
    // The focus leaves the box, which is where the only handler used to be.
    await app.locator('aside#notebook-sidebar button.sidebar-fold').focus();
    await app.keyboard.press('Escape');

    await expect(results).toBeHidden();
    await expect(box).toHaveValue('');
  });

  test('opens a note from the search with where the term was found highlighted, the term kept in the field, until cleared (#610, #627)', async ({
    app,
    notebook,
  }) => {
    await app.goto(notebook.page());
    const box = app.locator('.app-header .global-search input[type="search"]');
    // A word of the body, typed in another case: the search ignores it.
    await box.fill('SECOND');
    const hit = app
      .locator('.global-search-results .global-search-group')
      .first()
      .locator('a', { hasText: 'Checklist' });
    await expect(hit).toBeVisible();
    await hit.click();

    await expect(app.locator('h1.note-title')).toHaveText('Checklist');
    const notice = app.locator('.note-search-highlight');
    await expect(notice).toContainText('“second”');
    const painted = () =>
      app.evaluate(() => {
        const registry = (globalThis as { CSS?: { highlights?: Map<string, { size: number }> } })
          .CSS?.highlights;
        return registry?.get('search-hit')?.size ?? 0;
      });
    await expect.poll(painted).toBe(1);
    // The field still says what was searched while the note shows it (#627).
    await expect(box).toHaveValue('SECOND');

    // The note's own clear takes the highlight and the word together.
    await notice.locator('button').click();
    await expect(notice).toHaveCount(0);
    await expect.poll(painted).toBe(0);
    await expect(box).toHaveValue('');

    // Searching again from the note and choosing it closes the list, though
    // the page is the one already open.
    await box.fill('first');
    await hit.click();
    await expect(app.locator('.global-search-results')).toHaveCount(0);
    await expect(box).toHaveValue('first');
    await expect(notice).toContainText('“first”');

    // The × of the field empties it and takes the highlight off the note.
    await app.locator('.app-header .global-search .search-box-clear').click();
    await expect(box).toHaveValue('');
    await expect(notice).toHaveCount(0);
    await expect.poll(painted).toBe(0);
  });

  test('[page:/notebooks/:notebookId/guidance] reads the Guidance of a notebook, rendered', async ({
    app,
    notebook,
    state,
    words,
  }) => {
    await app.goto(notebook.page('/guidance'));

    await expect(app.locator('article.content-pane .markdown[data-theme]')).toContainText(
      'Write one finding per note',
    );
    await expect(app).toHaveTitle(
      `[${state.environment}] ${words.guidance} · ${notebook.name} · MemorySmith`,
    );
    // Rewritten in place and never deleted on its page (#447).
    await expect(app.locator('.slot-delete')).toHaveCount(0);
  });

  test('[page:/notebooks/:notebookId/agent-profiles] lists the agent profiles of a notebook, each opened to its definition, writes it in the editor of a note, and deletes one (#586, #650)', async ({
    app,
    owner,
    notebook,
    state,
    words,
  }, testInfo) => {
    await owner.ok('PUT', `/knowledge/notebooks/${notebook.notebookId}/agent-profiles/Smith`, {
      description: 'A financial auditor who only reads the entries',
      content: '## Role\n\nAudits the entries of the year, and writes opinions.',
      baseRevision: null,
    });

    await app.goto(notebook.page('/agent-profiles'));
    await expect(app).toHaveTitle(
      `[${state.environment}] ${words.agentProfiles} · ${notebook.name} · MemorySmith`,
    );
    const card = app.locator('details.agent-profile-card', {
      has: app.locator('.template-card-title', { hasText: 'Smith' }),
    });
    await expect(card).toContainText('A financial auditor who only reads the entries');
    // Its definition is read when it opens, drawn as a note reads.
    await card.locator('summary').click();
    await expect(card.locator('.markdown').first()).toContainText('Audits the entries of the year');

    // Its definition is Markdown, written in the editor of a note (#650).
    await card.locator('.agent-profile-actions button').first().click();
    const editor = app.locator('.agent-profile-form .markdown-field .markdown-editor .cm-content');
    await expect(editor).toBeVisible();
    await editor.click();
    await app.keyboard.press('Control+End');
    await app.keyboard.type('\n\nNever writes an entry.', { delay: 20 });
    await testInfo.attach('agent-profile-editor.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await app.locator('.agent-profile-form button[type="submit"]').click();
    await expect(app.locator('.agent-profile-form')).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (
            await owner.ok<{ content: string }>(
              'GET',
              `/knowledge/notebooks/${notebook.notebookId}/agent-profiles/Smith`,
            )
          ).content,
      )
      .toMatch(/writes opinions\.\n\nNever writes an entry\.\s*$/);

    // The owner administers the notebook, so the card deletes it, asking first.
    await card.locator('.agent-profile-actions button.is-danger').click();
    await card.locator('.transfers-confirm button.is-danger').click();
    await expect(card).toHaveCount(0);
    const listed = await owner.ok<{ profiles: unknown[] }>(
      'GET',
      `/knowledge/notebooks/${notebook.notebookId}/agent-profiles`,
    );
    expect(listed.profiles).toEqual([]);
  });

  test('writes the Guidance in place, and a Template a folder did not have (#301)', async ({
    app,
    owner,
    notebook,
    words,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const typeAtEnd = async (scope: ReturnType<Page['locator']>, text: string) => {
      const editor = scope.locator('.markdown-editor .cm-content');
      await expect(editor).toBeVisible();
      await editor.click();
      await app.keyboard.press('Control+End');
      await app.keyboard.type(text, { delay: 20 });
    };

    await app.goto(notebook.page('/guidance'));
    await app.getByRole('button', { name: words.editNote, exact: true }).click();
    await typeAtEnd(app.locator('article.content-pane'), '\n\nOne more rule, typed on the page.');
    await expect
      .poll(
        async () =>
          (await owner.ok<{ guidance: { content: string } | null }>('GET', path)).guidance
            ?.content ?? '',
        { timeout: 20_000 },
      )
      .toContain('One more rule, typed on the page.');

    // A folder with no Template is offered an empty one, which the first save creates.
    const { folderId } = await owner.ok<{ folderId: string }>('POST', `${path}/folders`, {
      name: `No Template ${Date.now()}`,
      description: 'A folder for the case',
    });
    await app.goto(notebook.page(`/folders/${folderId.toLowerCase()}`));
    const card = app.locator('details.template-card');
    await card.locator('summary').click();
    await card.getByRole('button', { name: words.editNote, exact: true }).click();
    await typeAtEnd(card, '## Context\n\nWhat led here.');
    await expect
      .poll(
        async () =>
          (
            await owner.ok<{ content: string | null }>(
              'GET',
              `${path}/folders/${folderId}/template`,
            )
          ).content ?? '',
        { timeout: 20_000 },
      )
      .toContain('What led here.');
    // The editor stays open through the save that created the Template.
    await expect(card.locator('.markdown-editor .cm-content')).toBeVisible();
  });

  test('[page:/notebooks/:notebookId/templates] lists the Templates of a notebook by folder and opens one, which it never deletes (#447)', async ({
    app,
    notebook,
    owner,
    words,
  }, testInfo) => {
    // A Template with boxes: they show their state and answer no click (#440).
    const path = `/knowledge/notebooks/${notebook.notebookId}/folders/${notebook.folderId}/template`;
    const { revision } = await owner.ok<{ revision: { versionId: string } }>('GET', path);
    await owner.ok('PUT', path, {
      content: '## Finding\n\n## Verification\n\n- [ ] Reproduced\n- [x] Reported\n',
      baseRevision: revision.versionId,
    });
    await app.goto(notebook.page('/templates'));

    const box = app.locator('details.template-card', { hasText: 'Findings' });
    await box.locator('summary').click();
    await expect(box.getByRole('heading', { name: 'Verification' })).toBeVisible();
    const boxes = box.locator('input[type="checkbox"]');
    await expect(boxes).toHaveCount(2);
    for (const each of await boxes.all()) await expect(each).toBeDisabled();
    await testInfo.attach('template-boxes.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    // A Template is rewritten in place and never deleted on the page: an agent
    // or the API deletes one (RN-KNW-045, #447).
    await expect(box.getByRole('button', { name: words.deleteTemplate, exact: true })).toHaveCount(
      0,
    );
  });

  test('[page:/notebooks/:notebookId/graph] draws the graph of a notebook from its projection', async ({
    app,
    notebook,
    state,
    words,
  }) => {
    /**
     * The panel holds what the frontmatter declares, and a notebook that
     * declares nothing offers no panel at all. So the case writes a note with
     * a property first, and opens the graph once the projection has it.
     */
    const api = new Api(state.surfaces.api, await apiToken(state, state.accounts.owner));
    const tagged = await api.ok<{ noteId: string }>(
      'POST',
      `/knowledge/notebooks/${notebook.notebookId}/notes`,
      {
        folderId: notebook.folderId,
        content: `---\nname: Graph ${Date.now()}\nstatus: draft\n---\n\nA note with a property.\n`,
      },
    );
    await eventually(
      'the note with a property in the graph',
      () =>
        api.ok<{ nodes: { id?: string; noteId?: string }[] }>(
          'GET',
          `/discovery/notebooks/${notebook.notebookId}/graph`,
        ),
      (graph) => JSON.stringify(graph).includes(tagged.noteId),
    );

    const graph = app.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith(
        `/discovery/notebooks/${notebook.notebookId}/graph`,
      ),
    );
    await app.goto(notebook.page('/graph'));

    expect((await graph).status()).toBe(200);
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText(words.graph);
    await expect(app.locator('.graph-canvas-wrap canvas')).toBeAttached();

    // The panel opens behind the gear, and only when it is asked for (#220).
    const gear = app.getByRole('button', { name: words.openGraphControls });
    await expect(gear).toBeVisible();
    await expect(app.getByRole('button', { name: words.closeGraphControls })).toHaveCount(0);
    await gear.click();
    await expect(app.getByRole('button', { name: words.closeGraphControls })).toBeVisible();
  });

  test('[page:/notebooks/:notebookId/graph] draws the folders, files, tables and dashboards, and simulates three agents on staging (#502, #503)', async ({
    app,
    owner,
    notebook,
    words,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const hex = randomBytes(3).toString('hex');
    const table = `grafo-${hex}`;
    await owner.ok('POST', `${path}/tables`, {
      name: table,
      schema: {
        type: 'object',
        properties: { categoria: { type: 'string' }, valor: { type: 'number' } },
      },
    });
    await owner.ok('POST', `${path}/tables/${encodeURIComponent(table)}/rows`, {
      rows: [
        { categoria: 'mercado', valor: 120 },
        { categoria: 'casa', valor: 300 },
      ],
    });
    await owner.ok('POST', `${path}/dashboards`, {
      name: `Painel ${hex}`,
      definition: {
        layout: 'header-two-columns',
        components: [
          {
            id: 'total',
            type: 'kpi',
            slot: 'header',
            title: 'Total',
            source: { table, measure: 'sum(valor)' },
          },
        ],
      },
    });
    const file = `grafo-${hex}.png`;
    await owner.ok('POST', `${path}/files`, {
      name: file,
      description: 'Uma figura do grafo',
      mimeType: 'image/png',
      contentBase64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    });
    await owner.ok('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: [
        '---',
        `name: Grafo ${hex}`,
        'status: aberta',
        '---',
        '',
        `![Figura](../assets/${file})`,
        '',
        '```table',
        `table: ${table}`,
        '```',
        '',
      ].join('\n'),
    });
    await eventually(
      'the note showing the file and the table',
      async () => ({
        files: await owner.ok<{ attachments: Array<{ name: string; notes: unknown[] }> }>(
          'GET',
          `/discovery/notebooks/${notebook.notebookId}/attachments`,
        ),
        tables: await owner.ok<{ tables: Array<{ table: string; notes: unknown[] }> }>(
          'GET',
          `/discovery/notebooks/${notebook.notebookId}/table-uses`,
        ),
      }),
      ({ files, tables }) =>
        files.attachments.some((each) => each.name === file && each.notes.length > 0) &&
        tables.tables.some((each) => each.table === table && each.notes.length > 0),
    );

    await app.goto(notebook.page('/graph'));
    const canvas = app.locator('.graph-canvas-wrap canvas');
    // The drawing says what it holds by kind: notes, folders, files, tables, dashboards.
    await expect(canvas).toHaveAttribute('aria-label', /\d/);
    const counts = ((await canvas.getAttribute('aria-label')) ?? '').match(/\d+/g)?.map(Number);
    expect(counts).toHaveLength(5);
    const [notes, folders, files, tables, dashboards] = counts ?? [];
    expect(notes).toBeGreaterThan(0);
    expect(folders).toBeGreaterThan(0);
    expect(files).toBeGreaterThan(0);
    expect(tables).toBeGreaterThan(0);
    expect(dashboards).toBeGreaterThan(0);
    await app.waitForTimeout(2_500);
    await testInfo.attach('graph-kinds.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    // The gear switches the kinds of node, on by default, and the properties (#505).
    await app.getByRole('button', { name: words.openGraphControls }).click();
    const tablesSwitch = app.getByRole('switch', { name: words.graphTables });
    await expect(tablesSwitch).toBeChecked();
    // The notes come first, in blue, with no switch, and a switch on wears its colour (#511).
    await expect(app.locator('.graph-panel .graph-switch.is-static')).toHaveText(/^(Notes|Notas)$/);
    const tablesDot = app
      .locator('.graph-switch', { has: tablesSwitch })
      .locator('.graph-switch-dot');
    await expect(tablesDot).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const color = await tablesDot.evaluate(
      (dot) =>
        (dot.ownerDocument.defaultView?.getComputedStyle(dot).backgroundColor ?? '') as string,
    );
    await expect(tablesSwitch).toHaveCSS('background-color', color);
    await tablesSwitch.click();
    await expect(tablesSwitch).not.toBeChecked();
    await expect
      .poll(async () => ((await canvas.getAttribute('aria-label')) ?? '').match(/\d+/g)?.[3])
      .toBe('0');
    await testInfo.attach('graph-gear.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await tablesSwitch.click();
    await expect(tablesSwitch).toBeChecked();
    await app.getByRole('button', { name: words.closeGraphControls }).click();

    // The help under the gear says what each animation and each node means (#507).
    await app.getByRole('button', { name: words.graphHelp }).click();
    const help = app.getByRole('dialog', { name: words.graphHelp });
    await expect(help).toBeVisible();
    await expect(help.locator('.graph-help-sample')).toHaveCount(4);
    await testInfo.attach('graph-help.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await app.keyboard.press('Escape');
    await expect(help).toHaveCount(0);

    // Staging alone offers the simulation, and nothing of it reaches the server.
    await app.getByRole('button', { name: words.simulateAgents }).click();
    const working = app.locator('.graph-activity .graph-activity-who');
    await expect(working).toHaveCount(3, { timeout: 15_000 });
    await expect(app.locator('.graph-activity')).toContainText('Claude · Ana');
    await expect(app.locator('.graph-activity')).toContainText('Grok · Bruno');
    await expect(app.locator('.graph-activity')).toContainText('ChatGPT · Carla');
    for (const at of [1, 2, 3]) {
      await app.waitForTimeout(1_300);
      await testInfo.attach(`graph-simulation-${at}.png`, {
        body: await app.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });
    }
    await app.getByRole('button', { name: words.stopSimulation }).click();
    await expect(working).toHaveCount(0, { timeout: 15_000 });
    await expect(app.getByRole('button', { name: words.simulateAgents })).toBeVisible();
    const activity = await owner.ok<{ entries: Array<{ who?: { userId: string } }> }>(
      'GET',
      `/discovery/notebooks/${notebook.notebookId}/activity`,
    );
    expect(activity.entries.filter((entry) => entry.who?.userId.startsWith('simulated'))).toEqual(
      [],
    );
  });

  test('[page:/notebooks/:notebookId/dashboards] draws a dashboard an agent built over a table, under its period (#368)', async ({
    app,
    owner,
    notebook,
    words,
    appLocale,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const table = `contas-${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/tables`, {
      name: table,
      schema: {
        type: 'object',
        properties: {
          data: { type: 'string', format: 'date' },
          categoria: { type: 'string' },
          valor: { type: 'number' },
          status: { type: 'string', enum: ['aberta', 'paga'] },
          inicio: { type: 'string', format: 'date' },
          fim: { type: 'string', format: 'date' },
        },
      },
    });
    await owner.ok('POST', `${path}/tables/${encodeURIComponent(table)}/rows`, {
      rows: [
        {
          data: '2026-10-01',
          categoria: 'mercado',
          valor: 1250.75,
          status: 'paga',
          inicio: '2026-10-01',
          fim: '2026-10-10',
        },
        {
          data: '2026-10-12',
          categoria: 'casa',
          valor: 300,
          status: 'aberta',
          inicio: '2026-10-08',
          fim: '2026-10-25',
        },
        {
          data: '2026-09-20',
          categoria: 'saúde',
          valor: 80,
          status: 'aberta',
          inicio: '2026-09-20',
          fim: '2026-10-02',
        },
      ],
    });
    const name = `Contas ${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/dashboards`, {
      name,
      definition: {
        layout: 'header-two-columns',
        filters: [{ id: 'mes', type: 'period', column: 'data', label: 'Mês', default: '2026-10' }],
        components: [
          {
            id: 'total',
            type: 'kpi',
            slot: 'header',
            title: 'Total',
            source: { table, measure: 'sum(valor)' },
          },
          {
            id: 'pizza',
            type: 'donut',
            slot: 'left',
            title: 'Categorias',
            source: { table, group: 'categoria', measures: ['sum(valor)'] },
          },
          {
            id: 'quadro',
            type: 'kanban',
            slot: 'right',
            title: 'Quadro',
            source: { table },
            options: { lane: 'status', card: 'categoria' },
          },
          {
            id: 'gantt',
            type: 'gantt',
            slot: 'footer',
            title: 'Prazos',
            source: { table },
            options: { title: 'categoria', start: 'inicio', end: 'fim' },
          },
        ],
      },
    });

    await app.goto(notebook.page('/tables'));
    const nav = app.locator('aside#notebook-sidebar nav.notebook-nav > a.nav-row');
    await expect(nav.filter({ hasText: words.dashboards })).toBeVisible();
    const labels = (await nav.allInnerTexts()).map((label) => label.trim());
    expect(labels.indexOf(words.dashboards)).toBe(labels.indexOf(words.tables) + 1);
    await nav.filter({ hasText: words.dashboards }).click();
    await expect(app).toHaveURL(notebook.page('/dashboards'));

    await app.locator('.table-row', { hasText: name }).click();
    // October holds two of the three rows: the KPI says their sum in the reader's language.
    await expect(app.locator('.dash-kpi-value')).toHaveText(
      appLocale === 'pt_BR' ? '1.550,75' : '1,550.75',
    );
    await expect(app.locator('.dash-chart svg')).toBeVisible();
    await expect(app.locator('.dash-lane')).toHaveCount(2);
    // Nothing on the page changes the dashboard, for its owner either: an
    // agent deletes it through the connector (#487).
    await expect(app.locator('.dashboard-actions button')).toHaveCount(2);
    await expect(app.locator('.dashboard-actions .is-danger')).toHaveCount(0);
    // A read is told in the head, never by the charts (#489). One that brings
    // the same values leaves the chart drawn as it was, and says nothing.
    await app.locator('.dash-chart svg').evaluate((svg) => svg.setAttribute('data-kept', 'yes'));
    const refresh = app.locator('.dashboard-actions button').first();
    const read = () =>
      app.waitForResponse(
        (response) => response.request().method() === 'POST' && response.url().endsWith('/data'),
      );
    let landed = read();
    await refresh.click();
    await landed;
    await expect(refresh).toBeEnabled();
    await expect(app.locator('.dash-chart svg[data-kept="yes"]')).toHaveCount(1);
    await expect(app.locator('.dashboard-read[data-state="fresh"]')).toHaveCount(0);
    // One that brings new values moves the marks of the same chart, and the
    // head says it, to the eye and to a screen reader.
    await owner.ok('POST', `${path}/tables/${encodeURIComponent(table)}/rows`, {
      rows: [
        {
          data: '2026-10-20',
          categoria: 'casa',
          valor: 49.25,
          status: 'paga',
          inicio: '2026-10-20',
          fim: '2026-10-22',
        },
      ],
    });
    landed = read();
    await refresh.click();
    await landed;
    await expect(app.locator('.dashboard-read[data-state="fresh"]')).toBeVisible();
    await expect(app.locator('.dashboard-head [role="status"]')).not.toBeEmpty();
    await expect(app.locator('.dash-kpi-value')).toHaveText(
      appLocale === 'pt_BR' ? '1.600' : '1,600',
    );
    await expect(app.locator('.dash-chart svg[data-kept="yes"]')).toHaveCount(1);
    // The row written above has a start and an end, so it is a third bar.
    await expect(app.locator('.dash-gantt-row')).toHaveCount(3);
    await app.screenshot({
      animations: 'disabled',
      path: test.info().outputPath(`dashboard-${appLocale}.png`),
      fullPage: true,
    });
    await app.setViewportSize({ width: 390, height: 844 });
    await app.screenshot({
      animations: 'disabled',
      path: test.info().outputPath(`dashboard-${appLocale}-phone.png`),
      fullPage: true,
    });
  });

  test('draws a table block of a note as a Markdown table of the same note, paged and sorted as before (#403)', async ({
    app,
    owner,
    notebook,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const name = `custos-${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/tables`, {
      name,
      description: 'Custos de uma obra',
      schema: {
        type: 'object',
        properties: { item: { type: 'string' }, valor: { type: 'number' } },
        required: ['item'],
      },
    });
    await owner.ok('POST', `${path}/tables/${encodeURIComponent(name)}/rows`, {
      rows: [
        { item: 'Um item de nome longo o bastante para quebrar a linha da célula', valor: 10 },
        { item: 'Outro', valor: 20 },
      ],
    });
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: [
        '---',
        `name: Duas tabelas ${randomBytes(3).toString('hex')}`,
        '---',
        '',
        '| item | valor |',
        '| --- | ---: |',
        '| Um | 1 |',
        '',
        '```table',
        `table: ${name}`,
        'columns: item, valor',
        'total: valor',
        '```',
        '',
      ].join('\n'),
    });
    try {
      await app.goto(notebook.page(`/notes/${noteId}`));
      const markdown = app.locator('.markdown > table').first();
      const block = app.locator('.markdown .data-table table');
      await expect(block.locator('tbody tr')).toHaveCount(2);

      // The cells of the block are ruled as the Markdown table's are, and its
      // header scrolls with the note instead of sticking (#403). On the screen
      // a cell of the block holds one line, a longer value ending in an
      // ellipsis that its row shows whole (#491); the Markdown table wraps.
      await expect(markdown.locator('td').first()).toHaveCSS('white-space', 'normal');
      await expect(block.locator('td').first()).toHaveCSS('white-space', 'nowrap');
      await expect(block.locator('td').first()).toHaveCSS('text-overflow', 'ellipsis');
      for (const cell of [markdown.locator('td').first(), block.locator('td').first()]) {
        await expect(cell).toHaveCSS('border-left-style', 'solid');
      }
      await expect(block.locator('thead th').first()).toHaveCSS('position', 'static');
      // And it keeps what makes it a table of the notebook: its total.
      await expect(block.locator('tfoot')).toContainText('30');
    } finally {
      await owner.call('DELETE', `${path}/notes/${noteId}`);
      await owner.call('DELETE', `${path}/tables/${encodeURIComponent(name)}`);
    }
  });

  test('[page:/notebooks/:notebookId/tables] lists the tables of a notebook, opens one on its rows and its schema, and deletes it (#366)', async ({
    app,
    owner,
    notebook,
    words,
    appLocale,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const name = `gastos-${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/tables`, {
      name,
      description: 'Os gastos da casa',
      schema: {
        type: 'object',
        properties: {
          data: { type: 'string', format: 'date', description: 'Quando foi pago' },
          valor: { type: 'number' },
        },
        required: ['data'],
      },
    });
    await owner.ok('POST', `${path}/tables/${encodeURIComponent(name)}/rows`, {
      rows: [
        { data: '2026-10-29', valor: 1250.75 },
        { data: '2026-10-01', valor: 30 },
      ],
    });

    // A note shows the table through a block, paged and in the reader's language.
    const shows = `Mostra ${randomBytes(3).toString('hex')}`;
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: ${shows}\n---\n\n\`\`\`table\ntable: ${name}\nsort: data desc\ntotal: valor\n\`\`\`\n`,
    });
    await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
    await expect(
      app
        .locator('main, article')
        .getByText(appLocale === 'pt_BR' ? '1.250,75' : '1,250.75')
        .first(),
    ).toBeVisible();
    await expect(app.getByText(appLocale === 'pt_BR' ? '1.280,75' : '1,280.75')).toBeVisible();
    await app.screenshot({
      animations: 'disabled',
      path: test.info().outputPath(`table-block-${appLocale}.png`),
      fullPage: true,
    });

    await app.goto(notebook.page('/attachments'));
    // The entry sits between the attachments and the graph in the navigation.
    const nav = app.locator('aside#notebook-sidebar nav.notebook-nav > a.nav-row');
    await expect(nav.filter({ hasText: words.tables })).toBeVisible();
    const labels = (await nav.allInnerTexts()).map((label) => label.trim());
    expect(labels.indexOf(words.tables)).toBe(labels.indexOf(words.attachments) + 1);
    expect(labels.indexOf(words.dashboards)).toBe(labels.indexOf(words.tables) + 1);
    await nav.filter({ hasText: words.tables }).click();
    await expect(app).toHaveURL(notebook.page('/tables'));

    await app.locator('.table-row', { hasText: name }).click();
    const grid = app.locator('table.tables-grid');
    // A value in the reader's language, and a sort by clicking the column.
    await expect(grid).toContainText(appLocale === 'pt_BR' ? '1.250,75' : '1,250.75');
    await grid.getByRole('button', { name: 'valor' }).click();
    await expect(grid.locator('tbody tr').first()).not.toContainText(
      appLocale === 'pt_BR' ? '1.250,75' : '1,250.75',
    );
    await app.getByRole('tab', { name: words.tableSchema }).click();
    await expect(app.locator('table.schema-table')).toContainText('Quando foi pago');
    await app.screenshot({
      animations: 'disabled',
      path: test.info().outputPath(`tables-${appLocale}.png`),
      fullPage: true,
    });

    // The page only reads: a table is deleted through the connector alone (#462).
    await expect(app.getByRole('button', { name: words.deleteTable })).toHaveCount(0);
  });

  test('[page:/notebooks/:notebookId/tables] imports rows from a file into a table, checked before it writes, and refuses a file with a bad line whole (#615)', async ({
    app,
    owner,
    notebook,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const name = `livros-${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/tables`, {
      name,
      schema: {
        type: 'object',
        properties: { id: { type: 'integer' }, titulo: { type: 'string' } },
      },
      key: ['id'],
    });
    await app.goto(notebook.page('/tables'));
    await app.locator('.table-row', { hasText: name }).click();

    const dialog = app.locator('.import-rows-dialog');
    await app.locator('.table-import').click();
    await dialog.locator('input[type=file]').setInputFiles({
      name: `${name}.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify([
          { id: 1, titulo: 'Dom Casmurro' },
          { id: 2, titulo: 'Vidas Secas' },
        ]),
      ),
    });
    // Checked first: two rows go in, and nothing is written yet.
    await expect(dialog.locator('.import-rows-verdict')).toContainText('2', { timeout: 60_000 });
    await dialog.locator('.ask-dialog-foot button.is-primary').click();
    await expect(dialog.locator('.import-rows-verdict.is-done')).toBeVisible({ timeout: 60_000 });
    await dialog.locator('.ask-dialog-foot button.is-primary').click();
    const grid = app.locator('table.tables-grid');
    await expect(grid).toContainText('Vidas Secas');
    await expect(grid.locator('tbody tr')).toHaveCount(2);

    // A file with one line that does not fit is refused naming it, and the table is as it was.
    await app.locator('.table-import').click();
    await dialog.locator('input[type=file]').setInputFiles({
      name: `${name}.csv`,
      mimeType: 'text/csv',
      buffer: Buffer.from('id,titulo\n3,Iracema\nquatro,Memórias\n'),
    });
    await expect(dialog.locator('.import-rows-status.is-failure')).toContainText('Line 3', {
      timeout: 60_000,
    });
    await app.keyboard.press('Escape');
    await expect(grid.locator('tbody tr')).toHaveCount(2);
    const kept = await owner.ok<{ files: Array<{ name: string }> }>('GET', `${path}/files`);
    expect(kept.files.map((file) => file.name)).toEqual(
      expect.arrayContaining([`${name}.json`, `${name}.csv`]),
    );
  });

  test('[page:/notebooks/:notebookId/tables] a row of system-notes leads to its note, from the link and the row of a table block and from the Tables page (#524, #531)', async ({
    app,
    owner,
    notebook,
    words,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const task = `Tarefa ${randomBytes(3).toString('hex')}`;
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: ${task}\nsituacao: aberta\n---\n\nUma tarefa.\n`,
    });
    const list = `Lista ${randomBytes(3).toString('hex')}`;
    const { noteId: listId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: ${list}\n---\n\n\`\`\`table\ntable: system-notes\ncolumns: name, situacao\nwhere: situacao:aberta\n\`\`\`\n`,
    });
    const taskPage = new RegExp(`/notes/${noteId}$`, 'i');

    // The note is a row once Discovery projected what it declares.
    await expect(async () => {
      await app.goto(notebook.page(`/notes/${listId.toLowerCase()}`));
      // In the block's own rows: the sidebar names the task too.
      await expect(app.locator('.data-table').getByText(task).first()).toBeVisible({
        timeout: 3_000,
      });
    }).toPass({ timeout: 60_000 });
    // In a note, the name is a link to the note it is (#531)…
    const row = () => app.locator('.data-table tbody tr', { hasText: task }).first();
    await row().getByRole('link', { name: task }).click();
    await expect(app).toHaveURL(taskPage);
    // …and a click elsewhere on the row opens it whole, its dialog leading there too (#524).
    await app.goBack();
    await row().getByText('aberta', { exact: true }).click();
    const open = app.locator('.table-row-dialog').getByRole('link', { name: words.openNote });
    await open.click();
    await expect(app).toHaveURL(taskPage);

    // On the Tables page, the same.
    await app.goto(notebook.page('/tables'));
    await app.locator('.table-row', { hasText: 'system-notes' }).click();
    await app.locator('table.tables-grid tbody tr', { hasText: task }).click();
    await app.locator('.table-row-dialog').getByRole('link', { name: words.openNote }).click();
    await expect(app).toHaveURL(taskPage);
  });

  test('[page:/notebooks/:notebookId/attachments] lists the files of a notebook with the notes that show each (#307)', async ({
    app,
    owner,
    notebook,
    words,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const name = `curva-${randomBytes(3).toString('hex')}.png`;
    await owner.ok('POST', `${path}/files`, {
      name,
      description: 'A curva do relatório',
      mimeType: 'image/png',
      contentBase64: png,
    });
    const shows = `Mostra ${randomBytes(3).toString('hex')}`;
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: ${shows}\n---\n\n![Curva|50%](../assets/${name})\n`,
    });
    await eventually(
      'the note showing the file',
      () =>
        owner.ok<{ attachments: Array<{ name: string; notes: Array<{ noteId: string }> }> }>(
          'GET',
          `/discovery/notebooks/${notebook.notebookId}/attachments`,
        ),
      (found) => found.attachments.some((each) => each.name === name && each.notes.length === 1),
    );

    await app.goto(notebook.page('/graph'));
    // The entry sits above the tables and the graph in the navigation (#366), and opens the page.
    const nav = app.locator('aside#notebook-sidebar nav.notebook-nav > a.nav-row');
    await expect(nav.filter({ hasText: words.graph })).toBeVisible();
    const labels = (await nav.allInnerTexts()).map((label) => label.trim());
    expect(labels.indexOf(words.attachments)).toBe(labels.indexOf(words.tables) - 1);
    await nav.filter({ hasText: words.attachments }).click();
    await expect(app).toHaveURL(notebook.page('/attachments'));
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText(words.attachments);

    const row = app.locator('.attachment-row', { hasText: name });
    await expect(row).toContainText('A curva do relatório');
    await expect(row.getByRole('link', { name: `${words.download}: ${name}` })).toHaveAttribute(
      'href',
      /^https:\/\//,
    );
    // An image is previewed, and opens larger.
    await expect(row.locator('.attachment-thumb img')).toBeVisible();
    await row.locator('button.attachment-thumb').click();
    const dialog = app.getByRole('dialog', { name });
    await expect(dialog.locator('img.attachment-zoom')).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // The note that shows it is a link to the note.
    await row.getByRole('link', { name: shows }).click();
    await expect(app).toHaveURL(notebook.page(`/notes/${noteId.toLowerCase()}`));
  });

  test('opens the tree on the top-level folders, under their root, which folds them (#196, #749)', async ({
    app,
    notebook,
  }) => {
    await app.goto(notebook.page(`/folders/${notebook.folderId.toLowerCase()}`));

    const tree = app.locator('aside#notebook-sidebar ul.tree-root');
    await expect(
      tree.locator(':scope > li > .tree-folder a', { hasText: 'Findings' }),
    ).toBeVisible();
    // The trail starts on the shelf of the notebook, then the notebook, and
    // goes through the root of the folders to the folder (#422, #749).
    const crumbs = app.locator('.notebook-breadcrumb a');
    await expect(crumbs.first()).toHaveAttribute('href', '/notebooks');
    await expect(crumbs.nth(1)).toHaveText(notebook.name);
    await expect(crumbs.nth(2)).toHaveAttribute('href', /\/folders$/);
  });

  test('widens the sidebar with the window and names every row of the tree whole (#274)', async ({
    app,
    owner,
    notebook,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    let parentFolderId: string | null = null;
    const folders: string[] = [];
    for (const name of ['Decisions of the board', 'Year of the review', 'Third quarter']) {
      const { folderId }: { folderId: string } = await owner.ok<{ folderId: string }>(
        'POST',
        `${path}/folders`,
        { name, description: 'Where the case keeps a long name.', parentFolderId },
      );
      folders.push(folderId);
      parentFolderId = folderId;
    }
    const long = 'Resolution on the renewal of the maintenance contract of the archive';
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: parentFolderId,
      content: `---\nname: ${long}\n---\n\nWhat was resolved.\n`,
    });

    for (const width of [1280, 1440, 1920]) {
      await app.setViewportSize({ width, height: 900 });
      if (width === 1280) await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
      const row = app.locator('aside#notebook-sidebar a.tree-note', { hasText: long });
      // The structure reads again until it shows the note.
      await expect(row).toBeVisible({ timeout: 60_000 });
      // Pointing at a row reads its name whole, wherever the column cuts it.
      await expect(row).toHaveAttribute('title', long);
      // A name the column cuts is cut by an ellipsis: the row is a block, the
      // only box whose text draws one, and it overflows its own width.
      await expect(row).toHaveCSS('display', 'block');
      await expect(row).toHaveCSS('text-overflow', 'ellipsis');
      await expect(
        app.locator('aside#notebook-sidebar .tree-folder a', { hasText: 'Third quarter' }),
      ).toHaveAttribute('title', /^Third quarter\n/);

      // Measured once the note is drawn: a read of the page in between
      // redraws the pane, and a box measured then is no box at all.
      await expect(app.locator('article.content-pane .markdown[data-theme]')).toBeVisible();
      const sidebar = await app.locator('aside#notebook-sidebar').boundingBox();
      const pane = await app.locator('article.content-pane').first().boundingBox();
      // Wider than it was on a window that has the room, and never at the
      // cost of the reading column, which keeps its 780 px.
      if (width >= 1440) expect(sidebar?.width ?? 0).toBeGreaterThan(272);
      expect(pane?.width ?? 0).toBeGreaterThanOrEqual(779);
      expect((pane?.x ?? 0) + 1).toBeGreaterThanOrEqual((sidebar?.x ?? 0) + (sidebar?.width ?? 0));
      await testInfo.attach(`sidebar-${width}.png`, {
        body: await app.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });
    }
  });

  test('[page:/notebooks/:notebookId/folders/:folderId] lists the notes of a folder', async ({
    app,
    notebook,
    words,
  }) => {
    await app.goto(notebook.page(`/folders/${notebook.folderId.toLowerCase()}`));

    // The folder is named by the trail alone (#225, #231).
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText('Findings');
    await expect(app.getByRole('heading', { level: 1 })).toHaveCount(0);
    await expect(app.getByRole('heading', { name: words.notesInFolder })).toBeVisible();
    await expect(app.locator('a.note-row', { hasText: 'Checklist' })).toBeVisible();
  });

  test('[page:/notebooks/:notebookId/read] [page:/notebooks/:notebookId/folders/:folderId/read] reads a notebook, or a folder, as one text, on a phone too (#745)', async ({
    app,
    owner,
    notebook,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const { folderId } = await owner.ok<{ folderId: string }>('POST', `${path}/folders`, {
      name: 'Chapters',
      description: 'One note per chapter, read in order.',
    });
    for (const name of ['One', 'Two', 'Three']) {
      await owner.ok('POST', `${path}/notes`, {
        folderId,
        content: `---\nname: Chapter ${name}\n---\n\n${`Text of chapter ${name}.\n\n`.repeat(40)}`,
      });
    }
    await app.goto(notebook.page(`/folders/${folderId.toLowerCase()}/read`));
    const names = app.locator('.reading-note-name');
    await expect(names).toHaveText(['Chapter One', 'Chapter Two', 'Chapter Three'], {
      timeout: 60_000,
    });
    await expect(app.locator('.reading-note').first()).toContainText('Text of chapter One.');

    // The notebook whole, from the menu and in the same tab.
    const sidebar = app.locator('aside#notebook-sidebar');
    await sidebar.getByRole('switch').click();
    await expect(sidebar.locator('.tree-root')).toBeHidden();
    await sidebar.locator('a.nav-row[href$="/read"]').click();
    await expect(app).toHaveURL(notebook.page('/read'));

    // The band says the folder being read, and goes from one to the next.
    const band = app.locator('.reading-now');
    const [, , , , toLast] = await band.getByRole('button').all();
    await toLast!.click();
    await expect(band.locator('.reading-now-folder strong')).toHaveText(
      await app.locator('.reading-folder-name').last().innerText(),
    );
    await expect(toLast!).toHaveAttribute('aria-disabled', 'true');

    // And on a phone: the contents arrive at a note not loaded yet.
    await app.setViewportSize({ width: 390, height: 844 });
    await app.goto(notebook.page('/read'));
    await band.getByRole('button').first().click();
    await app.locator('.reading-panel a', { hasText: 'Chapter Three' }).click();
    const last = app.locator('.reading-note', { hasText: 'Chapter Three' });
    await expect(last).toContainText('Text of chapter Three.');
    await expect(last.locator('.reading-note-name')).toBeInViewport();
    // Of the page itself: the boxes around it cut what is wider than the phone.
    const box = await app
      .locator('.reading-page')
      .evaluate((page) => ({ scroll: page.scrollWidth, client: page.clientWidth }));
    expect(box.scroll).toBeLessThanOrEqual(box.client);
  });

  test('[page:/notebooks/:notebookId/print] [page:/notebooks/:notebookId/folders/:folderId/print] [page:/notebooks/:notebookId/pdf] [page:/notebooks/:notebookId/folders/:folderId/pdf] makes one PDF of a folder or of the notebook, whose one contents say the page of each note (#746)', async ({
    app,
    owner,
    notebook,
  }) => {
    test.setTimeout(400_000);
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const { folderId } = await owner.ok<{ folderId: string }>('POST', `${path}/folders`, {
      name: 'Parts',
      description: 'Printed together.',
    });
    // The same heading and the same footnote in each: their ids may not meet.
    for (const name of ['One', 'Two', 'Three']) {
      await owner.ok('POST', `${path}/notes`, {
        folderId,
        content: `---\nname: Part ${name}\n---\n\n## Summary\n\nSee[^1].\n\n${`Text of part ${name}.\n\n`.repeat(30)}[^1]: Foot of ${name}.\n`,
      });
    }
    // The contents of the file is the one the notebook's style prints.
    await owner.ok('PATCH', `${path}/style`, { contents: { headings: {} } });
    try {
      const folder = notebook.page(`/folders/${folderId.toLowerCase()}`);
      for (const address of [`${folder}/print`, notebook.page('/print')]) {
        await app.goto(address);
        await expect(app.locator('.print-preview')).toHaveAttribute('data-ready', 'true', {
          timeout: 90_000,
        });
        const printed = await app.locator('.print-preview').evaluate((preview) => {
          const sheets = [...preview.querySelectorAll('.pagedjs_page')];
          const ids = [...preview.querySelectorAll('[id]')].map((element) => element.id);
          return {
            repeated: ids.filter((id, at) => ids.indexOf(id) !== at),
            entries: [...preview.querySelectorAll('.contents-entry')].map((entry) => {
              const id = entry.getAttribute('href')?.slice(1) ?? '';
              const target = preview.querySelector(`[id="${id}"]`);
              const sheet = target?.closest('.pagedjs_page');
              return {
                name: entry.textContent,
                leadsTo: target?.textContent,
                sheet: sheet ? sheets.indexOf(sheet) + 1 : 0,
              };
            }),
          };
        });
        expect(printed.repeated).toEqual([]);
        const parts = printed.entries.filter(({ name }) => name?.startsWith('Part '));
        expect(parts.map(({ name }) => name)).toEqual(['Part One', 'Part Two', 'Part Three']);
        for (const { name, leadsTo, sheet } of printed.entries) {
          expect(leadsTo).toBe(name);
          expect(sheet).toBeGreaterThan(1);
        }
      }
      for (const address of [`${folder}/pdf`, notebook.page('/pdf')]) {
        const tab = await app.context().newPage();
        const download = tab.waitForEvent('download', { timeout: 150_000 }).then(() => 'made');
        const shown = tab.waitForURL(/\/prints\/[^/]+\.pdf/, { timeout: 150_000 }).then(
          () => 'made',
          () => new Promise<string>(() => undefined),
        );
        await tab.goto(address);
        expect(await Promise.race([download, shown])).toBe('made');
        await tab.close();
      }
    } finally {
      await owner.ok('PATCH', `${path}/style`, { contents: null });
    }
  });

  test('[page:/notebooks/:notebookId/folders/:folderId] orders the notes of a folder by name, chosen beside their heading (#262)', async ({
    app,
    owner,
    notebook,
    words,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const { folderId } = await owner.ok<{ folderId: string }>('POST', `${path}/folders`, {
      name: 'Minutes',
      description: 'One note per meeting, looked up by its name.',
    });
    for (const name of ['Ata 10', 'Ata 2', 'Ata 1']) {
      await owner.ok('POST', `${path}/notes`, {
        folderId,
        content: `---\nname: ${name}\n---\n\nWhat was decided.\n`,
      });
    }
    await app.goto(notebook.page(`/folders/${folderId.toLowerCase()}`));
    const rows = app.locator('.folder-page a.note-row');
    // By hand, the order they were written in; the structure reads again until it shows them.
    await expect(rows).toHaveText(['Ata 10', 'Ata 2', 'Ata 1'], { timeout: 60_000 });

    const group = app.locator('.folder-note-order').getByRole('radiogroup');
    const order = group.getByRole('radio');
    // What each order does is the description of the group, heard without
    // opening the (i) (#273).
    await expect(group).toHaveAccessibleDescription(words.noteOrderHintManual);
    await order.nth(1).click();
    await expect(order.nth(1)).toHaveAttribute('aria-checked', 'true');
    await expect(rows).toHaveText(['Ata 1', 'Ata 2', 'Ata 10']);
    await expect(group).toHaveAccessibleDescription(words.noteOrderHintAlphabetical);

    // The (i) opens it on a click, and the chosen label wears the colour of
    // its button rather than the grey of the count beside the heading (#273).
    const hint = app.getByRole('button', { name: words.noteOrderHint });
    await hint.click();
    await expect(hint).toHaveAttribute('aria-expanded', 'true');
    await expect(app.locator('.folder-note-order').getByRole('note')).toHaveText(
      words.noteOrderHintAlphabetical,
    );
    const colours = await order.nth(1).evaluate((button) => {
      const scope = globalThis as unknown as {
        getComputedStyle(element: object): { color: string };
      };
      const label = (button as unknown as { querySelector(s: string): object }).querySelector(
        '.segmented-label',
      );
      return {
        button: scope.getComputedStyle(button).color,
        label: scope.getComputedStyle(label).color,
      };
    });
    expect(colours.label).toBe(colours.button);
    await testInfo.attach('order-hint.png', {
      body: await app
        .locator('.folder-group', { has: group })
        .screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await app.keyboard.press('Escape');
    await expect(app.locator('.folder-note-order').getByRole('note')).toBeHidden();
    await expect(hint).toHaveAttribute('aria-expanded', 'false');
    // And the tree beside the page agrees.
    await expect(
      app.locator('aside#notebook-sidebar .tree-folder', { hasText: 'Minutes' }).first(),
    ).toBeVisible();
    await order.nth(0).click();
    await expect(rows).toHaveText(['Ata 10', 'Ata 2', 'Ata 1']);
  });

  test('[page:/notebooks/:notebookId/folders/:folderId] shows the notes of a folder as a table: their status, when and by whom, sorted by any column and back (#416)', async ({
    app,
    owner,
    notebook,
    words,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const { folderId } = await owner.ok<{ folderId: string }>('POST', `${path}/folders`, {
      name: 'Proposals',
      description: 'One note per proposal, with where it stands.',
    });
    // Written one after another, so the last written is the last changed.
    for (const [name, status] of [
      ['Gamma', 'open'],
      ['Alpha', 'done'],
      ['Beta', 'open'],
    ]) {
      await owner.ok('POST', `${path}/notes`, {
        folderId,
        content: `---\nname: ${name}\nstatus: ${status}\n---\n\nWhat is proposed.\n`,
      });
    }
    await app.goto(notebook.page(`/folders/${folderId.toLowerCase()}`));
    const table = app.locator('table.folder-notes-table');
    const names = table.locator('a.note-row');
    await expect(names).toHaveText(['Gamma', 'Alpha', 'Beta'], { timeout: 60_000 });

    // The notebook declares `status`, so it is the column shown, as chips; the
    // projection that reads it may be a moment behind the notes.
    await expect(table.getByRole('columnheader', { name: 'status' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      table.locator('tbody tr', { hasText: 'Alpha' }).locator('.property-chip'),
    ).toHaveText('done', { timeout: 60_000 });
    // Written by the person reading, through the API: "you".
    await expect(table.locator('tbody tr', { hasText: 'Beta' })).toContainText(words.you);

    // A column sorts up, then down, and the folder order is one press away.
    const changed = table.getByRole('columnheader', { name: words.columnChanged });
    await changed.getByRole('button').click();
    await changed.getByRole('button').click();
    await expect(changed).toHaveAttribute('aria-sort', 'descending');
    await expect(names.first()).toHaveText('Beta');
    await table.getByRole('columnheader', { name: words.columnName }).getByRole('button').click();
    await expect(names).toHaveText(['Alpha', 'Beta', 'Gamma']);
    await app.getByRole('button', { name: words.folderOrder }).click();
    await expect(names).toHaveText(['Gamma', 'Alpha', 'Beta']);
  });

  test('[page:/notebooks/:notebookId/folders/:folderId] renames a folder and changes its description from its bar, and refuses a name a sibling holds (#278)', async ({
    app,
    owner,
    notebook,
    words,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const suffix = randomBytes(3).toString('hex');
    const { folderId } = await owner.ok<{ folderId: string }>('POST', `${path}/folders`, {
      name: `Drafts ${suffix}`,
      description: 'Whatever is still being written.',
    });
    await app.goto(notebook.page(`/folders/${folderId.toLowerCase()}`));
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText(
      `Drafts ${suffix}`,
      { timeout: 60_000 },
    );

    await app.getByRole('button', { name: words.folderEdit, exact: true }).click();
    const dialog = app.getByRole('dialog', { name: words.folderEditHeading });
    await dialog.getByLabel(words.folderEditName, { exact: true }).fill(`Proposals ${suffix}`);
    await dialog
      .getByLabel(words.folderEditDescription, { exact: true })
      .fill('One proposal per note, until it is decided.');
    await expect(dialog.getByText('43/500')).toBeVisible();
    await testInfo.attach('folder-edit-dialog.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await dialog.getByRole('button', { name: words.folderEditSave, exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // The trail, the page and the tree show it at once, and the API agrees.
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText(
      `Proposals ${suffix}`,
    );
    await expect(app.locator('.folder-description')).toHaveText(
      'One proposal per note, until it is decided.',
    );
    await expect(
      app.locator('aside#notebook-sidebar .tree-folder a', { hasText: `Proposals ${suffix}` }),
    ).toBeVisible();

    // Findings sits at the same level, so its name is refused in the dialog.
    await app.getByRole('button', { name: words.folderEdit, exact: true }).click();
    const refusing = app.getByRole('dialog', { name: words.folderEditHeading });
    await refusing.getByLabel(words.folderEditName, { exact: true }).fill('Findings');
    await refusing.getByRole('button', { name: words.folderEditSave, exact: true }).click();
    await expect(refusing.getByRole('alert')).toContainText(words.folderEditNameTaken);
    await testInfo.attach('folder-edit-refused.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await app.keyboard.press('Escape');
    // Closed before the window narrows, or it would come back as a sheet. The
    // native dialog leaves the screen on Escape and tells the page a moment
    // later; narrowing in between swaps it for a sheet that never heard it
    // closed, so the case waits for the element to leave the page itself.
    await expect(refusing).toHaveCount(0);
    await expect(app.locator('dialog.move-dialog')).toHaveCount(0);
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText(
      `Proposals ${suffix}`,
    );

    // On a phone it rises as a sheet from the foot of the screen.
    await app.setViewportSize({ width: 390, height: 844 });
    await app.locator('.notebook-bar button.button.is-bar').first().click();
    const sheet = app.getByRole('dialog', { name: words.folderEditHeading });
    await expect(sheet.getByLabel(words.folderEditDescription, { exact: true })).toBeVisible();
    await testInfo.attach('folder-edit-sheet-phone.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await app.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  });

  test('[page:/notebooks/:notebookId/notes/:noteId] draws a note through the published renderer, in light, dark and on a phone, and ticks a box inside a callout (#291)', async ({
    app,
    owner,
    notebook,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const suffix = randomBytes(3).toString('hex');
    await owner.ok('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: Embedded ${suffix}\n---\n\nThe embedded text, drawn in place.\n`,
    });
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: [
        '---',
        `name: Renderer ${suffix}`,
        '---',
        '',
        `A claim with a footnote.[^1] And [[Nobody wrote ${suffix}]].`,
        '',
        `![[Embedded ${suffix}]]`,
        '',
        '> [!note] Inside a callout',
        '> - [ ] A box in a callout',
        '',
        '$$',
        'E = mc^2',
        '$$',
        '',
        '```mermaid',
        'flowchart LR',
        '  A --> B',
        '```',
        '',
        '[^1]: The definition, after the embed.',
        '',
      ].join('\n'),
    });

    const look = async (name: string) => {
      await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
      const note = app.locator('.content-pane .markdown[data-theme]').first();
      await expect(note.locator('.embed')).toContainText('The embedded text, drawn in place.', {
        timeout: 60_000,
      });
      await expect(
        note.locator('.wikilink-pending', { hasText: `Nobody wrote ${suffix}` }),
      ).toBeVisible();
      await expect(note.locator('.katex').first()).toBeVisible();
      await expect(note.locator('.mermaid-diagram svg')).toBeVisible({ timeout: 30_000 });
      // The reference before the embed and the definition after it are one
      // footnote, numbered once, at the end of the note.
      await expect(note.locator('section.footnotes')).toContainText(
        'The definition, after the embed.',
      );
      await testInfo.attach(name, {
        body: await app.screenshot({ animations: 'disabled', fullPage: true }),
        contentType: 'image/png',
      });
      return note;
    };

    const note = await look('renderer-light.png');
    await expect(note).toHaveAttribute('data-theme', 'light');

    // The box inside the callout writes its own line back, and nothing else.
    await note.locator('.callout li.task-item').getByRole('checkbox').check();
    await expect(app.locator('.write-status')).toHaveAttribute('data-state', 'saved', {
      timeout: 15_000,
    });
    const stored = await owner.ok<{ content: string }>('GET', `${path}/notes/${noteId}`);
    expect(stored.content).toContain('> - [x] A box in a callout');
    expect(stored.content).toContain('[^1]: The definition, after the embed.');

    await app.addInitScript(() => {
      localStorage.setItem(
        'memorysmith.preferences',
        JSON.stringify({ state: { theme: 'dark' }, version: 0 }),
      );
    });
    const dark = await look('renderer-dark.png');
    await expect(dark).toHaveAttribute('data-theme', 'dark');

    await app.setViewportSize({ width: 390, height: 844 });
    await look('renderer-phone.png');
  });

  test('[page:/notebooks/:notebookId/notes/:noteId] ticks two boxes whose writes chain, and shows them ticked on coming back', async ({
    app,
    notebook,
    owner,
  }) => {
    await app.goto(notebook.page(`/notes/${notebook.noteId.toLowerCase()}`));
    await expect(app.getByRole('heading', { level: 1, name: 'Checklist' })).toBeVisible();

    const status = app.locator('.write-status');
    const box = (item: string) =>
      app.locator('li.task-item', { hasText: item }).getByRole('checkbox');

    // The defect this guards: the second write of a checklist conflicted with
    // the first, because the page kept the revision it loaded with.
    await box('first').check();
    await expect(status).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
    await box('second').check();
    await expect(status).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });

    const stored = await owner.ok<{ content: string }>(
      'GET',
      `/knowledge/notebooks/${notebook.notebookId}/notes/${notebook.noteId}`,
    );
    expect(stored.content).toContain('- [x] first');
    expect(stored.content).toContain('- [x] second');

    // And this one: coming back to a note inside the application showed the
    // state from before its own write, from a cache nobody told to forget. It
    // leaves through the folder: the title of the notebook resumes the note
    // last read, which is this one, so it would never leave at all.
    await app.locator('aside#notebook-sidebar .tree-folder a', { hasText: 'Findings' }).click();
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText('Findings');
    await app.locator('a.note-row', { hasText: 'Checklist' }).click();
    await expect(box('first')).toBeChecked();
    await expect(box('second')).toBeChecked();
  });

  test('[page:/notebooks/:notebookId/notes/:noteId] edits a note in place, saving as it goes, shows the session as one entry of the history, and lets a write it did not see be kept or overwritten (#300)', async ({
    app,
    owner,
    notebook,
    words,
  }, testInfo) => {
    // Its own note: the cases of this run that read the fixture's note by its
    // content would see this one's edits.
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const name = `In place ${randomBytes(3).toString('hex')}`;
    // A wikilink that resolves, in a callout and in a table: the editor draws
    // both in a React root of its own, outside the router of the page (#300).
    const target = `${name} target`;
    await owner.ok('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: ${target}\n---\n\nReached.\n`,
    });
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: ${name}\nstatus: draft\n---\n\n> [!abstract] Who\n> A callout reaching [[${target}]].\n\n| a  | b |\n|---|:-:|\n| 1 | [[${target}]] |\n\nFirst take.\n`,
    });
    const crashes: string[] = [];
    app.on('pageerror', (error) => crashes.push(error.message));
    const stored = () =>
      owner.ok<{ content: string; revision: { versionId: string } }>(
        'GET',
        `${path}/notes/${noteId}`,
      );
    const opened = await stored();

    await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
    const toEdit = app.getByRole('button', { name: words.editNote, exact: true });
    const toRead = app.getByRole('button', { name: words.readNote, exact: true });
    const editor = app.locator('.markdown-editor .cm-content');
    const save = app.locator('.edit-save');

    // Opening the editor and leaving it writes nothing: a byte nobody touched
    // is never rewritten (RN-KNW-028).
    await toEdit.click();
    await expect(editor).toBeVisible();
    // Every block is drawn, the ones holding a resolved link included.
    await expect(editor.locator('.callout')).toContainText('A callout reaching');
    await expect(editor.locator('table')).toContainText(target);
    expect(crashes).toEqual([]);
    await toRead.click();
    await expect(editor).toHaveCount(0);
    expect(await stored()).toEqual(opened);

    // Typing saves after a pause, a revision per pause and never per key.
    await toEdit.click();
    await editor.click();
    await app.keyboard.press('ControlOrMeta+End');
    await app.keyboard.type(' A sentence this case typed.');
    await expect(save).toHaveAttribute('data-save', 'saved', { timeout: 15_000 });
    await app.keyboard.type(' And a second pause.');
    await expect
      .poll(async () => (await stored()).content, { timeout: 15_000 })
      // The end of the note is the empty line after its last line break.
      .toContain('First take.\n A sentence this case typed. And a second pause.');
    await testInfo.attach('editor.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await toRead.click();
    await expect(app.getByText('And a second pause.')).toBeVisible();
    // The table keeps the spacing it was typed with: only the edited line changed.
    expect((await stored()).content).toContain('| a  | b |\n|---|:-:|');

    // The saves of the session are one entry of the history (RN-AUD-013).
    await app.getByRole('button', { name: words.historyButton, exact: true }).click();
    const history = app.getByRole('dialog', { name: words.historyHeading });
    await expect(history.locator('.history-session')).toHaveCount(1, { timeout: 15_000 });
    await expect(history.locator('.history-session')).toContainText(words.editSession);
    await app.keyboard.press('Escape');

    /**
     * A write the screen did not see, made while the editor is open: the next
     * save is refused, and the person chooses — here, to save anyway, which
     * writes on the revision that now exists and keeps theirs in the history.
     */
    await toEdit.click();
    const before = await stored();
    await owner.ok('PUT', `${path}/notes/${noteId}`, {
      content: `${before.content}\nWritten around the interface.\n`,
      baseRevision: before.revision.versionId,
      message: 'A write the screen never saw',
    });
    await editor.click();
    await app.keyboard.press('ControlOrMeta+End');
    await app.keyboard.type(' And one more.');
    await expect(save).toHaveAttribute('data-save', 'failed', { timeout: 15_000 });
    // The choice opens by itself, without a click on the status: the person
    // typing is told, and the note is held until they choose (#300).
    const notice = app.getByRole('dialog', { name: words.conflict });
    await expect(notice).toBeVisible();
    await testInfo.attach('editor-conflict.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await notice.getByRole('button', { name: words.saveAnyway }).click();
    await expect(save).toHaveAttribute('data-save', 'saved', { timeout: 15_000 });
    const after = (await stored()).content;
    expect(after).toContain('And one more.');
    expect(after).not.toContain('Written around the interface.');
    await app.getByRole('button', { name: words.historyButton, exact: true }).click();
    await expect(history.getByText('A write the screen never saw')).toBeVisible({
      timeout: 15_000,
    });
  });

  test('[page:/notebooks/:notebookId/notes/:noteId] keeps the bar and the corner of a long note in view while it is read, on a computer and on a phone (#300)', async ({
    app,
    owner,
    notebook,
    words,
  }) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const lines = Array.from(
      { length: 40 },
      (_, i) => `Paragraph ${i}, long enough to fill a line of the note.`,
    ).join('\n\n');
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: Long ${randomBytes(3).toString('hex')}\n---\n\n${lines}\n`,
    });
    const edit = app.getByRole('button', { name: words.editNote, exact: true });
    const bar = app.locator('.notebook-bar').first();
    for (const [width, height] of [
      [1280, 800],
      [390, 844],
    ] as const) {
      await app.setViewportSize({ width, height });
      await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
      await expect(edit).toBeVisible();
      // Read down the note, as a person does, far past its top.
      await app.mouse.move(width - 40, height / 2);
      for (let step = 0; step < 10; step++) await app.mouse.wheel(0, 300);
      await expect(app.getByText('Paragraph 0,', { exact: false })).not.toBeInViewport();
      // The bar stays at the top, and the corner of the note under it.
      const barBox = await bar.boundingBox();
      const editBox = await edit.boundingBox();
      expect(barBox!.y).toBeGreaterThanOrEqual(0);
      expect(editBox!.y).toBeGreaterThanOrEqual(barBox!.y + barBox!.height - 1);
      expect(editBox!.y).toBeLessThan(barBox!.y + barBox!.height + 40);
    }
  });

  test('[page:/notebooks/:notebookId/notes/:noteId] keeps the line being typed where it is on the screen, across a save (#300)', async ({
    app,
    owner,
    notebook,
    words,
  }) => {
    // A long note with blocks above the line typed: the editor draws each of
    // them in a root of its own, and a block drawn again is empty for an
    // instant, which shrank the note under the caret and scrolled the pane by
    // hundreds of pixels on the first key and on the first after each save.
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const filler = (word: string) =>
      Array.from(
        { length: 8 },
        (_, i) => `${word} paragraph ${i}, long enough to fill a line of the note.`,
      ).join('\n\n');
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: Steady ${randomBytes(3).toString('hex')}\nstatus: draft\n---\n\n${filler('Upper')}\n\n> [!note] A callout\n> Inside it.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n$$\nE = mc^2\n$$\n\nThe line typed here.\n\n${filler('Lower')}\n`,
    });
    await app.setViewportSize({ width: 1280, height: 800 });
    await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
    await app.getByRole('button', { name: words.editNote, exact: true }).click();
    const editor = app.locator('.markdown-editor .cm-content');
    await expect(editor).toBeVisible();

    // The editor draws only the lines near the screen: the pane is scrolled by
    // the wheel, as a person does, until the line is in the middle of it.
    const line = editor.locator('.cm-line', { hasText: 'The line typed here.' });
    await app.mouse.move(780, 400);
    await expect(async () => {
      const box = (await line.count()) ? await line.boundingBox() : null;
      if (!box || box.y > 600) await app.mouse.wheel(0, 200);
      else if (box.y < 300) await app.mouse.wheel(0, -100);
      expect(box !== null && box.y >= 300 && box.y <= 600).toBe(true);
    }).toPass({ intervals: [150], timeout: 30_000 });
    await line.click();
    await app.keyboard.press('End');
    // Where the caret stands on the screen, which is what a person typing watches.
    const caretY = () =>
      app.evaluate(() => {
        const page = globalThis as unknown as {
          getSelection: () => {
            getRangeAt: (index: number) => { getBoundingClientRect: () => { top: number } };
          };
        };
        return Math.round(page.getSelection().getRangeAt(0).getBoundingClientRect().top);
      });
    const before = await caretY();

    const save = app.locator('.edit-save');
    await app.keyboard.type(' First', { delay: 50 });
    expect(Math.abs((await caretY()) - before)).toBeLessThan(8);
    await expect(save).toHaveAttribute('data-save', 'saved', { timeout: 15_000 });
    await app.keyboard.type(' and after the save.', { delay: 50 });
    expect(Math.abs((await caretY()) - before)).toBeLessThan(8);
    await expect(save).toHaveAttribute('data-save', 'saved', { timeout: 15_000 });
    expect(Math.abs((await caretY()) - before)).toBeLessThan(8);
    expect(
      (await owner.ok<{ content: string }>('GET', `${path}/notes/${noteId}`)).content,
    ).toContain('The line typed here. First and after the save.');
  });

  test("[page:/notebooks/:notebookId/notes/:noteId/print] [page:/notebooks/:notebookId/notes/:noteId/pdf] prints a note alone on A4, white whatever the theme, laid as its notebook's style says: its properties below its title or on a page of their own, only the keys it names under its heading, its tables inside the margins and either orientation; Generate PDF opens a tab that becomes the file (#258, #493, #522, #530)", async ({
    app,
    owner,
    notebook,
    words,
  }, testInfo) => {
    test.setTimeout(300_000);
    // How a note prints is its notebook's style, which this case sets and
    // gives back as it found it (#493).
    const styled = (style: Record<string, unknown>) =>
      owner.ok('PATCH', `/knowledge/notebooks/${notebook.notebookId}/style`, style);
    const DEFAULT = {
      properties: {},
      contents: null,
      numbering: 'none',
      orientation: 'portrait',
      printTables: 'wrap',
      appendixOrientation: null,
    };
    await styled(DEFAULT);
    try {
      const long =
        'anIdentifierWithNoPlaceToBreak_0123456789_abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJ';
      const wide = [
        '| Field | Kind | Example | Default | Owner | Since | Notes | Status |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        `| \`${long}\` | string | \`${long}\` | none | platform team | 0.10.0 | Read by every agent before it writes anything in the notebook | kept |`,
      ].join('\n');
      const { noteId } = await owner.ok<{ noteId: string }>(
        'POST',
        `/knowledge/notebooks/${notebook.notebookId}/notes`,
        {
          folderId: notebook.folderId,
          content:
            '---\nname: On paper\nstatus: draft\n---\n\nA line with a [link](https://example.org).[^paper]\n\n' +
            '> [!warning] Mind this\n> A callout keeps its colour.\n\n```ts\nconst answer = 42;\n```\n\n' +
            `${wide}\n\n[^paper]: A footnote, linked both ways on the paper too.\n`,
        },
      );
      // The reader chose the dark theme.
      await app.addInitScript(() => {
        localStorage.setItem(
          'memorysmith.preferences',
          JSON.stringify({ state: { theme: 'dark' }, version: 0 }),
        );
      });
      await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
      await expect(app.locator('html')).toHaveAttribute('data-theme', 'dark');

      // The page the server's browser lays the PDF on (#263), which no link of
      // the interface reaches since #522: opened here as the renderer opens it.
      const paper = await app.context().newPage();
      await paper.goto(notebook.page(`/notes/${noteId.toLowerCase()}/print`));
      // Nothing of a preview is left on it: no bar, no button (#522).
      await expect(paper.getByRole('button')).toHaveCount(0);
      // The note as drawn, off screen, carries the choices; the preview, its pages.
      const body = paper.locator('.print-source article[data-placement]');
      const end = paper.locator('.print-source .note-properties.print-end');
      const preview = paper.locator('.print-preview');
      const pages = preview.locator('.pagedjs_page');
      await expect(paper.locator('#notebook-sidebar, .notebook-bar')).toHaveCount(0);
      await expect(preview).toHaveAttribute('data-ready', 'true');
      await expect(paper).toHaveTitle('On paper');
      // A footnote and its way back land on the pages, the ones the PDF holds,
      // and never on the hidden drawing of the same note (#520).
      const anchors = await preview.evaluate((pagesOf) =>
        [...pagesOf.querySelectorAll('a[href^="#"]')].map((link) => {
          const target = pagesOf.ownerDocument.getElementById(
            decodeURIComponent(link.getAttribute('href')!.slice(1)),
          );
          return target !== null && pagesOf.contains(target);
        }),
      );
      expect(anchors.length).toBeGreaterThanOrEqual(2);
      expect(anchors.every(Boolean)).toBe(true);

      // Light while it is open, and the choice of the reader is left as it was.
      await expect(paper.locator('html')).toHaveAttribute('data-theme', 'light');
      expect(await paper.evaluate(() => localStorage.getItem('memorysmith.preferences'))).toContain(
        '"dark"',
      );
      // The note is drawn on the paper, with no colour of the screen behind it (#425).
      const behind = await preview.locator('.pagedjs_page .markdown').evaluateAll((notes) =>
        notes.map(
          (note) =>
            (
              globalThis as unknown as {
                getComputedStyle(element: object): { backgroundColor: string };
              }
            ).getComputedStyle(note).backgroundColor,
        ),
      );
      expect(behind.length).toBeGreaterThan(0);
      for (const colour of behind) expect(colour).toBe('rgba(0, 0, 0, 0)');

      // The page offers no choice of its own: the style decides (#493).
      await expect(paper.getByRole('radiogroup')).toHaveCount(0);
      const restyled = async (style: Record<string, unknown>) => {
        await styled(style);
        await paper.reload();
      };
      const status = paper.locator('.print-source .metadata-property-value', { hasText: 'draft' });
      // A choice lays the pages again; the preview says when they are laid.
      const laid = async () => {
        await expect(preview).toHaveAttribute('data-ready', 'true');
        return pages.count();
      };
      // A table is measured on the note as drawn, at the width of the paper less
      // its margins, which is the width a page gives it.
      type Measured = { fits: boolean; size: string };
      const measure = () =>
        paper.evaluate((): Measured => {
          type Box = { scrollWidth: number; parentElement: { clientWidth: number } | null };
          const scope = globalThis as unknown as {
            document: { querySelector(selector: string): object | null };
            getComputedStyle(element: object): { fontSize: string };
          };
          const table = scope.document.querySelector('.print-source article[data-placement] table');
          const box = table as Box | null;
          return {
            fits: box !== null && box.scrollWidth <= (box.parentElement?.clientWidth ?? 0) + 1,
            size: table ? scope.getComputedStyle(table).fontSize : '',
          };
        });
      // Each page of the preview is pictured, and the PDF is made in print media,
      // which is the media it is laid out in.
      const pdfOf = async (name: string) => {
        const viewport = paper.viewportSize();
        await paper.setViewportSize({ width: 1400, height: 1400 });
        for (let index = 0; index < (await pages.count()); index++) {
          await testInfo.attach(`${name}-${index + 1}.png`, {
            body: await pages.nth(index).screenshot({
              animations: 'disabled',
              style: '.environment-banner { visibility: hidden !important; }',
            }),
            contentType: 'image/png',
          });
        }
        if (viewport) await paper.setViewportSize(viewport);
        await paper.emulateMedia({ media: 'print' });
        const bytes = await paper.pdf({ preferCSSPageSize: true });
        await paper.emulateMedia({ media: 'screen' });
        await testInfo.attach(`${name}.pdf`, { body: bytes, contentType: 'application/pdf' });
        const text = bytes.toString('latin1');
        const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(text);
        return {
          width: Number(box?.[1]),
          height: Number(box?.[2]),
          pages: (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length,
        };
      };

      // By default the properties stand below the title, every one of them,
      // and the text follows on the same page (#530). The drawn note is never
      // seen, so it is read by its elements and not by the roles a reader
      // would be given; the pages are what is seen.
      await expect(body.locator('h1')).toHaveText('On paper');
      await expect(status).toHaveCount(1);
      await expect(end).toHaveCount(0);
      await laid();
      await expect(pages.nth(0)).toContainText('On paper');
      await expect(pages.nth(0)).toContainText('draft');
      await expect(pages.nth(0)).toContainText('A line with');
      // The page scrolls inside itself, so the banner of the environment keeps
      // the last row of the window and never runs over a page.
      expect(
        await paper.evaluate(() => {
          const scope = globalThis as unknown as {
            document: { documentElement: { scrollHeight: number } };
            innerHeight: number;
          };
          return scope.document.documentElement.scrollHeight <= scope.innerHeight;
        }),
      ).toBe(true);

      // A wide table wraps inside the margins, a short word whole and only what
      // has no place to break broken, and the Copy button of a block is not on
      // the paper. The paper is upright A4, 595.28 by 841.89 points as Chromium
      // rounds them (594.96 by 841.92), and it is the pages of the preview.
      expect((await measure()).fits).toBe(true);
      const lines = await paper.evaluate(() => {
        type Range = {
          selectNodeContents(node: object): void;
          getClientRects(): { length: number };
        };
        const scope = globalThis as unknown as {
          document: {
            querySelectorAll(selector: string): Iterable<{ textContent: string | null }>;
            createRange(): Range;
          };
        };
        const kind = [...scope.document.querySelectorAll('.print-preview th')].find(
          (cell) => cell.textContent?.trim() === 'Kind',
        );
        if (!kind) return -1;
        const range = scope.document.createRange();
        range.selectNodeContents(kind);
        return range.getClientRects().length;
      });
      expect(lines).toBe(1);
      await expect(preview.locator('.copy-action').first()).toBeHidden();
      const upright = await pdfOf('portrait-start-wrap');
      expect(upright.width).toBeCloseTo(595.28, 0);
      expect(upright.height).toBeCloseTo(841.89, 0);
      expect(upright.pages).toBe(await pages.count());

      // Or it keeps its lines and shrinks its type until it fits.
      const wrapped = (await measure()).size;
      await restyled({ printTables: 'shrink' });
      await expect(body).toHaveAttribute('data-tables', 'shrink');
      await laid();
      const shrunk = await measure();
      expect(shrunk.fits).toBe(true);
      expect(parseFloat(shrunk.size)).toBeLessThan(parseFloat(wrapped));
      await pdfOf('portrait-start-shrink');

      // The page lies sideways, on A4 just the same, in the preview and on paper.
      await restyled({ orientation: 'landscape' });
      await expect(paper.locator('.print-page')).toHaveAttribute('data-orientation', 'landscape');
      await laid();
      const page = await pages.nth(0).boundingBox();
      expect((page?.width ?? 0) / (page?.height ?? 1)).toBeCloseTo(297 / 210, 1);
      expect((await measure()).fits).toBe(true);
      const sideways = await pdfOf('landscape-start-shrink');
      expect(sideways.width).toBeCloseTo(841.89, 0);
      expect(sideways.height).toBeCloseTo(595.28, 0);

      // At the end the properties take the last page, only the keys named, under
      // the heading given; with none they are not printed (#530).
      await restyled({
        properties: { print: { place: 'end', keys: ['status', 'prazo'], title: 'Registro' } },
      });
      await expect(end.locator('.properties-title')).toHaveText('Registro');
      await expect(end.locator('.metadata-property-value', { hasText: 'draft' })).toHaveCount(1);
      await expect(body.locator('h1')).toHaveText('On paper');
      expect(await laid()).toBe(2);
      await expect(pages.nth(1)).toContainText('draft');
      expect((await pdfOf('landscape-end-shrink')).pages).toBe(2);
      await restyled({ properties: { print: 'none' } });
      await expect(body).toHaveAttribute('data-placement', 'none');
      await expect(status).toHaveCount(0);
      expect(await laid()).toBe(1);
      // The same for everybody: what was set is what the page reads again.
      await expect(body).toHaveAttribute('data-tables', 'shrink');
      await expect(paper.locator('.print-page')).toHaveAttribute('data-orientation', 'landscape');

      // On a phone the pages keep the proportions of A4, scaled to the width of
      // the screen.
      await restyled({ orientation: 'portrait' });
      await paper.setViewportSize({ width: 390, height: 844 });
      await laid();
      const small = await pages.nth(0).boundingBox();
      expect(small?.width ?? 0).toBeLessThanOrEqual(390);
      expect((small?.height ?? 0) / (small?.width ?? 1)).toBeCloseTo(297 / 210, 1);
      await testInfo.attach('phone.png', {
        body: await paper.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });
      await paper.setViewportSize({ width: 1280, height: 720 });

      // On paper: white, nothing but the pages, a link in ink and the callout in colour.
      await paper.emulateMedia({ media: 'print' });
      const colours = await paper.evaluate(() => {
        type Style = {
          backgroundColor: string;
          color: string;
          getPropertyValue(name: string): string;
        };
        const scope = globalThis as unknown as {
          document: { querySelector(selector: string): object | null };
          getComputedStyle(element: object): Style;
        };
        const of = (selector: string) => {
          const element = scope.document.querySelector(selector);
          return element ? scope.getComputedStyle(element) : null;
        };
        return {
          body: of('body')?.backgroundColor,
          link: of('.print-preview .markdown a')?.color,
          title: of('.print-preview .callout-title')?.color,
          adjust: of('.print-preview .callout')?.getPropertyValue('print-color-adjust'),
        };
      });
      expect(colours.body).toBe('rgb(255, 255, 255)');
      expect(colours.link).toBe('rgb(14, 21, 38)');
      expect(colours.title).not.toBe('rgb(14, 21, 38)');
      expect(colours.adjust).toBe('exact');

      // And Generate PDF on the note: a tab that becomes the PDF the server
      // made, named after the note (#263, #522). A browser with a PDF viewer
      // shows it; a headless one, which has none, saves it.
      await paper.emulateMedia({ media: 'screen' });
      // One button and no menu: a folder's PDF is made in reading mode (#746).
      await expect(app.locator('.notebook-bar .is-bar')).toHaveCount(2);
      const opening = app.context().waitForEvent('page');
      await app.getByRole('link', { name: words.printNote, exact: true }).click();
      const tab = await opening;
      await expect(tab).toHaveURL(new RegExp(`/notes/${noteId}/pdf$`, 'i'));
      await expect(tab.getByRole('status')).toBeVisible();
      // While it waits, the tab marks the step the PDF is on, and the time (#538).
      await expect(tab.locator('.pdf-steps li[aria-current="step"]')).toBeVisible();
      const reached = await Promise.race([
        tab
          .waitForEvent('download', { timeout: 180_000 })
          .then((download) => download.suggestedFilename()),
        // A navigation that turns into a download is aborted: then the
        // download above answers, and this one never does.
        tab.waitForURL(/\/prints\/[^/]+\.pdf/, { timeout: 180_000 }).then(
          () => 'shown',
          () => new Promise<string>(() => undefined),
        ),
      ]);
      expect(['On paper.pdf', 'shown']).toContain(reached);
    } finally {
      await styled(DEFAULT);
    }
  });

  test('[page:/notebooks/:notebookId/notes/:noteId/print] prints a code block longer than a page whole: every line and newline on the pages, cut only between its lines, never a heading or an empty frame alone on a page, and its caption with at least three of its lines (#564)', async ({
    app,
    owner,
    notebook,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    // The contents lists the listings and the equations, as a notebook that
    // captions them would (#564); the case gives the style back as it found it.
    await owner.ok('PATCH', `${path}/style`, {
      contents: {
        headings: {},
        figures: {},
        tables: {},
        listings: {},
        equations: {},
        place: 'start',
      },
    });
    try {
      const code = [
        'def compute(n):',
        ...Array.from({ length: 70 }, (_, index) => `  line_${index + 1} = compute(${index + 1})`),
        '  return n',
      ];
      const filler = Array.from(
        { length: 6 },
        (_, index) =>
          `Paragraph ${index + 1}. ` +
          'A sentence long enough to fill most of a page before the code begins. '.repeat(8),
      ).join('\n\n');
      const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
        folderId: notebook.folderId,
        content: [
          '---',
          `name: Long code ${randomBytes(3).toString('hex')}`,
          '---',
          '',
          filler,
          '',
          '# Code',
          '',
          '```python',
          ...code,
          '```',
          '',
          'Listing: A long function that crosses a page',
          '',
          '# After',
          '',
          filler,
          '',
        ].join('\n'),
      });
      // The print page in the tab the session was given to: a tab opened
      // before any page of the site holds no session and lands on the sign-in.
      const paper = app;
      await paper.goto(notebook.page(`/notes/${noteId.toLowerCase()}/print`));
      const preview = paper.locator('.print-preview');
      await expect(preview).toHaveAttribute('data-ready', 'true');
      const pages = preview.locator('.pagedjs_page');
      for (let index = 0; index < (await pages.count()); index++) {
        await testInfo.attach(`page-${index + 1}.png`, {
          body: await pages.nth(index).screenshot({ animations: 'disabled' }),
          contentType: 'image/png',
        });
      }
      const laid = await preview.evaluate((root) => {
        type Piece = {
          textContent: string | null;
          innerText: string;
          previousElementSibling: Piece | null;
          matches(selector: string): boolean;
          querySelector(selector: string): Piece | null;
          querySelectorAll(selector: string): Iterable<Piece>;
        };
        const scope = root as unknown as Piece;
        const listing = (pre: Piece) => !pre.querySelector('.mermaid-diagram');
        const contents = [...scope.querySelectorAll('.pagedjs_page .pagedjs_page_content')];
        const text = (element: Piece) => element.innerText.trim();
        return {
          // The code as the pages hold it, piece after piece.
          code: contents
            .flatMap((content) => [...content.querySelectorAll('pre')].filter(listing))
            .map((pre) => pre.textContent ?? '')
            .join(''),
          pages: contents.map((content) => ({
            text: text(content).replace(/\s+/g, ' '),
            headings: [...content.querySelectorAll('h1, h2, h3, h4, h5, h6')].map(text).join(' '),
            emptyFrames: [...content.querySelectorAll('pre')].filter(
              (pre) => listing(pre) && !(pre.textContent ?? '').trim(),
            ).length,
            captioned: [...content.querySelectorAll('p.listing-caption')].map((caption) => {
              const item = caption.previousElementSibling;
              const pre = item?.matches('pre') ? item : item?.querySelector('pre');
              return (pre?.textContent ?? '').replace(/^\n|\n$/g, '').split('\n').length;
            }),
          })),
        };
      });
      // No line is lost, and every newline is kept.
      expect(laid.code.replace(/\n$/, '')).toBe(code.join('\n'));
      expect(laid.pages.length).toBeGreaterThan(1);
      for (const page of laid.pages) {
        // No page holds nothing, only a heading, or an empty piece of the block.
        expect(page.text).not.toBe('');
        expect(page.text).not.toBe(page.headings);
        expect(page.emptyFrames).toBe(0);
      }
      // The caption is on a page with at least three lines of its block.
      const captioned = laid.pages.flatMap((page) => page.captioned);
      expect(captioned).toHaveLength(1);
      expect(captioned[0]).toBeGreaterThanOrEqual(3);
    } finally {
      await owner.ok('PATCH', `${path}/style`, { contents: null });
    }
  });

  test("[page:/notebooks/:notebookId/notes/:noteId/print] prints a diagram as it shows, its shapes filled and its arrows tipped, and code in the app's monospace face (#584, #585)", async ({
    app,
    owner,
    notebook,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: [
        '---',
        `name: Diagram on paper ${randomBytes(3).toString('hex')}`,
        '---',
        '',
        '```mermaid',
        'graph LR',
        '  A[Write] --> B[Read]',
        '  B --> C[Print]',
        '```',
        '',
        'Figure: The flow of a note',
        '',
        '```python',
        'def total(items):',
        '    return sum(item.price for item in items)',
        '```',
        '',
      ].join('\n'),
    });
    await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}/print`));
    const preview = app.locator('.print-preview');
    await expect(preview).toHaveAttribute('data-ready', 'true');
    await testInfo.attach('page-1.png', {
      body: await preview.locator('.pagedjs_page').first().screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    const printed = await preview.evaluate(async (root) => {
      type Styled = { fill: string; fontFamily: string };
      type Piece = { getAttribute(name: string): string | null };
      const scope = root as unknown as {
        querySelectorAll(selector: string): Iterable<Piece>;
        querySelector(selector: string): Piece | null;
      };
      const view = globalThis as unknown as {
        getComputedStyle(element: Piece): Styled;
        document: { fonts: { ready: Promise<unknown>; check(font: string): boolean } };
      };
      await view.document.fonts.ready;
      const shapes = [
        ...scope.querySelectorAll(
          '.pagedjs_page svg g.node :is(rect, polygon, circle, ellipse, path)',
        ),
      ];
      const links = [...scope.querySelectorAll('.pagedjs_page svg [marker-end]')];
      // A diagram is drawn inside a pre too, and takes no code face: the block of code is the pre without one.
      const code = scope.querySelector('.pagedjs_page pre:not(:has(.mermaid-diagram)) code');
      return {
        fills: shapes.map((shape) => view.getComputedStyle(shape).fill),
        // Every arrow points at a marker the printed copy holds.
        arrows: links.map((link) => {
          const id = /url\(["']?#([^"')]+)/.exec(link.getAttribute('marker-end') ?? '')?.[1];
          return id ? scope.querySelector(`[id="${id}"]`) !== null : false;
        }),
        codeFace: code ? view.getComputedStyle(code).fontFamily : '',
        loaded: view.document.fonts.check('16px "JetBrains Mono"'),
      };
    });
    // The shapes keep the colours of the diagram: none fell back to black.
    expect(printed.fills.length).toBeGreaterThan(0);
    for (const fill of printed.fills) expect(fill).not.toBe('rgb(0, 0, 0)');
    expect(printed.arrows.length).toBeGreaterThan(0);
    expect(printed.arrows.every(Boolean)).toBe(true);
    // The code is set in the face the app serves, which the server's browser has too.
    expect(printed.codeFace).toMatch(/^"?JetBrains Mono"?,/);
    expect(printed.loaded).toBe(true);
  });

  test('[page:/notebooks/:notebookId/style] [route:PATCH /knowledge/notebooks/:v/style] sets how every note of the notebook is drawn, seen in a sample before it is saved, and the notes follow, their name above their first heading (#493, #497)', async ({
    app,
    owner,
    notebook,
    words,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const reset = { font: 'sans', headings: 'left', text: 'left', tables: 'left' };
    await owner.ok('PATCH', `${path}/style`, reset);
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: Styled ${randomBytes(3).toString('hex')}\n---\n\n# First heading\n\nA paragraph long enough to be set justified when the style says so, and to wrap.\n`,
    });
    try {
      await app.goto(notebook.page('/style'));
      const pt = words.locale === 'pt-BR';
      const text = app.getByRole('radiogroup', { name: pt ? 'Texto' : 'Text' });
      const sample = app.locator('.style-sample .markdown p').first();
      await expect(sample).toHaveCSS('text-align', 'left');
      await text
        .getByRole('radio', { name: pt ? 'Justificado' : 'Justified', exact: true })
        .click();
      await app
        .getByRole('radiogroup', { name: pt ? 'Fonte' : 'Font' })
        .getByRole('radio', { name: pt ? 'Com serifa' : 'Serif', exact: true })
        .click();
      // The sample shows the choice before anything is saved, its headings in
      // the same face as its text.
      await expect(sample).toHaveCSS('text-align', 'justify');
      await expect(sample).toHaveCSS('font-family', /Source Serif 4/);
      await expect(app.locator('.style-sample .markdown h2').first()).toHaveCSS(
        'font-family',
        /Source Serif 4/,
      );
      await testInfo.attach('style.png', {
        body: await app.screenshot({ animations: 'disabled', fullPage: true }),
        contentType: 'image/png',
      });
      await app.getByRole('button', { name: pt ? 'Salvar estilo' : 'Save style' }).click();
      await expect(app.locator('.style-status')).toHaveText(pt ? 'Estilo salvo.' : 'Style saved.');
      expect(
        (await owner.ok<{ style: { text: string; font: string } }>('GET', path)).style,
      ).toMatchObject({
        text: 'justify',
        font: 'serif',
      });

      // Every note of the notebook follows, for everybody who reads it.
      await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
      const paragraph = app.locator('article.content-pane .markdown p').first();
      await expect(paragraph).toHaveCSS('text-align', 'justify');
      await expect(paragraph).toHaveCSS('font-family', /Source Serif 4/);
      // Justified, it breaks no word with a hyphen unless the style says so (#498).
      await expect(paragraph).toHaveCSS('hyphens', 'manual');
      // The name of the note stands a step above its first heading, over a
      // short rule in ink (#497).
      const sizes = await app.locator('article.content-pane').evaluate((pane) => {
        const { getComputedStyle } = globalThis as unknown as {
          getComputedStyle(element: object, pseudo?: string): { fontSize: string; height: string };
        };
        const title = pane.querySelector('.note-title');
        const first = pane.querySelector('.markdown h1:not(.note-title)');
        const rule = title ? getComputedStyle(title, '::after') : null;
        return {
          title: title ? parseFloat(getComputedStyle(title).fontSize) : 0,
          heading: first ? parseFloat(getComputedStyle(first).fontSize) : 0,
          rule: rule?.height ?? '',
        };
      });
      expect(sizes.title).toBeGreaterThan(sizes.heading);
      expect(sizes.rule).toBe('2px');
    } finally {
      await owner.ok('PATCH', `${path}/style`, reset);
    }
  });

  test('[page:/notebooks/:notebookId/notes/:noteId/print] prints the tables of a note as appendices at its end, each on a page of its own, landscape under a portrait text (#494)', async ({
    app,
    owner,
    notebook,
    words,
  }, testInfo) => {
    test.setTimeout(240_000);
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const table = `gastos-${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/tables`, {
      name: table,
      schema: {
        type: 'object',
        properties: { item: { type: 'string' }, valor: { type: 'number' } },
      },
    });
    await owner.ok('POST', `${path}/tables/${encodeURIComponent(table)}/rows`, {
      rows: Array.from({ length: 40 }, (_, index) => ({ item: `Item ${index + 1}`, valor: index })),
    });
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content:
        '---\nname: With appendices\n---\n\nThe rows of the month.\n\n' +
        `\`\`\`table\ntable: ${table}\n\`\`\`\n\nAnd a summary:\n\n| Kind | Total |\n|---|--:|\n| Food | 10 |\n`,
    });
    const reset = { printTables: 'wrap', appendixOrientation: null, orientation: 'portrait' };
    await owner.ok('PATCH', `${path}/style`, {
      ...reset,
      properties: { print: 'none' },
      printTables: 'appendices',
      appendixOrientation: 'landscape',
    });
    try {
      await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}/print`));
      const preview = app.locator('.print-preview');
      await expect(preview).toHaveAttribute('data-ready', 'true', { timeout: 60_000 });
      const pt = words.locale === 'pt-BR';
      // In each table's place, a reference to its appendix and the page it lands on.
      const references = preview.locator('.table-reference a');
      await expect(references).toHaveCount(2);
      await expect(references.nth(0)).toContainText(
        pt ? `Ver Anexo 1 — Tabela “${table}”` : `See Appendix 1 — Table “${table}”`,
      );
      await expect(references.nth(1)).toContainText(
        pt ? 'Ver Anexo 2 — Tabela 1' : 'See Appendix 2 — Table 1',
      );
      // At the end, one appendix per table, titled, every row of the block.
      await expect(preview.locator('.table-appendix-title').first()).toContainText(
        pt ? `Anexo 1 — ${table}` : `Appendix 1 — ${table}`,
      );
      await expect(preview.getByText('Item 40', { exact: true })).toHaveCount(1);
      // The text upright and the appendices sideways, in the preview and on paper.
      const pages = preview.locator('.pagedjs_page');
      const first = await pages.first().boundingBox();
      const last = await pages.last().boundingBox();
      expect((first?.height ?? 0) > (first?.width ?? 0)).toBe(true);
      expect((last?.width ?? 0) > (last?.height ?? 0)).toBe(true);
      await app.emulateMedia({ media: 'print' });
      const bytes = await app.pdf({ preferCSSPageSize: true });
      await app.emulateMedia({ media: 'screen' });
      await testInfo.attach('appendices.pdf', { body: bytes, contentType: 'application/pdf' });
      const boxes = [
        ...bytes.toString('latin1').matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g),
      ].map((box) => Number(box[1]) > Number(box[2]));
      expect(boxes[0]).toBe(false);
      expect(boxes.at(-1)).toBe(true);
    } finally {
      await owner.ok('PATCH', `${path}/style`, {
        ...reset,
        properties: {},
      });
    }
  });

  test('[page:/notebooks/:notebookId/dashboards/print] draws a dashboard whole and still, in the light theme, for the renderer to capture (#368)', async ({
    app,
    owner,
    notebook,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const table = `leituras-${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/tables`, {
      name: table,
      schema: { type: 'object', properties: { mes: { type: 'string' }, kwh: { type: 'number' } } },
    });
    await owner.ok('POST', `${path}/tables/${encodeURIComponent(table)}/rows`, {
      rows: [
        { mes: 'agosto', kwh: 210 },
        { mes: 'setembro', kwh: 180 },
      ],
    });
    const name = `Energia ${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/dashboards`, {
      name,
      definition: {
        components: [
          { id: 'total', type: 'kpi', title: 'Total', source: { table, measure: 'sum(kwh)' } },
          {
            id: 'barras',
            type: 'bar',
            title: 'Por mês',
            source: { table, group: 'mes', measures: ['sum(kwh)'] },
          },
        ],
      },
    });
    await app.addInitScript(
      ([wanted]) => {
        localStorage.setItem(
          'memorysmith.preferences',
          JSON.stringify({ state: { theme: 'dark' }, version: 0 }),
        );
        localStorage.setItem('memorysmith.preview', JSON.stringify({ dashboard: wanted }));
      },
      [name] as const,
    );
    await app.goto(notebook.page('/dashboards/print'));
    const drawn = app.locator('.dashboard-print[data-ready="true"]');
    await expect(drawn).toBeVisible({ timeout: 30_000 });
    await expect(app.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(drawn.locator('.dash-chart svg')).toBeVisible();
    // Nothing is offered on an image.
    await expect(drawn.getByRole('button')).toHaveCount(0);
    await testInfo.attach('dashboard.png', {
      body: await drawn.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
  });

  test('[page:/notebooks/:notebookId/dashboards] draws the second batch of components, and a click on a mark filters the rest and clears (#369)', async ({
    app,
    notebook,
    owner,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const table = `tarefas-${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/tables`, {
      name: table,
      schema: {
        type: 'object',
        properties: {
          codigo: { type: 'string' },
          tarefa: { type: 'string' },
          fase: { type: 'string' },
          mes: { type: 'string', format: 'date' },
          horas: { type: 'number' },
          feito: { type: 'integer' },
        },
      },
    });
    await owner.ok('POST', `${path}/tables/${table}/rows`, {
      rows: [
        { codigo: '1', tarefa: 'Obra', fase: 'fundo', mes: '2026-09-01', horas: 10, feito: 0 },
        { codigo: '1.1', tarefa: 'Base', fase: 'fundo', mes: '2026-09-02', horas: 40, feito: 100 },
        { codigo: '1.2', tarefa: 'Teto', fase: 'topo', mes: '2026-10-02', horas: 20, feito: 50 },
        { codigo: '2', tarefa: 'Fim', fase: 'topo', mes: '2026-10-03', horas: 5, feito: 0 },
      ],
    });
    const name = `Obra ${randomBytes(3).toString('hex')}`;
    const measures = ['sum(horas)'];
    await owner.ok('POST', `${path}/dashboards`, {
      name,
      definition: {
        layout: 'two-columns',
        components: [
          {
            id: 'funil',
            type: 'funnel',
            slot: 'left',
            source: { table, group: 'fase', measures },
          },
          { id: 'total', type: 'kpi', slot: 'right', source: { table, measure: 'sum(horas)' } },
          {
            id: 'mistura',
            type: 'combo',
            slot: 'left',
            source: { table, group: 'fase', measures: ['sum(horas)', 'count()'] },
          },
          {
            id: 'cascata',
            type: 'waterfall',
            slot: 'right',
            source: { table, group: 'mes:month', measures },
            options: { total: true },
          },
          {
            id: 'pivo',
            type: 'matrix',
            slot: 'left',
            source: { table, group: 'fase', measures },
            options: { across: 'mes:month' },
          },
          {
            id: 'arvore',
            type: 'wbs',
            slot: 'right',
            source: { table },
            options: { code: 'codigo', title: 'tarefa', progress: 'feito' },
          },
        ],
      },
    });
    await app.goto(`${notebook.page('/dashboards')}?dashboard=${encodeURIComponent(name)}`);
    const total = app.locator('.dashboard-card.is-kpi .dash-kpi-value');
    await expect(total).toContainText('75');
    await expect(app.locator('.dash-wbs-row')).toHaveCount(4);
    await expect(app.locator('.dash-matrix tfoot')).toContainText('75');
    const combo = app.locator('.dashboard-card.is-combo .dash-chart');
    await expect(combo.locator('svg')).toBeVisible();
    await combo.scrollIntoViewIfNeeded();
    // A chart answers a click once it has finished rising.
    await app.waitForTimeout(1500);
    await app
      .locator('.dashboard')
      .screenshot({ animations: 'disabled', path: testInfo.outputPath('second-batch.png') });

    // The first bar of the combo is the phase `fundo`.
    const box = await combo.boundingBox();
    if (!box) throw new Error('The combo drew nothing');
    await app.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.75);
    await expect(app.locator('.dashboard-cross')).toBeVisible();
    await expect(total).toContainText('50');
    await app.waitForTimeout(1500);
    await app.locator('.dashboard').screenshot({
      animations: 'disabled',
      path: testInfo.outputPath('second-batch-filtered.png'),
    });
    await app.locator('.dashboard-cross button').click();
    await expect(total).toContainText('75');
    await expect(app.locator('.dashboard-cross')).toHaveCount(0);
  });

  test('[page:/notebooks/:notebookId/dashboards] draws the third batch of components (#370)', async ({
    app,
    notebook,
    owner,
  }, testInfo) => {
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const table = `vendas-${randomBytes(3).toString('hex')}`;
    await owner.ok('POST', `${path}/tables`, {
      name: table,
      schema: {
        type: 'object',
        properties: {
          dia: { type: 'string', format: 'date' },
          loja: { type: 'string' },
          itens: { type: 'number' },
          total: { type: 'number' },
        },
      },
    });
    await owner.ok('POST', `${path}/tables/${table}/rows`, {
      rows: [
        { dia: '2026-09-01', loja: 'Centro', itens: 10, total: 100 },
        { dia: '2026-09-15', loja: 'Sul', itens: 4, total: 60 },
        { dia: '2026-10-02', loja: 'Centro', itens: 8, total: 90 },
        { dia: '2026-10-20', loja: 'Norte', itens: 2, total: 50 },
      ],
    });
    const name = `Vendas ${randomBytes(3).toString('hex')}`;
    const sum = ['sum(total)'];
    await owner.ok('POST', `${path}/dashboards`, {
      name,
      definition: {
        layout: 'two-columns',
        components: [
          {
            id: 'areas',
            type: 'treemap',
            slot: 'left',
            source: { table, group: 'loja', measures: sum },
          },
          {
            id: 'meta',
            type: 'gauge',
            slot: 'right',
            source: { table, measure: 'sum(total)' },
            options: { goal: 400 },
          },
          {
            id: 'pontos',
            type: 'scatter',
            slot: 'left',
            source: { table },
            options: { x: 'itens', y: 'total', color: 'loja' },
          },
          {
            id: 'calor',
            type: 'heatmap',
            slot: 'right',
            source: { table, group: 'loja', measures: sum },
            options: { across: 'dia:month' },
          },
          {
            id: 'dias',
            type: 'calendar',
            slot: 'left',
            source: { table, group: 'dia:day', measures: sum },
          },
          {
            id: 'fatos',
            type: 'timeline',
            slot: 'right',
            source: { table },
            options: { date: 'dia', title: 'loja' },
          },
        ],
      },
    });
    await app.goto(`${notebook.page('/dashboards')}?dashboard=${encodeURIComponent(name)}`);
    await expect(app.locator('.dash-timeline-item')).toHaveCount(4);
    await expect(app.locator('.dashboard-card .dash-chart svg')).toHaveCount(5);
    await expect(app.locator('.dash-problem')).toHaveCount(0);
    await app.waitForTimeout(1500);
    await app
      .locator('.dashboard')
      .screenshot({ animations: 'disabled', path: testInfo.outputPath('third-batch.png') });
  });

  test('[page:/notebooks/:notebookId/preview] draws a draft, or a part of it, at the reading width in the light theme, for the renderer to capture (#260)', async ({
    app,
    notebook,
  }, testInfo) => {
    // What the renderer of the server leaves in the storage before it opens
    // the page: a draft, the folder it would be written in, and a part. The
    // reader chose the dark theme, which an image for an agent never wears.
    const draft =
      '---\nname: Plan limits\nstatus: draft\n---\n\nWhat each plan holds.\n\n## Limits\n\n' +
      '> [!warning] Limits\n> | Plan | Notes |\n> | --- | --- |\n> | Free | 100 |\n\n' +
      '## Elsewhere\n\nNot part of the limits.\n';
    const ask = async (part: string | null) => {
      await app.addInitScript(
        ([content, folderId, wanted]) => {
          localStorage.setItem(
            'memorysmith.preferences',
            JSON.stringify({ state: { theme: 'dark' }, version: 0 }),
          );
          localStorage.setItem(
            'memorysmith.preview',
            JSON.stringify({ noteId: null, content, folderId, part: wanted }),
          );
        },
        [draft, notebook.folderId, part] as const,
      );
      await app.goto(notebook.page('/preview'));
    };

    await ask(null);
    const drawn = app.locator('.note-preview[data-ready="true"]');
    await expect(drawn).toBeVisible({ timeout: 30_000 });
    await expect(app.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(drawn.locator('h1')).toHaveText('Plan limits');
    await expect(drawn.locator('.callout table')).toBeVisible();
    // Exactly the reading width, from the top left of the page, which is the
    // rectangle the renderer cuts the image from.
    const box = await drawn.boundingBox();
    expect(box).toMatchObject({ x: 0, y: 0, width: 760 });
    await testInfo.attach('draft.png', {
      body: await drawn.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    await ask('#Limits');
    await expect(drawn).toBeVisible({ timeout: 30_000 });
    await expect(drawn.locator('.callout table')).toBeVisible();
    await expect(drawn.locator('h1')).toHaveCount(0);
    await expect(drawn).not.toContainText('Not part of the limits');
    await testInfo.attach('part.png', {
      body: await drawn.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    // A part the draft does not hold is said on the element the renderer reads.
    await ask('#Nowhere');
    await expect(app.locator('.note-preview[data-failure="PART_NOT_FOUND"]')).toBeVisible();
  });

  test('[page:/notebooks/:notebookId/notes/:noteId] draws the rules of a table inside a callout in the colour of the callout (#259)', async ({
    app,
    owner,
    notebook,
  }) => {
    const { noteId } = await owner.ok<{ noteId: string }>(
      'POST',
      `/knowledge/notebooks/${notebook.notebookId}/notes`,
      {
        folderId: notebook.folderId,
        content:
          '---\nname: Limits\n---\n\n> [!warning] Limits\n> | Plan | Notes |\n> | --- | --- |\n> | Free | 100 |\n\n| Plan | Notes |\n| --- | --- |\n| Free | 100 |\n',
      },
    );
    await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
    const inside = app.locator('.callout td').first();
    const outside = app.locator('.markdown > table td').first();
    await expect(inside).toBeVisible();
    // The tint of a warning, at the alpha its rules are drawn with; a table
    // outside a callout keeps the neutral border.
    await expect(inside).toHaveCSS('border-top-color', 'rgba(158, 71, 0, 0.35)');
    await expect(outside).toHaveCSS('border-top-color', 'rgb(220, 224, 218)');
  });

  test('renames a note from the editor, and the tree follows without a reload', async ({
    app,
    notebook,
    state,
    words,
  }) => {
    /**
     * Its own note, never the one of the fixture: renaming a note other cases
     * of this run read by name would break them, and a case that depends on
     * the order it runs in is not a case.
     */
    const api = new Api(state.surfaces.api, await apiToken(state, state.accounts.owner));
    const before = `Before ${Date.now()}`;
    const after = `After ${Date.now()}`;
    const made = await api.ok<{ noteId: string }>(
      'POST',
      `/knowledge/notebooks/${notebook.notebookId}/notes`,
      {
        folderId: notebook.folderId,
        content: `---
name: ${before}
---

A note to rename.
`,
      },
    );

    await app.goto(`${state.surfaces.site}/notebooks/${notebook.notebookId}/notes/${made.noteId}`);
    await expect(app.locator('.tree-note', { hasText: before })).toBeVisible();

    // The name is the title field of the editor's frontmatter form (#300).
    await app.getByRole('button', { name: words.editNote, exact: true }).click();
    const title = app.getByRole('textbox', { name: words.noteTitle, exact: true });
    await title.fill(after);
    await title.press('Tab');

    // The save that renamed it says so once it landed, and offers the old
    // name as an alias, so the links to it keep arriving (RN-KNW-052).
    const save = app.locator('.edit-save');
    await expect(save).toHaveAttribute('data-save', 'alert', { timeout: 15_000 });
    const notice = app.getByRole('dialog', { name: words.renamedTitle });
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: words.keepAlias.replace('{name}', before) }).click();
    await expect(save).toHaveAttribute('data-save', 'saved', { timeout: 15_000 });
    const kept = await api.ok<{ content: string }>(
      'GET',
      `/knowledge/notebooks/${notebook.notebookId}/notes/${made.noteId}`,
    );
    expect(kept.content).toContain(`name: ${after}`);
    expect(kept.content).toContain(before);
    await app.getByRole('button', { name: words.readNote, exact: true }).click();

    /**
     * No reload anywhere in this case (#170). The structure draws the tree and
     * is also what every `[[…]]` resolves against, so a rename that does not
     * reach it leaves the whole notebook painting by the old name.
     */
    await expect(app.locator('article.content-pane .note-title')).toHaveText(after);
    // The corner of the note stands above its name, never under its properties.
    await expect(app.locator('article.content-pane > .markdown > :first-child')).toHaveClass(
      /note-corner/,
    );
    await expect(app.locator('article.content-pane .note-corner + .note-title')).toHaveText(after);
    // What the note lays out of the flow hangs from the note, never from the
    // page, where it stretched the page under the pane into a second scrollbar.
    expect(
      await app.locator('article.content-pane > .markdown > p.visually-hidden').evaluate((hidden) =>
        (
          hidden as unknown as {
            offsetParent: { classList: { contains(name: string): boolean } } | null;
          }
        ).offsetParent?.classList.contains('markdown'),
      ),
    ).toBe(true);
    await expect(app.locator('.tree-note', { hasText: after })).toBeVisible();
    await expect(app.locator('.tree-note', { hasText: before })).toHaveCount(0);
  });

  test('[page:/notebooks/:notebookId/notes/:noteId] offers no Move, and a note moved through the connector keeps its history (#496)', async ({
    app,
    owner,
    notebook,
    words,
  }) => {
    // Its own note, written twice, so the history has something to keep.
    const path = `/knowledge/notebooks/${notebook.notebookId}`;
    const name = `Draft ${randomBytes(3).toString('hex')}`;
    const { noteId } = await owner.ok<{ noteId: string }>('POST', `${path}/notes`, {
      folderId: notebook.folderId,
      content: `---\nname: ${name}\n---\n\nFirst take.\n`,
    });
    const read = await owner.ok<{ revision: { versionId: string } }>(
      'GET',
      `${path}/notes/${noteId}`,
    );
    await owner.ok('PUT', `${path}/notes/${noteId}`, {
      content: `---\nname: ${name}\n---\n\nSecond take.\n`,
      baseRevision: read.revision.versionId,
    });

    // The bar reads and prints; moving is asked of the agent, for the owner too.
    await app.goto(notebook.page(`/notes/${noteId.toLowerCase()}`));
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText('Findings');
    await expect(app.getByRole('button', { name: words.historyButton, exact: true })).toBeVisible();
    await expect(app.getByRole('button', { name: 'Move', exact: true })).toHaveCount(0);
    await expect(app.getByRole('button', { name: 'Mover', exact: true })).toHaveCount(0);

    // Moved the way the connector moves it, the same note in its new folder.
    const concepts = await owner.ok<{ folders: { folderId: string; name: string }[] }>('GET', path);
    const toFolderId = concepts.folders.find((folder) => folder.name === 'Concepts')!.folderId;
    await owner.ok('POST', `${path}/notes/${noteId}/move`, { toFolderId, afterNoteId: null });
    await app.reload();
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText('Concepts');
    await expect(app.getByText('Second take.')).toBeVisible();

    // And its history goes with it: both writes, and the move.
    await app.getByRole('button', { name: words.historyButton, exact: true }).click();
    const history = app.getByRole('dialog', { name: words.historyHeading });
    await expect(history.getByText(words.historyMoved, { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(history.locator('.history-list li')).toHaveCount(3);
    await app.keyboard.press('Escape');

    // A folder's page offers no Delete either (#496).
    await app.goto(notebook.page(`/folders/${toFolderId.toLowerCase()}`));
    await expect(app.locator('.notebook-breadcrumb .crumb.is-last')).toHaveText('Concepts');
    // Its bar holds reading mode (#745) and Edit: the folder is deleted by asking the agent.
    await expect(app.locator('.notebook-bar .button.is-bar')).toHaveCount(2);
    await expect(app.locator('.notebook-bar a.is-bar[href$="/read"]')).toBeVisible();
    await expect(app.getByRole('button', { name: words.folderEdit, exact: true })).toBeVisible();
  });

  test('[page:/notebooks/:notebookId/links/:target] keeps a link to a name nobody carries, and follows one that resolves', async ({
    app,
    notebook,
    owner,
    words,
  }) => {
    await app.goto(notebook.page(`/links/${encodeURIComponent('Nowhere yet')}`));
    await expect(app.getByRole('heading', { level: 1, name: 'Nowhere yet' })).toBeVisible();
    await expect(app.getByText(words.pending('Nowhere yet'), { exact: false })).toBeVisible();

    await eventually(
      'the name Checklist resolved',
      () =>
        owner.ok<{ kind: string }>(
          'GET',
          `/discovery/notebooks/${notebook.notebookId}/links/Checklist`,
        ),
      (answer) => answer.kind === 'note',
    );
    await app.goto(notebook.page('/links/Checklist'));
    await expect(app).toHaveURL(notebook.page(`/notes/${notebook.noteId.toLowerCase()}`));

    // On the note itself the pending link is drawn pending and can still be
    // clicked: the choice opens over the page and says nobody carries the name
    // yet (RN-DSC-060, #138, #144).
    const pending = app.locator('a.wikilink-pending', { hasText: 'Nowhere yet' });
    await expect(pending).toHaveAttribute('aria-haspopup', 'dialog');
    await pending.click();
    await expect(
      app.getByRole('dialog').getByText(words.pending('Nowhere yet'), { exact: false }),
    ).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(app.getByRole('dialog')).toHaveCount(0);
  });

  /**
   * #144: the choice was a menu positioned inside whatever held the link, and
   * a table of a note scrolls on its own, so a link written in a table cell
   * opened its menu inside the scroll box of the table — clipped by it, with a
   * scrollbar of its own.
   */
  test('[page:/notebooks/:notebookId/notes/:noteId] opens the choice of a link written in a table over the page, and at phone width as a sheet', async ({
    app,
    notebook,
    owner,
    words,
  }) => {
    // The two notes named Facet reach the graph a moment after they are
    // written (ADR-006): the choice is opened once the name resolves to both,
    // or it says, rightly, that no note carries the name yet (#691).
    await eventually(
      'the name Facet resolved to its two notes',
      () =>
        owner.ok<{ kind: string; notes: { noteId: string }[] }>(
          'GET',
          `/discovery/notebooks/${notebook.notebookId}/links/Facet`,
        ),
      (answer) => answer.kind === 'note' && answer.notes.length === 2,
    );
    await app.goto(notebook.page(`/notes/${notebook.tableNoteId.toLowerCase()}`));
    const link = app.locator('table a.wikilink', { hasText: 'Facet' });
    await link.click();

    const dialog = app.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toBeInViewport();
    await expect(dialog.getByRole('heading', { name: words.linkToSeveral })).toBeVisible();

    // Above the table and not inside it: the top layer is what no ancestor
    // clips, so the choice is wider than the cell that held the link.
    const table = await app.locator('table').boundingBox();
    const card = await app.locator('.link-choice-card').boundingBox();
    expect(card?.width ?? 0).toBeGreaterThan(280);
    expect((card?.height ?? 0) + (card?.y ?? 0)).toBeGreaterThan(table?.y ?? 0);

    // Each option is a folder trail, because both notes carry the same name.
    const options = app.locator('.link-choice-option');
    await expect(options).toHaveCount(2);
    await expect(options.first()).toContainText('Findings');

    // Esc closes it and the focus goes back to the link.
    await app.keyboard.press('Escape');
    await expect(app.getByRole('dialog')).toHaveCount(0);
    await expect(link).toBeFocused();

    // At phone width it rises from the bottom, with comfortable targets.
    await app.setViewportSize({ width: 390, height: 780 });
    await link.click();
    const sheet = await app.locator('.link-choice-card').boundingBox();
    expect(Math.round((sheet?.y ?? 0) + (sheet?.height ?? 0))).toBeGreaterThanOrEqual(770);
    const option = await app.locator('.link-choice-option').first().boundingBox();
    expect(option?.height ?? 0).toBeGreaterThanOrEqual(44);

    // And choosing one opens that note.
    await app.locator('.link-choice-option').first().click();
    await expect(app).toHaveURL(notebook.page(`/notes/${notebook.facetNoteIds[0].toLowerCase()}`));
  });

  /**
   * On a phone nothing moves the note but a scroll up or down (#238). Safari
   * enlarges the page when a field under 16 px takes the focus, and the page
   * left enlarged panned in every direction with its bar; a block wider than
   * the column would have done the same without any zoom.
   */
  test('[page:/notebooks/:notebookId/notes/:noteId] at phone width sets every field at 16 px, never scrolls the note sideways, and reaches the notebook from the ☰ (#419)', async ({
    app,
    notebook,
    state,
  }, testInfo) => {
    await app.setViewportSize({ width: 390, height: 780 });
    await app.goto(notebook.page(`/notes/${notebook.tableNoteId.toLowerCase()}`));
    await expect(app.locator('table a.wikilink', { hasText: 'Facet' })).toBeVisible();

    // Measured with the overflow counted, hidden or not, and before the menu
    // opens: whatever is wider than the column shows up here instead of being
    // guessed.
    const main = await app
      .locator('.app-main')
      .evaluate((row) => ({ scroll: row.scrollWidth, client: row.clientWidth }));
    expect(main.scroll).toBeLessThanOrEqual(main.client);

    // One row of header, no sidebar, no sheet at the foot: the ☰ opens the
    // menu from the top, with the search first, where the zoom was seen.
    await expect(app.locator('.app-menu-row')).toHaveCount(0);
    await expect(app.locator('aside#notebook-sidebar')).toHaveCount(0);
    await app.locator('button.mobile-menu-trigger').click();
    const menu = app.locator('#mobile-menu');
    await expect(menu).toBeVisible();
    const search = menu.locator('.global-search input[type="search"]');
    await expect(search).toBeVisible();
    await expect(search).toHaveCSS('font-size', '16px');

    // Then the menu of the product, and the notebook in groups, its tree last.
    // Community is an entry only where the environment keeps one (RN-PRT-097).
    await expect(menu.locator('nav.top-menu .top-menu-item')).toHaveCount(state.community ? 7 : 6);
    await expect(menu.locator('.mobile-menu-group .sidebar-notebook')).toBeVisible();
    for (const path of ['/attachments', '/tables', '/dashboards', '/graph']) {
      await expect(menu.locator(`.mobile-menu-group a[href$="${path}"]`)).toBeVisible();
    }
    await expect(menu.locator('.mobile-menu-group ul.tree-root')).toBeVisible();
    await testInfo.attach('phone-menu.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    // A page chosen closes it.
    await menu.locator('.mobile-menu-group a[href$="/dashboards"]').click();
    await expect(app).toHaveURL(notebook.page('/dashboards'));
    await expect(menu).toBeHidden();
  });

  test('[page:/notebooks/:notebookId/*] answers an address no page names inside a notebook with not found', async ({
    app,
    notebook,
    words,
  }) => {
    await app.goto(notebook.page('/nowhere'));

    await expect(app.getByText(words.notFound, { exact: true })).toBeVisible();
    await expect(app.locator('aside#notebook-sidebar')).toBeVisible();
  });

  test('shows nothing at the address of a notebook of another subscription', async ({
    app,
    state,
    words,
  }) => {
    const other = new Api(state.surfaces.api, await apiToken(state, state.accounts.other));
    const { notebookId } = await other.ok<{ notebookId: string }>('POST', '/knowledge/notebooks', {
      name: `Foreign ${Date.now().toString(36)}`,
      description: 'A notebook of another subscription.',
    });

    await app.goto(`${state.surfaces.site}/notebooks/${notebookId.toLowerCase()}`);
    await expect(app.getByText(words.notFound, { exact: true })).toBeVisible();
    await expect(app.locator('aside#notebook-sidebar')).toHaveCount(0);
  });
});

/**
 * The case that would have caught #142: a `.notebook` had never been imported
 * through the interface, because the browser asks the content bucket whether it
 * may upload and the bucket answered no. Everything else in the suite uploads
 * from Node, where nobody asks.
 *
 * It is also the whole of the import dialog (#143, #160): the document is read
 * in the browser before a byte is uploaded, the name comes from the document
 * and is checked as it is typed, what is imported may be chosen, and the job
 * that follows is watched in Transfers like every other one.
 */
/**
 * Brings the row of a transfer into sight and answers it. Transfers pages ten
 * rows at a time (#449), and the cases of a run share one subscription, so a
 * row may be on a later page, or move to one while the list refreshes: this
 * pages forward until it shows, and starts again from the first page.
 */
async function showTransferRow(app: Page, text: string, timeout = 120_000): Promise<Locator> {
  const row = app.locator('.transfers-row', { hasText: text });
  await expect
    .poll(
      async () => {
        if ((await row.count()) > 0) return true;
        const next = app.locator('.transfers-page .tables-grid-pages button').last();
        if ((await next.count()) > 0 && (await next.isEnabled())) {
          await next.click();
        } else {
          await app.reload();
        }
        return false;
      },
      { timeout, intervals: [500, 1000, 2000] },
    )
    .toBe(true);
  return row;
}

/**
 * Starts an export of one notebook, from wherever the page is (#151).
 *
 * Transfers is on every screen and is where a transfer is followed: it is
 * where one is started, so this opens it, asks for a new export, names the
 * notebook and confirms. The panel closes as the dialog opens, which is why
 * everything after the first click is scoped to the dialog (#160).
 */
async function startExport(
  app: Page,
  words: {
    transfers: string;
    newExport: string;
    notebookField: string;
    chooseNotebook: string;
    selectChosen: string;
    startExport: string;
  },
  notebookName: string,
): Promise<void> {
  // Transfers, in the menu, is where an export starts (#418).
  await app.goto(new URL('/transfers', app.url()).href);
  // Exact: the button says one word, which other names on the page start with (#433).
  await app
    .locator('.transfers-start')
    .getByRole('button', { name: words.newExport, exact: true })
    .click();
  // The notebook is a field, as the model of New notebook is: Choose notebook
  // opens the picker, where it is found by typing its name, marked with a
  // click and returned with Select (#432, #444). Scoped to the dialog and
  // exact: `Notebook` is the start of several accessible names behind it.
  const dialog = app.locator('.transfer-dialog');
  await dialog.getByRole('button', { name: words.chooseNotebook, exact: true }).click();
  await dialog.getByRole('combobox', { name: words.notebookField, exact: true }).fill(notebookName);
  await dialog.locator('.search-picker-row', { hasText: notebookName }).first().click();
  await dialog.getByRole('button', { name: words.selectChosen, exact: true }).click();
  await expect(dialog.locator('.export-chosen strong')).toHaveText(notebookName);
  // Every tab of the chooser is in sight inside the dialog, by its short name (#452).
  const tabs = dialog.locator('.chooser-tabs [role="tab"]');
  await expect(tabs.last()).toBeVisible();
  const strip = await dialog.locator('.chooser-tabs').boundingBox();
  const last = await tabs.last().boundingBox();
  expect((last?.x ?? 0) + (last?.width ?? 0)).toBeLessThanOrEqual(
    (strip?.x ?? 0) + (strip?.width ?? 0) + 1,
  );
  // Inside the dialog and exact: `Export` is also the start of the button that
  // opened it.
  await app
    .locator('.transfer-dialog')
    .getByRole('button', { name: words.startExport, exact: true })
    .click();
  /**
   * The dialog closes when the job has been ACCEPTED, and not when the button
   * is pressed. Leaving the page before that aborts the request that starts
   * the export, and nothing is ever exported (#160).
   */
  await expect(app.locator('.transfer-dialog')).toHaveCount(0);
}

/**
 * Saves the archive of the one export of this person, from Transfers.
 *
 * Nothing downloads by itself any more: an export used to save itself the
 * moment it was ready, wherever the person had moved to, which was one way too
 * many beside the two buttons that ask for it (#160).
 */
async function saveTheExport(
  app: Page,
  words: { download: string },
  site: string,
  notebookName: string,
  to: string,
): Promise<void> {
  await app.goto(`${site}/transfers`);
  // The row of THIS notebook, because Transfers holds every transfer of the
  // subscription and the newest is as likely to be an import of another case.
  const download = (await showTransferRow(app, notebookName))
    .getByRole('button', { name: words.download, exact: true })
    .first();
  await expect(download).toBeVisible({ timeout: 120_000 });
  const downloading = app.waitForEvent('download');
  await download.click();
  await (await downloading).saveAs(to);
}

test.describe('a notebook out and back in, through the browser', () => {
  test('[page:/transfers] reads the file, refuses the name it came with, and imports the structure alone', async ({
    app,
    notebook,
    state,
    words,
  }) => {
    await app.goto(notebook.page());

    /**
     * An export is started from Transfers, from wherever the person is: it
     * used to be a button inside the notebook, which meant navigating to the
     * notebook to export it (#151).
     */
    await startExport(app, words, notebook.name);
    const archive = join(tmpdir(), `${notebook.name}.notebook`);
    await saveTheExport(app, words, state.surfaces.site, notebook.name, archive);

    /**
     * And an import is asked for in the same dialog, from the same place: it
     * used to be a page of its own, so the two halves of one job were asked
     * for in two shapes (#160).
     */
    // The button of the page, not the Import of a kept export's row (#433).
    await app
      .locator('.transfers-start')
      .getByRole('button', { name: words.importNotebook, exact: true })
      .click();
    const dialog = app.locator('.transfer-dialog');
    const choosing = app.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: words.chooseFile }).click();
    await (await choosing).setFiles(archive);

    /**
     * The name comes from the DOCUMENT and not from the file, and this document
     * came home to the subscription it left: the page says so before anything
     * is uploaded, which is what a person used to find out as raw text on a
     * button (RN-KNW-032).
     */
    const name = dialog.getByLabel(words.notebookName);
    await expect(name).toHaveValue(notebook.name);
    await expect(
      dialog.getByRole('button', { name: words.importAction, exact: true }),
    ).toBeDisabled();

    /**
     * And it says so where a refusal is said, and nowhere else: in the foot,
     * in one line that counts and does not grow, which the field points at;
     * and in the tab of the inconsistencies, in full with the way out. Never a
     * line under the field or in the body of the dialog (#161).
     */
    await expect(name).toHaveAttribute('aria-describedby', 'transfer-refusal');
    await expect(dialog.locator('.field-hint.is-wrong, p.status')).toHaveCount(0);
    await expect(dialog.locator('#transfer-refusal')).toContainText(words.inconsistency);
    await dialog.getByRole('tab', { name: new RegExp(words.tabConflicts) }).click();
    await expect(dialog.getByRole('tab', { name: new RegExp(words.tabConflicts) })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(dialog.getByText(words.nameTakenTitle, { exact: false })).toBeVisible();

    /**
     * The strip of tabs never draws a vertical scrollbar beside the tabs
     * (#161). It scrolls sideways on a narrow screen now (#201), which is
     * safe only because nothing of a tab sticks out of its row any more: the
     * rule under the open tab is drawn inside it. So what is asserted is that
     * the strip has nothing to scroll vertically.
     */
    const strip = dialog.locator('.chooser-tabs');
    const vertical = await strip.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(vertical).toBeLessThanOrEqual(0);

    const free = `${notebook.name} again`;
    await name.fill(free);
    await expect(dialog.locator('#transfer-refusal')).toHaveCount(0);

    /**
     * The design of the notebook and not one note of it (RN-PRT-017).
     *
     * The chooser asks the SCOPE before the items (#161): five species, each
     * saying whether it travels. So the design alone is one box — the notes
     * let go — where it used to be a loop unticking every row of a tab, and
     * the tab of the notes closes with them, because there is nothing left in
     * it to choose.
     */
    await dialog.getByRole('radio', { name: words.partOfIt, exact: true }).check();
    await dialog.getByRole('checkbox', { name: words.tabNotes, exact: true }).uncheck();
    await expect(dialog.getByRole('tab', { name: words.tabNotes, exact: true })).toBeDisabled();
    // The summary names what goes and leaves out what does not: a species
    // nobody chose is not written as a zero (#205).
    const summary = dialog.locator('.transfer-summary');
    await expect(summary).toContainText(words.willCreateFolders);
    await expect(summary).not.toContainText(words.willCreateNotes);

    /**
     * Starting it closes the dialog: the decision is over and the job is
     * followed where every transfer is, which is the row that ends in the
     * notebook it wrote (#160).
     */
    await dialog.getByRole('button', { name: words.importAction, exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // The row of THIS import: Transfers holds every transfer of the
    // subscription, and several of them ended in a notebook of their own.
    const imported = (await showTransferRow(app, free)).getByRole('link', {
      name: words.openImported,
    });
    await expect(imported).toBeVisible({ timeout: 120_000 });
    await imported.click();

    await expect(app.locator('.notebook-breadcrumb .crumb.is-notebook')).toHaveText(free);
    // Structure only: the folders arrived and the notes did not.
    await app.goto(app.url().replace(/\/?$/, '/folders'));
    const findings = app.locator('a.folder-row', { hasText: 'Findings' });
    await expect(findings).toBeVisible();
    await findings.click();
    await expect(app.locator('a.note-row')).toHaveCount(0);

    /**
     * And its row leaves Transfers when it is asked to, with its record alone:
     * the notebook it created stays (#221, RN-PRT-026).
     */
    await app.goto(`${state.surfaces.site}/transfers`);
    const row = await showTransferRow(app, free);
    await row.getByRole('button', { name: words.deleteSlot, exact: true }).click();
    await row.getByRole('button', { name: words.deleteForGood, exact: true }).click();
    await expect(row).toHaveCount(0);
    await app.goto(`${state.surfaces.site}/notebooks`);
    await expect(app.locator('article.notebook-card', { hasText: free })).toBeVisible();
  });
});

/**
 * Transfers: where an export is followed and kept (#145, RN-PRT-019,
 * RN-PRT-020). An export used to be a link of fifteen minutes that nothing
 * listed, and the bucket threw the file away the next day.
 */
test.describe('the transfers of a person', () => {
  test('ends a page that scrolls with its padding below the last line (#209)', async ({
    app,
    state,
  }) => {
    // Short enough that the list of transfers scrolls.
    await app.setViewportSize({ width: 1280, height: 480 });
    await app.goto(`${state.surfaces.site}/transfers`);
    await expect(app.locator('.transfers-page h1')).toBeVisible();

    const gap = await app.evaluate(() => {
      const page = globalThis as unknown as {
        document: {
          querySelector: (selector: string) => {
            scrollTop: number;
            scrollHeight: number;
            lastElementChild: { getBoundingClientRect: () => { bottom: number } } | null;
            firstElementChild: {
              lastElementChild: { getBoundingClientRect: () => { bottom: number } } | null;
            } | null;
            getBoundingClientRect: () => { bottom: number };
          } | null;
        };
      };
      const main = page.document.querySelector('.app-main');
      if (!main) return -1;
      main.scrollTop = main.scrollHeight;
      const last = main.firstElementChild?.lastElementChild;
      if (!last) return -1;
      return main.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom;
    });
    expect(gap, 'room between the last line and the foot of the window').toBeGreaterThanOrEqual(24);
  });

  test('says Export and Import side by side, on a computer and on a phone (#433)', async ({
    app,
    state,
    words,
  }, testInfo) => {
    await app.goto(`${state.surfaces.site}/transfers`);
    const start = app.locator('.transfers-start');
    // Measured again until the page has laid itself out for the width it was
    // given, which it does a moment after the resize (#670); buttons that
    // really stack still fail once the wait is over.
    const sideBySide = () =>
      expect(async () => {
        const [exporting, importing] = await Promise.all([
          start.getByRole('button', { name: words.newExport, exact: true }).boundingBox(),
          start.getByRole('button', { name: words.importNotebook, exact: true }).boundingBox(),
        ]);
        expect(exporting && importing).toBeTruthy();
        // One row: the two buttons start at the same height, one after the other.
        expect(Math.abs((exporting?.y ?? 0) - (importing?.y ?? -100))).toBeLessThan(2);
        expect((exporting?.x ?? 0) + (exporting?.width ?? 0)).toBeLessThanOrEqual(
          importing?.x ?? 0,
        );
      }).toPass({ intervals: [150], timeout: 5_000 });
    await expect(start).toBeVisible();
    await sideBySide();
    await testInfo.attach('transfers-buttons.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await app.setViewportSize({ width: 390, height: 844 });
    await sideBySide();
    // Each half of the row on a phone, not the width of its word: measured
    // against the screen, since the row itself could shrink to its buttons.
    const half = await start
      .getByRole('button', { name: words.newExport, exact: true })
      .boundingBox();
    expect(half?.width ?? 0).toBeGreaterThan((390 - 2 * 16) / 2 - 12);
    await testInfo.attach('transfers-buttons-phone.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
  });

  test('[page:/transfers] says what the page is for behind the `?` of its heading, and under the title only what the kept exports take of the plan, on a computer and on a phone (#435)', async ({
    app,
    state,
    words,
  }, testInfo) => {
    const open = async () => {
      await app.goto(`${state.surfaces.site}/transfers`);
      await expect(app.getByRole('heading', { level: 1, name: words.transfers })).toBeVisible();
      // Under the title, the space of the plan alone: no sentence of what the page is for.
      const kept = app.locator('.page-heading-line .transfers-kept');
      await expect(kept).toContainText(words.ofYourPlan);
      await expect(kept).not.toContainText(words.transfersHelp);
      await expect(app.locator('.shelf-help-box')).toHaveCount(0);
      await app.locator('.page-heading button.shelf-help').click();
      await expect(app.locator('.shelf-help-box')).toContainText(words.transfersHelp);
    };
    await open();
    await testInfo.attach('transfers-help.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await app.setViewportSize({ width: 390, height: 844 });
    await open();
    await testInfo.attach('transfers-help-phone.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
  });

  test('opens the bell inside a phone screen (#195, #418)', async ({ app, state }) => {
    await app.setViewportSize({ width: 320, height: 640 });
    await app.goto(`${state.surfaces.site}/`);
    // The brand is the symbol and the name, on a phone too, and leads Home (#426).
    await expect(app.locator('.app-header .brand-word')).toBeVisible();
    await expect(app.locator('.app-header a.brand')).toHaveAttribute('href', '/');
    await app.locator('button.notifications-trigger').click();

    const panel = app.locator('.notifications-panel');
    await expect(panel).toBeVisible();
    // It drops from under the header, as the ☰ does, and never rises as a sheet
    // (#422). It drops in from 12px above, so its place is read once it landed.
    const header = await app.locator('.app-header').boundingBox();
    await expect
      .poll(async () => (await panel.boundingBox())?.y ?? -1, {
        message: 'the panel starts under the header',
      })
      .toBeGreaterThanOrEqual((header?.y ?? 0) + (header?.height ?? 0) - 1);
    const box = await panel.boundingBox();
    expect(box, 'the panel has a box').not.toBeNull();
    expect(box!.x, 'the panel starts on the screen').toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, 'and ends on it').toBeLessThanOrEqual(320);
    await expect(app.locator('.sheet')).toHaveCount(0);
  });

  test('[page:/transfers] exports a notebook from its page, keeps it, downloads it again and deletes it', async ({
    app,
    notebook,
    owner,
    state,
    words,
  }, testInfo) => {
    await app.goto(notebook.page());

    await startExport(app, words, notebook.name);

    await app.goto(`${state.surfaces.site}/transfers`);
    await expect(app.getByRole('heading', { level: 1, name: words.transfers })).toBeVisible();
    const row = await showTransferRow(app, notebook.name);
    await expect(row).toBeVisible();

    /**
     * Downloaded from a link minted at this moment, and only when it is asked
     * for: nothing saves itself any more (#160). The export is kept until it
     * is deleted, and it counts towards the space of the plan.
     */
    await expect(app.locator('.transfers-kept')).toContainText(words.ofYourPlan);

    /**
     * What is shown is chosen in a TAB STRIP and no longer in three chips: one
     * of three, one at a time, switching the list below it, which is what a
     * tab is — and a chip is a label (#157, #161). The export just made is an
     * export, so it survives that filter and would not survive the other.
     */
    await app.getByRole('tab', { name: new RegExp(`^${words.filterExports}`) }).click();
    await showTransferRow(app, notebook.name);
    await app.getByRole('tab', { name: new RegExp(`^${words.filterImports}`) }).click();
    await expect(app.locator('.transfers-row', { hasText: notebook.name })).toHaveCount(0);
    await app.getByRole('tab', { name: new RegExp(`^${words.filterAll}`) }).click();
    await showTransferRow(app, notebook.name);

    const download = row.getByRole('button', { name: words.download, exact: true });
    await expect(download).toBeVisible({ timeout: 120_000 });

    // The bell says the export finished, and once marked as read the notice
    // leaves (#450, #451).
    const bell = app.locator('button.notifications-trigger');
    const ended = app.locator('.notifications-panel .transfer-notice[data-state="ready"]', {
      hasText: notebook.name,
    });
    await bell.click();
    await expect(ended).toBeVisible({ timeout: 30_000 });
    await testInfo.attach('bell-ended.png', {
      body: await app.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    // It only tells (#451): no action of its own, and it stays across closing
    // the panel until it is marked as read.
    await expect(ended.getByRole('link')).toHaveCount(0);
    await bell.click();
    await bell.click();
    await expect(ended).toBeVisible();
    await ended.getByRole('button', { name: words.markRead }).click();
    await expect(ended).toHaveCount(0);
    // Read on the account, so gone on every device (#454).
    await expect
      .poll(async () => {
        const answer = await owner.ok<{
          transfers: Array<{ notebookName: string; kind: string; noticeRead: boolean }>;
        }>('GET', '/portability/transfers');
        return answer.transfers.find(
          (each) => each.kind === 'export' && each.notebookName === notebook.name,
        )?.noticeRead;
      })
      .toBe(true);
    await bell.click();
    const downloading = app.waitForEvent('download');
    await download.click();
    expect(await (await downloading).suggestedFilename()).toContain('.notebook');

    // Deleting asks on the page, saying that the notebook is not touched.
    await row.getByRole('button', { name: words.deleteSlot, exact: true }).click();
    await expect(row.getByText(words.deleteUntouched, { exact: false })).toBeVisible();
    await row.getByRole('button', { name: words.deleteSlotForGood }).click();
    await expect(app.locator('.transfers-row', { hasText: notebook.name })).toHaveCount(0);
  });
});
