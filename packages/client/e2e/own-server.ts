import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';

const PORT = 3189;
export const API = `http://127.0.0.1:${PORT}`;

/** A server with the mock storyteller that a test can stop and start again. Its games are saved. */
export class OwnServer {
  private folder = mkdtempSync(join(tmpdir(), 'reckoning-e2e-'));
  private process: ChildProcess | undefined;

  /** @param writingMs - How long the mock storyteller takes for a beat */
  constructor(private writingMs = 0) {}

  async start(): Promise<void> {
    // Not through a shell or a package script, so that stopping it stops the server itself.
    this.process = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: '../server',
      stdio: 'ignore',
      env: {
        ...process.env, USE_MOCK_AI: 'true', MOCK_AI_DELAY_MS: String(this.writingMs), ELEVENLABS_API_KEY: '',
        DATABASE_PATH: join(this.folder, 'game.db'), PORT: String(PORT), HOST: '127.0.0.1',
      },
    });
    await expect(async () => {
      expect((await fetch(`${API}/health`)).ok).toBe(true);
    }).toPass({ timeout: 20_000 });
  }

  async stop(): Promise<void> {
    const running = this.process;
    this.process = undefined;
    if (!running || running.exitCode !== null) return;
    const stopped = new Promise(resolve => running.once('exit', resolve));
    running.kill('SIGKILL');
    await stopped;
  }

  async remove(): Promise<void> {
    await this.stop();
    rmSync(this.folder, { recursive: true, force: true });
  }
}

/** Start a game with Aldric, Mira and Bram the way a player does, and return its id. */
export async function beginAdventure(page: Page): Promise<string> {
  await page.goto('/');
  await page.click('#new-game-btn');
  await page.fill('#player-name-input', 'Aldric');
  await page.click('#new-game-next-btn');
  for (const [name, job] of [['Mira', 'Healer'], ['Bram', 'Guard']]) {
    // The page moves the cursor there a moment after it opens, away from any other field.
    await expect(page.locator('#member-name-input')).toBeFocused();
    await page.fill('#member-name-input', name!);
    await page.fill('#member-class-input', job!);
    await page.click('#add-member-btn');
  }
  await page.click('#party-next-btn');
  await page.click('#world-generate-btn');
  await page.click('#review-begin-btn');
  await page.waitForURL(/#\/game\/[^/]+\/view\/dm$/);
  return page.url().match(/game\/([^/]+)\/view/)![1]!;
}
