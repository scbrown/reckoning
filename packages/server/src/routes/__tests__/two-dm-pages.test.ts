/**
 * Two Dungeon Master pages on one game
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';

const held = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../db/index.js')>()),
  getDatabase: () => held.db,
}));

import { runMigrations } from '../../db/index.js';
import { broadcastManager } from '../../services/index.js';
import { gameRoutes } from '../game.js';

describe('two Dungeon Master pages on one game', () => {
  let server: FastifyInstance;
  let db: Database.Database;
  let gameId: string;
  const broadcast = vi.spyOn(broadcastManager, 'broadcast');

  beforeAll(async () => {
    db = new Database(':memory:');
    runMigrations(db);
    held.db = db;
    server = Fastify();
    await server.register(gameRoutes, { prefix: '/api/game' });
    await server.ready();
  });

  beforeEach(async () => {
    gameId = (await post('new', { playerName: 'Aldric' })).json().gameId;
    broadcast.mockClear();
  });

  afterAll(async () => {
    broadcast.mockRestore();
    await server.close();
    db.close();
  });

  const post = (path: string, payload: object) => server.inject({ method: 'POST', url: `/api/game/${path}`, payload });
  const get = async (path: string) => (await server.inject({ method: 'GET', url: `/api/game/${gameId}${path}` })).json();
  const told = async (): Promise<string[]> =>
    (await get('/story')).beats.map(({ content }: { content: string }) => content);
  const heard = (type: string) => broadcast.mock.calls.map(([, event]) => event).filter((event) => event.type === type);

  it('hear of the mode that is set, and get it when they are opened', async () => {
    expect((await get('')).playbackMode).toBe('auto');
    await post(`${gameId}/control`, { mode: 'paused' });
    expect(heard('playback_changed')).toEqual([{ type: 'playback_changed', mode: 'paused' }]);
    expect((await get('')).playbackMode).toBe('paused');
  });

  it('hear each beat that joins the story, once', async () => {
    await post(`${gameId}/control`, { mode: 'paused' });
    const accepted = (await post(`${gameId}/submit`, { action: { type: 'ACCEPT' } })).json().event;
    const injected = (await post(`${gameId}/inject`, { content: 'Aldric waits.', eventType: 'narration' })).json().event;
    expect(heard('beat_added')).toEqual([
      { type: 'beat_added', beat: accepted },
      { type: 'beat_added', beat: injected },
    ]);
  });

  it.each([
    { type: 'ACCEPT' },
    { type: 'EDIT', content: 'Aldric looks up.' },
  ])('cannot both answer the same beat with $type', async (action) => {
    const beatId = (await get('/pending')).pending.id;
    const first = await post(`${gameId}/submit`, { action: { type: 'ACCEPT' }, beatId });
    expect(first.statusCode).toBe(200);
    // Whether the next beat waits already or not, the second page never saw it.
    for (const waiting of [false, true]) {
      if (waiting) await vi.waitFor(async () => expect((await get('/pending')).pending).not.toBeNull());
      const second = await post(`${gameId}/submit`, { action, beatId });
      expect(second.statusCode).toBe(409);
      expect(second.json().error).toMatchObject({ code: 'BEAT_GONE', message: expect.stringContaining('already') });
    }
    expect(await told()).toEqual([first.json().event.content]);
  });
});
