/**
 * The saved story, as the pages ask for it after a reload
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';

const held = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../db/index.js')>()),
  getDatabase: () => held.db,
}));

import { runMigrations } from '../../db/index.js';
import { EventRepository } from '../../db/repositories/index.js';
import { chronicleRoutes } from '../chronicle.js';
import { gameRoutes } from '../game.js';
import { viewRoutes } from '../view.js';

interface StoryPage {
  beats: Array<{ id: string; content: string }>;
  hasOlder: boolean;
}

describe('the saved story', () => {
  let server: FastifyInstance;
  let db: Database.Database;

  beforeAll(async () => {
    db = new Database(':memory:');
    runMigrations(db);
    held.db = db;
    server = Fastify();
    await server.register(gameRoutes, { prefix: '/api/game' });
    await server.register(viewRoutes, { prefix: '/api/view' });
    await server.register(chronicleRoutes, { prefix: '/api/chronicle' });
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
    db.close();
  });

  async function newGame(): Promise<{ gameId: string; playerId: string }> {
    const answer = await server.inject({ method: 'POST', url: '/api/game/new', payload: { playerName: 'Aldric' } });
    const { gameId, session } = answer.json();
    return { gameId, playerId: session.player.id };
  }

  /** Save beats 1 to `count`, all within the same millisecond. */
  function tell(gameId: string, count: number): void {
    vi.useFakeTimers({ now: new Date('2026-12-24T12:00:00Z'), toFake: ['Date'] });
    try {
      const events = new EventRepository(db);
      for (let beat = 1; beat <= count; beat++) {
        events.create({
          gameId, turn: 0, eventType: 'narration', content: `Beat ${beat}`, locationId: 'default-area', witnesses: [],
        });
      }
    } finally {
      vi.useRealTimers();
    }
  }

  async function story(gameId: string, query = ''): Promise<StoryPage> {
    const answer = await server.inject({ method: 'GET', url: `/api/game/${gameId}/story${query}` });
    expect(answer.statusCode).toBe(200);
    return answer.json();
  }

  const words = ({ beats }: StoryPage): string[] => beats.map(({ content }) => content);
  const beats = (from: number, to: number): string[] =>
    Array.from({ length: to - from + 1 }, (_, index) => `Beat ${from + index}`);

  it('gives the whole of a short game in the order it was told', async () => {
    const { gameId } = await newGame();
    expect(await story(gameId)).toEqual({ beats: [], hasOlder: false });
    tell(gameId, 5);
    const page = await story(gameId);
    expect(words(page)).toEqual(beats(1, 5));
    expect(page.hasOlder).toBe(false);
  });

  it('gives the newest beats of a long game first and the older ones on demand', async () => {
    const { gameId } = await newGame();
    tell(gameId, 120);
    const newest = await story(gameId);
    expect(words(newest)).toEqual(beats(71, 120));
    expect(newest.hasOlder).toBe(true);
    const older = await story(gameId, `?before=${newest.beats[0]!.id}`);
    expect(words(older)).toEqual(beats(21, 70));
    expect(older.hasOlder).toBe(true);
    const oldest = await story(gameId, `?before=${older.beats[0]!.id}`);
    expect(words(oldest)).toEqual(beats(1, 20));
    expect(oldest.hasOlder).toBe(false);
  });

  it('knows no story of a game that does not exist', async () => {
    const answer = await server.inject({ method: 'GET', url: '/api/game/nobody/story' });
    expect(answer.statusCode).toBe(404);
    expect(answer.json().error.code).toBe('GAME_NOT_FOUND');
  });

  it('is told to the table in the same order', async () => {
    const { gameId } = await newGame();
    tell(gameId, 5);
    const answer = await server.inject({ method: 'GET', url: `/api/view/${gameId}/party` });
    expect(answer.json().narration).toEqual(beats(1, 5));
  });

  it('counts the deeds the trial can hear, without the opening scene', async () => {
    const { gameId, playerId } = await newGame();
    const deeds = async (): Promise<unknown> =>
      (await server.inject({ method: 'GET', url: `/api/chronicle/trial/${gameId}/${playerId}` })).json().deedCount;
    const accept = () => server.inject({
      method: 'POST', url: `/api/game/${gameId}/submit`, payload: { action: { type: 'ACCEPT' } },
    });

    expect(await deeds()).toBe(0);
    await accept();
    expect(await deeds()).toBe(0);
    await vi.waitFor(async () => {
      expect((await server.inject({ method: 'GET', url: `/api/game/${gameId}/pending` })).json().pending).not.toBeNull();
    });
    await accept();
    expect(await deeds()).toBe(1);
  });
});
