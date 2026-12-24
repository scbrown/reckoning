import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

const PORT = 3189;
const API = `http://127.0.0.1:${PORT}`;
/** How long the mock storyteller takes for a beat */
const WRITING_MS = 2500;
/** Set to a folder to keep pictures of the played game. */
const PICTURES = process.env.FIVE_BEATS_PICTURES;

let folder: string;
let server: ChildProcess | undefined;

async function startServer(): Promise<void> {
  // Not through a shell or a package script, so that stopping it stops the server itself.
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: '../server',
    stdio: 'ignore',
    env: {
      ...process.env, USE_MOCK_AI: 'true', MOCK_AI_DELAY_MS: String(WRITING_MS), ELEVENLABS_API_KEY: '',
      DATABASE_PATH: join(folder, 'game.db'), PORT: String(PORT), HOST: '127.0.0.1',
    },
  });
  await expect(async () => {
    expect((await fetch(`${API}/health`)).ok).toBe(true);
  }).toPass({ timeout: 20_000 });
}

async function stopServer(): Promise<void> {
  const running = server;
  server = undefined;
  if (!running || running.exitCode !== null) return;
  const stopped = new Promise(resolve => running.once('exit', resolve));
  running.kill('SIGKILL');
  await stopped;
}

async function picture(page: Page, name: string): Promise<void> {
  if (PICTURES) await page.screenshot({ path: join(PICTURES, `${name}.png`) });
}

test.beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'reckoning-five-beats-'));
  await startServer();
});
test.afterAll(async () => {
  await stopServer();
  rmSync(folder, { recursive: true, force: true });
});

test('five beats, a restart and a trial', async ({ page, request }) => {
  await page.goto('/');
  await page.click('#new-game-btn');
  await page.fill('#player-name-input', 'Aldric');
  await page.click('#new-game-next-btn');
  for (const [name, job] of [['Mira', 'Healer'], ['Bram', 'Guard']]) {
    await page.fill('#member-name-input', name!);
    await page.fill('#member-class-input', job!);
    await page.click('#add-member-btn');
  }
  await page.click('#party-next-btn');
  await page.click('#world-generate-btn');
  await page.click('#review-begin-btn');
  await page.waitForURL(/#\/game\/[^/]+\/view\/dm$/);
  const gameId = page.url().match(/game\/([^/]+)\/view/)![1]!;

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
  await stopServer();
  await expect(page.locator('#connection-status')).not.toHaveClass(/\bconnected\b/);
  await startServer();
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
