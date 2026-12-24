import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { API, OwnServer, beginAdventure } from './own-server';

/** Set to a folder to keep pictures of the played game. */
const PICTURES = process.env.FIVE_BEATS_PICTURES;

/** The mock storyteller takes this long for a beat, so that the test can look meanwhile. */
const WRITING_MS = 2500;
const server = new OwnServer(WRITING_MS);

async function picture(page: Page, name: string): Promise<void> {
  if (PICTURES) await page.screenshot({ path: join(PICTURES, `${name}.png`) });
}

test.beforeAll(() => server.start());
test.afterAll(() => server.remove());

test('five beats, a restart and a trial', async ({ page, request }) => {
  const gameId = await beginAdventure(page);

  const editor = page.locator('.dm-editor-textarea');
  const writing = page.locator('.dm-editor-loading');
  const story = page.locator('#dm-narrator-output .narrative-entry');
  const press = (name: string): Promise<void> => page.getByRole('button', { name }).click();

  /** The beat is in the story while the storyteller still writes the next one. */
  async function showsAtOnce(count: number, words: string): Promise<void> {
    await expect(story).toHaveCount(count, { timeout: 1000 });
    await expect(story.last()).toContainText(words);
    await expect(writing).toBeVisible();
    await expect(writing).toContainText('The next beat is being written');
    await expect(page.locator('#loading-overlay')).not.toHaveClass(/active/);
    await picture(page, `beat-${count}-next-is-being-written`);
    await expect(editor).toBeVisible();
    await expect(editor).not.toHaveValue('');
  }

  // 1 and 2: accepted as offered
  const opening = await editor.inputValue();
  await press('Accept content as-is');
  await showsAtOnce(1, opening);
  const cart = await editor.inputValue();
  await press('Accept content as-is');
  await showsAtOnce(2, cart);

  // 3: rewritten, with a short name for the one it is done to
  const confession = 'Aldric looks at Tamsin and confesses that he took the cart.';
  await editor.fill(confession);
  await press('Edit content before submitting');
  await showsAtOnce(3, confession);

  // 4: accepted after the server was gone
  const waiting = await editor.inputValue();
  await server.stop();
  await expect(page.locator('#connection-status')).not.toHaveClass(/\bconnected\b/);
  await server.start();
  await expect(page.locator('#connection-status')).toHaveClass(/\bconnected\b/, { timeout: 15_000 });
  await expect(editor).toHaveValue(waiting);
  await picture(page, 'waiting-after-the-restart');
  await press('Accept content as-is');
  await showsAtOnce(4, waiting);

  // 5: written by the DM, with a short name for the one who acts
  const thanks = 'Tamsin helps Aldric up onto the cart.';
  await editor.fill(thanks);
  await press('Inject your own content');
  await showsAtOnce(5, thanks);

  const { session } = await (await request.get(`${API}/api/game/${gameId}`)).json();
  const playerId: string = session.player.id;
  const by = async (type: string, id: string): Promise<Array<Record<string, unknown>>> => (await (await request.get(
    `${API}/api/chronicle/events/by-actor?gameId=${gameId}&actorType=${type}&actorId=${id}`)).json()).events;
  const deeds = await by('player', playerId);
  expect(deeds.map(({ content }) => content)).toEqual([opening, cart, confession, waiting]);
  expect(deeds[2]).toMatchObject({ action: 'confess', targetId: 'crossroads-peddler' });
  expect(deeds[3]!.witnesses).toHaveLength(3);
  expect(await by('npc', 'crossroads-peddler')).toEqual([
    expect.objectContaining({ content: thanks, action: 'help', eventType: 'npc_action', targetId: playerId }),
  ]);

  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`/trial.html?gameId=${gameId}&playerId=${playerId}`);
  const witness = (name: string) => page.locator('#testimony article').filter({ has: page.getByRole('heading', { name }) });
  await expect(page.locator('#testimony article')).toHaveCount(3);
  await expect(witness('Tamsin the Peddler')).toContainText('Aldric confessed to me.');
  await expect(witness('Mira')).toContainText(`I saw how ${confession}`);
  await expect(page.locator('#trial')).not.toContainText(opening);
  await picture(page, 'trial');
});
