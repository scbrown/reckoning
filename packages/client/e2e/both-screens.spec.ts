import { join } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { API, OwnServer, beginAdventure } from './own-server';

/** Set to a folder to keep pictures of both screens. */
const PICTURES = process.env.BOTH_SCREENS_PICTURES;
const SIZES = [[1024, 768], [1280, 720], [1920, 1080]] as const;

const server = new OwnServer();
test.beforeAll(() => server.start());
test.afterAll(() => server.remove());

async function picture(page: Page, name: string): Promise<void> {
  if (PICTURES) await page.screenshot({ path: join(PICTURES, `${name}.png`) });
}

async function post<T>(path: string, body: object): Promise<T> {
  const answer = await fetch(`${API}/api/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  expect(answer.ok, path).toBe(true);
  return await answer.json() as T;
}

const story = (page: Page) => page.locator('#dm-narrator-output .entry-content');
const editor = (page: Page) => page.locator('.dm-editor-textarea');
const table = (page: Page) => page.locator('#narration-display .entry-content');
const press = (page: Page, name: string) => page.getByRole('button', { name }).click();
const accept = (page: Page) => press(page, 'Accept content as-is');
const mode = (page: Page) => page.locator('.btn-playback.active');

/** Which of these are not whole on the screen: cut off by an edge or a panel, or under something else */
function notWhole(page: Page, selectors: string[]): Promise<string[]> {
  return page.evaluate(async (wanted) => {
    const things = new Map<Element, string>();
    const wrong = wanted.filter((selector) => {
      const found = document.querySelectorAll(selector);
      found.forEach((element) => things.set(element, `${selector}: ${element.textContent!.trim().slice(0, 30)}`));
      return found.length === 0;
    });
    const seen = await new Promise<IntersectionObserverEntry[]>((resolve) => {
      const observer = new IntersectionObserver((entries) => {
        observer.disconnect();
        resolve(entries);
      });
      things.forEach((_, element) => observer.observe(element));
    });
    for (const { target, intersectionRatio, boundingClientRect: { left, right, top, bottom } } of seen) {
      const isCovered = [[left + 3, top + 3], [right - 3, top + 3], [left + 3, bottom - 3], [right - 3, bottom - 3]]
        .map(([x, y]) => document.elementFromPoint(x!, y!))
        .some((found) => !found || !(target.contains(found) || found.contains(target)));
      if (intersectionRatio < 0.98 || isCovered) wrong.push(things.get(target)!);
    }
    return wrong;
  }, selectors);
}
const areWhole = (page: Page, selectors: string[]): Promise<void> =>
  expect.poll(() => notWhole(page, selectors), { message: 'cut off or covered' }).toEqual([]);

/** The size of the letters and their contrast (WCAG) with the nearest background */
function letters(thing: Locator): Promise<{ size: number; contrast: number }> {
  return thing.evaluate((element) => {
    const rgb = (color: string): number[] => (color.match(/[\d.]+/g) ?? []).map(Number);
    const light = (color: string): number => {
      const [r, g, b] = rgb(color).slice(0, 3).map((part) => {
        const share = part / 255;
        return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    let behind: Element | null = element;
    while (behind && rgb(getComputedStyle(behind).backgroundColor)[3] === 0) behind = behind.parentElement;
    const { color, fontSize } = getComputedStyle(element);
    const [dark, bright] = [light(color), light(behind ? getComputedStyle(behind).backgroundColor : 'rgb(0,0,0)')]
      .sort((a, b) => a - b);
    return { size: parseFloat(fontSize), contrast: (bright! + 0.05) / (dark! + 0.05) };
  });
}

test('five beats on two Dungeon Master pages and the players\' screen', async ({ page, context }) => {
  test.slow(); // Four pages and three sizes
  const gameId = await beginAdventure(page);
  const second = await context.newPage();
  await second.goto(page.url());
  const players = await context.newPage();
  const asked = new Set<string>();
  players.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) asked.add(pathname);
  });
  await players.goto(`/#/game/${gameId}/view/party`);
  await expect(players).toHaveURL(/party-view\.html/);
  const told: string[] = [];

  /** Every page has the story so far, once, and the players' screen not what waits. */
  async function allShowTheStory(): Promise<void> {
    for (const dm of [page, second]) await expect(story(dm)).toHaveText(told, { timeout: 2000 });
    await expect(table(players)).toHaveText(told, { timeout: 2000 });
    const waiting = await editor(page).inputValue();
    if (waiting) await expect(players.locator('body')).not.toContainText(waiting);
  }
  async function nextOffer(after: string): Promise<string> {
    for (const dm of [page, second]) {
      await expect(editor(dm)).not.toHaveValue(after);
      await expect(editor(dm)).not.toHaveValue('');
    }
    return editor(page).inputValue();
  }

  // The party, and a scene only when it starts
  const party = players.locator('.party-member');
  await expect(party).toHaveCount(3);
  for (const [index, member] of [['Aldric', 'Adventurer'], ['Mira', 'Healer'], ['Bram', 'Guard']].entries()) {
    for (const part of [...member, '100 / 100']) await expect(party.nth(index)).toContainText(part);
  }
  await post(`scene/${gameId}`, { name: 'The betrayal', turn: 0 });
  const { scene } = await post<{ scene: { id: string } }>(`scene/${gameId}`, {
    name: 'The broken cart', description: 'Tamsin is lying', stakes: 'Her life', mood: 'uneasy', turn: 0,
  });
  await expect(players.locator('#scene-name')).toBeHidden();
  await post(`scene/${gameId}/${scene.id}/start`, { turn: 0 });
  await expect(players.locator('#scene-name')).toHaveText('The broken cart');

  // 1 and 2: accepted on the one page, then on the other
  let offered = await editor(page).inputValue();
  for (const dm of [page, second]) {
    await accept(dm);
    told.push(offered);
    await allShowTheStory();
    offered = await nextOffer(offered);
  }

  // 3: accepted on both at the same time
  let arrive = (): void => {};
  const underway = new Promise<void>((resolve) => { arrive = resolve; });
  await second.route('**/api/game/*/submit', async (route) => {
    await underway;
    await route.continue();
  });
  await accept(second);
  await accept(page);
  told.push(offered);
  await expect(editor(page)).not.toHaveValue(offered);
  arrive();
  await expect(second.locator('#error-toast')).toContainText('already answered on another page');
  await allShowTheStory();
  offered = await nextOffer(offered);

  // 4: accepted while the game is paused
  await expect(mode(page)).toHaveText(/Auto/);
  await page.locator('[data-mode="paused"]').click();
  for (const dm of [page, second]) await expect(mode(dm)).toHaveText(/Pause/);
  await page.reload();
  await expect(mode(page)).toHaveText(/Pause/);
  await accept(second);
  told.push(offered);
  await allShowTheStory();
  for (const dm of [page, second]) {
    await expect(editor(dm)).toHaveValue('');
    await expect(dm.getByRole('button', { name: 'Accept content as-is' })).toBeDisabled();
  }

  // 5: written by the DM
  await editor(page).fill('Tamsin helps Aldric up onto the cart.');
  await press(page, 'Inject your own content');
  told.push('Tamsin helps Aldric up onto the cart.');
  await allShowTheStory();
  await press(page, 'Regenerate content with AI');
  await press(page, 'Submit regeneration request');
  await nextOffer('');
  await allShowTheStory();

  // The players' screen never asked for anything of the DM's.
  expect([...asked].filter((path) => !path.startsWith('/api/tts/')).sort())
    .toEqual([`/api/view/${gameId}/party`, `/api/view/${gameId}/party/events`]);
  for (const secret of ['Tamsin is lying', 'Her life', 'The betrayal']) {
    await expect(players.locator('body')).not.toContainText(secret);
  }

  for (const [width, height] of SIZES) {
    await test.step(`${width} pixels wide`, async () => {
      for (const screen of [page, players]) await screen.setViewportSize({ width, height });
      await picture(page, `dungeon-master-${width}`);
      await picture(players, `players-${width}`);

      expect(await page.locator('.btn-playback').count()).toBe(4);
      await areWhole(page, [
        '.header-actions > *', '.btn-playback', '.controls .btn', '#dm-party-panel .character-card',
        '#dm-area-panel h3', '#dm-narrator-output .narrative-entry:last-child .entry-content', '.dm-editor',
        '#dm-party-preview .narrative-entry:last-child .entry-content',
      ]);
      await areWhole(players, ['#area-name', '#scene-name', '#scene-mood', '.party-member', '.narrative-entry:last-child']);
      // From across a room: letters for a television are at least 1/45 of its height, and the story larger.
      for (const [part, share] of [
        ['.entry-content', 30], ['.party-member-name', 35], ['.party-member-role', 45], ['.party-member-health', 45],
        ['#area-name', 25], ['#scene-name', 35], ['#scene-mood', 45],
      ] as const) {
        const { size, contrast } = await letters(players.locator(part).last());
        expect(size, `size of ${part}`).toBeGreaterThanOrEqual(height / share);
        expect(contrast, `contrast of ${part}`).toBeGreaterThanOrEqual(7);
      }
    });
  }

  if (PICTURES) {
    await second.close();
    const both = await context.newPage();
    await both.setViewportSize({ width: 2560, height: 720 });
    const party = players.url();
    await both.goto('/trial.html');
    await both.evaluate((sides) => {
      document.body.replaceChildren(...sides.map((src, side) => Object.assign(document.createElement('iframe'), {
        src, style: `position:fixed;top:0;left:${side * 1280}px;width:1280px;height:720px;border:0`,
      })));
    }, [page.url(), party]);
    await expect(both.frameLocator('iframe >> nth=0').locator('#dm-narrator-output .entry-content')).toHaveText(told);
    await expect(both.frameLocator('iframe >> nth=1').locator('#narration-display .entry-content')).toHaveText(told);
    for (const side of [0, 1]) {
      await expect(both.frameLocator(`iframe >> nth=${side}`).getByText('Connected', { exact: true })).toBeVisible();
    }
    await picture(both, 'side-by-side');
  }
});

