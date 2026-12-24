import { test, expect, type Page } from '@playwright/test';

const API = 'http://127.0.0.1:3188/api';

/** Set to a folder to keep pictures of the played game. */
const PICTURES = process.env.NEW_GAME_PICTURES;

async function picture(page: Page, name: string): Promise<void> {
  if (PICTURES) await page.screenshot({ path: `${PICTURES}/${name}.png` });
}

async function beginAdventure(page: Page): Promise<string> {
  await page.goto('/');
  await page.click('#new-game-btn');
  await page.fill('#player-name-input', 'Aldric');
  await page.click('#new-game-next-btn');
  await page.fill('#member-name-input', 'Mira');
  await page.fill('#member-class-input', 'Healer');
  await page.click('#add-member-btn');
  await page.click('#party-next-btn');
  await page.click('#world-generate-btn');
  await page.click('#review-begin-btn');
  await page.waitForURL(/#\/game\/[^/]+\/view\/dm$/);
  return page.url().match(/game\/([^/]+)\/view/)![1]!;
}

test('from new game to three accepted beats and a trial, without a refresh', async ({ page, request }) => {
  let created = 0;
  let loads = 0;
  page.on('request', sent => { if (sent.url().endsWith('/api/game/new')) created += 1; });
  page.on('load', () => { loads += 1; });

  const gameId = await beginAdventure(page);
  const editor = page.locator('.dm-editor-textarea');
  const accept = page.getByRole('button', { name: 'Accept content as-is' });
  const story = page.locator('#dm-narrator-output .narrative-entry');

  await expect(page.locator('#loading-overlay')).not.toHaveClass(/active/);
  await expect(editor).not.toHaveValue('');
  await picture(page, 'opening-scene');

  const accepted: string[] = [];
  for (let beat = 1; beat <= 3; beat++) {
    await expect(accept).toBeEnabled();
    const offered = await editor.inputValue();
    expect(accepted).not.toContain(offered);
    accepted.push(offered);
    await accept.click();
    await expect(story).toHaveCount(beat);
    await expect(story.last()).toContainText(offered);
    await expect(editor).not.toHaveValue(offered);
    await expect(editor).not.toHaveValue('');
    await picture(page, `accepted-${beat}`);
  }
  expect(created, 'one adventure is one game').toBe(1);
  expect(loads, 'the page was never reloaded').toBe(1);
  await expect(page.locator('#dm-party-panel')).toContainText('Mira');
  await expect(page.locator('#dm-party-panel')).not.toContainText('Kira Ironheart');

  const { session } = await (await request.get(`${API}/game/${gameId}`)).json();
  const playerId: string = session.player.id;
  const saved = await (await request.get(
    `${API}/chronicle/events/by-actor?gameId=${gameId}&actorType=player&actorId=${playerId}`)).json();
  expect(saved.events.map((event: { content: string }) => event.content)).toEqual(accepted);
  for (const event of saved.events) {
    expect(event.action, event.content).toBeTruthy();
    expect(event.witnesses.length, event.content).toBeGreaterThan(0);
  }

  await page.goto(`/trial.html?gameId=${gameId}&playerId=${playerId}`);
  const witnesses = page.locator('#testimony article');
  await expect(witnesses.filter({ hasText: 'Mira' })).toContainText('I saw how you put your shoulder to the wheel');
  await expect(witnesses.filter({ hasText: accepted[0]! })).toHaveCount(0);
  await picture(page, 'trial');
});
