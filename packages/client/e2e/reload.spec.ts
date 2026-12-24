import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { API, OwnServer, beginAdventure } from './own-server';

/** Set to a folder to keep pictures of the played game. */
const PICTURES = process.env.RELOAD_PICTURES;

const server = new OwnServer();
test.beforeAll(() => server.start());
test.afterAll(() => server.remove());

async function picture(page: Page, name: string): Promise<void> {
  if (PICTURES) await page.screenshot({ path: join(PICTURES, `${name}.png`) });
}

async function post(path: string, body: object): Promise<void> {
  const answer = await fetch(`${API}/api/game/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  expect(answer.ok).toBe(true);
}

const inject = (gameId: string, content: string): Promise<void> =>
  post(`${gameId}/inject`, { content, eventType: 'narration' });

const story = (page: Page) => page.locator('#dm-narrator-output .entry-content');
const preview = (page: Page) => page.locator('#dm-party-preview .entry-content');
const editor = (page: Page) => page.locator('.dm-editor-textarea');
const table = (page: Page) => page.locator('#narration-display .entry-content');
const connected = (page: Page) =>
  expect(page.locator('#connection-status')).toHaveClass(/\bconnected\b/, { timeout: 15_000 });

test('five beats, reloaded in the middle and at the end, with a door to the trial', async ({ page, context }) => {
  const gameId = await beginAdventure(page);
  const party = await context.newPage();
  await party.goto(`/party-view.html?gameId=${gameId}`);
  await page.bringToFront();
  const told: string[] = [];

  /** The screens show the story so far, the party and the waiting beat. */
  async function showsTheGame(waiting: string): Promise<void> {
    await expect(story(page)).toHaveText(told);
    await expect(preview(page)).toHaveText(told);
    for (const name of ['Aldric', 'Mira', 'Bram']) await expect(page.locator('#dm-party-panel')).toContainText(name);
    await expect(editor(page)).toHaveValue(waiting);
    await expect(table(party)).toHaveText(told);
  }
  async function reload(waiting: string): Promise<void> {
    await page.reload();
    await party.reload();
    await showsTheGame(waiting);
  }
  async function accept(): Promise<string> {
    const offered = await editor(page).inputValue();
    await page.getByRole('button', { name: 'Accept content as-is' }).click();
    told.push(offered);
    await expect(story(page)).toHaveText(told);
    await expect(editor(page)).not.toHaveValue(offered);
    await expect(editor(page)).not.toHaveValue('');
    return editor(page).inputValue();
  }
  const door = page.getByRole('link', { name: 'Go to the trial' });
  const back = page.getByRole('link', { name: 'Back to the game' });
  const nothingYet = 'There is nothing to judge yet, because your character has not done anything in this story so far.';

  // Before the first deed, the opening scene included, there is nothing to judge.
  const opening = await editor(page).inputValue();
  await door.click();
  await expect(page.locator('#trial')).toHaveText(nothingYet);
  await picture(page, 'trial-before-the-first-deed');
  await back.click();
  await showsTheGame(opening);
  let waiting = await accept();
  await door.click();
  await expect(page.locator('#trial')).toHaveText(nothingYet);
  await back.click();
  await showsTheGame(waiting);

  // In the middle
  waiting = await accept();
  waiting = await accept();
  await picture(page, 'three-beats');
  await reload(waiting);
  await connected(page);
  await picture(page, 'three-beats-after-the-reload');
  await picture(party, 'three-beats-party-view-after-the-reload');

  // While the stream was cut another page accepted the fourth beat.
  await page.route('**/api/game/*/events', route => route.abort());
  await server.stop();
  await expect(page.locator('#connection-status')).not.toHaveClass(/\bconnected\b/);
  await server.start();
  await post(`${gameId}/submit`, { action: { type: 'ACCEPT' } });
  told.push(waiting);
  await expect(story(page)).toHaveCount(3);
  await page.unroute('**/api/game/*/events');
  await connected(page);
  await expect(story(page)).toHaveText(told);
  await expect(editor(page)).not.toHaveValue(waiting);
  waiting = await editor(page).inputValue();
  await expect(table(party)).toHaveText(told, { timeout: 15_000 });
  await showsTheGame(waiting);
  await picture(page, 'four-beats-after-the-cut');

  // At the end, with something typed about the next beat
  await accept();
  await editor(page).fill('Aldric waits for the rain to end.');
  await reload('Aldric waits for the rain to end.');
  await connected(page);
  await picture(page, 'five-beats-after-the-reload');
  await picture(party, 'five-beats-party-view-after-the-reload');

  await door.click();
  await expect(page.locator('#testimony article')).toHaveCount(3);
  await expect(page.locator('#trial > section').first().locator('p')).toHaveText(told.slice(1));
  await picture(page, 'trial-after-five-beats');
  await page.reload();
  await expect(page.locator('#testimony article')).toHaveCount(3);
  await back.click();
  await showsTheGame('Aldric waits for the rain to end.');
});

test('a game of 200 beats opens within two seconds and shows older beats on demand', async ({ page }) => {
  const gameId = await beginAdventure(page);
  await post(`${gameId}/control`, { mode: 'paused' });
  const beats = Array.from({ length: 200 }, (_, index) => `Mile ${index + 1} of the long road.`);
  for (const beat of beats) await inject(gameId, beat);

  const start = Date.now();
  await page.reload();
  await expect(story(page).last()).toHaveText(beats[199]!);
  const seconds = (Date.now() - start) / 1000;
  console.log(`A game of 200 beats opened in ${seconds} s`);
  expect(seconds).toBeLessThan(2);
  await expect(story(page)).toHaveText(beats.slice(150));
  await expect(story(page).last()).toBeInViewport();
  await picture(page, 'long-game');

  const older = page.getByRole('button', { name: 'Show earlier beats' });
  for (const first of [100, 50, 0]) {
    await older.click();
    await expect(story(page)).toHaveText(beats.slice(first));
  }
  await expect(older).toHaveCount(0);

  await page.goto(`/party-view.html?gameId=${gameId}`);
  await expect(table(page)).toHaveText(beats.slice(180));
  await inject(gameId, 'The road ends here.');
  await expect(table(page).last()).toHaveText('The road ends here.');
  await expect(table(page).last()).toBeInViewport();
  const shown = await table(page).allTextContents();
  await page.reload();
  await expect(table(page)).toHaveText(shown);
});

test('a saved game opens again with its story', async ({ page }) => {
  await beginAdventure(page);
  const opening = await editor(page).inputValue();
  await page.getByRole('button', { name: 'Accept content as-is' }).click();
  await expect(story(page)).toHaveText([opening]);
  await expect(editor(page)).not.toHaveValue(opening);
  const waiting = await editor(page).inputValue();

  await page.click('#save-btn');
  await page.getByRole('dialog').getByRole('textbox').fill('At the crossroads');
  await page.click('#save-confirm-btn');
  await page.click('#menu-btn');
  await page.click('#load-game-btn');
  await page.getByRole('dialog').locator('[id^="load-btn-"]').first().click();
  await expect(story(page)).toHaveText([opening]);
  await expect(editor(page)).toHaveValue(waiting);
});