test('a full party and a long story stay whole on the players\' screen', async ({ page }) => {
  const { gameId } = await post<{ gameId: string }>('game/new', {
    playerName: 'Aldric Thornwood of the Seven Rivers',
    companions: [
      { name: 'Mira', class: 'Healer' }, { name: 'Bram', class: 'Guard' },
      { name: 'Wilhelmina-Constantia', class: 'Keeper of the old roads' }, { name: 'Wren' },
    ],
  });
  const inject = (content: string) => post(`game/${gameId}/inject`, { content, eventType: 'narration' });
  for (let mile = 1; mile <= 8; mile++) await inject(`Mile ${mile} of the long road, and still it rains.`);
  await page.goto(`/party-view.html?gameId=${gameId}`);
  await expect(page.locator('.party-member')).toHaveCount(5);

  const long = 'The bridge groans under the cart, and for a moment nobody dares to breathe. '.repeat(9).trim();
  for (const newest of ['Mile 8 of the long road, and still it rains.', long]) {
    if (newest === long) await inject(long);
    await expect(table(page).last()).toHaveText(newest);
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await picture(page, `players-${newest === long ? 'long-beat' : 'full-party'}-${width}`);
      await areWhole(page, ['.narrative-entry:last-child', '.party-member', '.party-member-health']);
      // No older beat is cut in half at the upper edge either.
      const cut = await page.locator('#narration-display .narrative-entry').evaluateAll((beats) => {
        const top = beats[0]!.parentElement!.getBoundingClientRect().top;
        return beats.map((beat) => beat.getBoundingClientRect())
          .filter((beat) => beat.top < top - 1 && beat.bottom > top + 1).length;
      });
      expect(cut).toBe(0);
    }
  }
});
