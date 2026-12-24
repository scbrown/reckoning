/**
 * What the server sends to the screen that all players look at
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';

const held = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../db/index.js')>()),
  getDatabase: () => held.db,
}));

import { runMigrations } from '../../db/index.js';
import { gameRoutes } from '../game.js';
import { sceneRoutes } from '../scene.js';
import { viewRoutes } from '../view.js';

interface PlayersScreen {
  narration: string[];
  avatars: Array<{ id: string; name: string; role: string; health: number; maxHealth: number }>;
  scene: { name: string | null; mood?: string } | null;
  area: object | null;
}

/** An open event stream, and everything that came through it */
interface Stream {
  heard: () => string;
  close: () => void;
}

describe("the players' screen", () => {
  let server: FastifyInstance;
  let db: Database.Database;
  let address: string;
  const streams: Stream[] = [];

  beforeAll(async () => {
    db = new Database(':memory:');
    runMigrations(db);
    held.db = db;
    server = Fastify();
    await server.register(gameRoutes, { prefix: '/api/game' });
    await server.register(sceneRoutes, { prefix: '/api/scene' });
    await server.register(viewRoutes, { prefix: '/api/view' });
    address = await server.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(() => {
    streams.splice(0).forEach(({ close }) => close());
  });

  afterAll(async () => {
    server.server.closeAllConnections();
    await server.close();
    db.close();
  });

  async function send<T>(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object): Promise<T> {
    const answer = await server.inject({ method, url: `/api/${path}`, ...(payload ? { payload } : {}) });
    expect(answer.statusCode, `${method} ${path}: ${answer.body}`).toBeLessThan(300);
    return answer.json();
  }

  async function newGame(): Promise<string> {
    const { gameId } = await send<{ gameId: string }>('POST', 'game/new', {
      playerName: 'Aldric', companions: [{ name: 'Mira', class: 'Healer' }, { name: 'Bram' }, { name: 'Wren', class: 'Scout' }],
    });
    return gameId;
  }

  const screen = (gameId: string): Promise<PlayersScreen> => send('GET', `view/${gameId}/party`);
  const words = async (gameId: string): Promise<string> =>
    (await send<{ pending: { content: string } | null }>('GET', `game/${gameId}/pending`)).pending?.content ?? '';

  async function listen(path: string): Promise<Stream> {
    const cut = new AbortController();
    const answer = await fetch(`${address}/api/${path}`, { signal: cut.signal });
    expect(answer.headers.get('content-type')).toContain('text/event-stream');
    let text = '';
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for await (const part of answer.body!) text += decoder.decode(part as Uint8Array, { stream: true });
      } catch {
        // The test hung up.
      }
    })();
    const stream = { heard: () => text, close: () => cut.abort() };
    streams.push(stream);
    return stream;
  }

  const count = (stream: Stream, type: string): number => stream.heard().split(`event: ${type}\n`).length - 1;

  it('shows name, role and health of everybody in the party, the player first', async () => {
    const gameId = await newGame();
    db.prepare(`UPDATE characters SET stats = ? WHERE name = 'Mira'`).run(JSON.stringify({ health: 35, maxHealth: 80 }));
    expect((await screen(gameId)).avatars).toEqual([
      { id: expect.any(String), name: 'Aldric', role: 'Adventurer', health: 100, maxHealth: 100 },
      { id: expect.any(String), name: 'Mira', role: 'Healer', health: 35, maxHealth: 80 },
      { id: expect.any(String), name: 'Bram', role: 'Party member', health: 100, maxHealth: 100 },
      { id: expect.any(String), name: 'Wren', role: 'Scout', health: 100, maxHealth: 100 },
    ]);
  });

  it('shows the player of a game that was saved before there were parties', async () => {
    const gameId = await newGame();
    db.prepare('DELETE FROM characters WHERE party_id IN (SELECT id FROM parties WHERE game_id = ?)').run(gameId);
    db.prepare('DELETE FROM parties WHERE game_id = ?').run(gameId);
    expect((await screen(gameId)).avatars).toEqual([
      { id: expect.any(String), name: 'Aldric', role: 'Player', health: 100, maxHealth: 100 },
    ]);
  });

  it('shows a scene from the moment the DM starts it until it ends', async () => {
    const gameId = await newGame();
    const plan = (name: string): Promise<{ scene: { id: string } }> =>
      send('POST', `scene/${gameId}`, { name, mood: 'uneasy', turn: 0 });
    await plan('The betrayal');
    const { scene } = await plan('The broken cart');
    expect((await screen(gameId)).scene).toBeNull();

    const table = await listen(`view/${gameId}/party/events`);
    await vi.waitFor(() => expect(count(table, 'view_changed')).toBe(1));
    await send('POST', `scene/${gameId}/${scene.id}/start`, { turn: 0 });
    await vi.waitFor(() => expect(count(table, 'view_changed')).toBe(2));
    expect((await screen(gameId)).scene).toMatchObject({ name: 'The broken cart', mood: 'uneasy' });
    await send('POST', `scene/${gameId}/${scene.id}/complete`, { turn: 0 });
    await vi.waitFor(() => expect(count(table, 'view_changed')).toBe(3));
    expect((await screen(gameId)).scene).toBeNull();
  });

  it('gets nothing that only the DM may know, whatever happens in the game', async () => {
    const gameId = await newGame();
    const { id: playerId } = (await screen(gameId)).avatars[0]!;
    const received: string[] = [];
    const look = async (): Promise<void> => {
      received.push((await server.inject({ method: 'GET', url: `/api/view/${gameId}/party` })).body);
    };

    // Secrets wherever the server keeps some
    const secret = (what: string): string => `SECRET ${what}`;
    db.prepare(`UPDATE characters SET description = ?, voice_id = ? WHERE id = ?`)
      .run(secret('description'), secret('voice'), playerId);
    db.prepare(`INSERT INTO entity_traits (id, game_id, entity_type, entity_id, trait, acquired_turn) VALUES ('t', ?, 'player', ?, ?, 0)`)
      .run(gameId, playerId, secret('trait'));
    db.prepare(`
      INSERT INTO pending_evolutions (id, game_id, turn, evolution_type, entity_type, entity_id, trait, reason, dm_notes)
      VALUES ('e', ?, 0, 'trait_add', 'player', ?, ?, ?, ?)
    `).run(gameId, playerId, secret('evolution'), secret('reason'), secret('note'));
    const { scene } = await send<{ scene: { id: string } }>('POST', `scene/${gameId}`, {
      name: 'The broken cart', description: secret('scene plan'), stakes: secret('stakes'), turn: 0,
    });
    await send('POST', `scene/${gameId}`, { name: secret('later scene'), turn: 0 });
    await send('POST', `scene/${gameId}/${scene.id}/start`, { turn: 0 });

    const table = await listen(`view/${gameId}/party/events`);
    const dm = await listen(`game/${gameId}/events`);

    // The waiting beat, before and after the DM worked on it
    const waiting = [await words(gameId)];
    await look();
    await send('PUT', `game/${gameId}/editor`, { editedContent: secret('draft'), status: 'editing' });
    await look();
    await send('POST', `game/${gameId}/submit`, { action: { type: 'EDIT', content: 'Aldric waits.' } });
    await vi.waitFor(async () => expect(await words(gameId)).not.toBe(''));
    waiting.push(await words(gameId));
    await look();
    await send('POST', `game/${gameId}/regenerate`, { feedback: secret('wish') });
    await vi.waitFor(() => expect(count(dm, 'generation_complete')).toBe(2));
    waiting.push(await words(gameId));
    await send('POST', `game/${gameId}/inject`, { content: secret('dm injection'), eventType: 'dm_injection' });
    await vi.waitFor(() => expect(count(dm, 'generation_complete')).toBe(3));
    await vi.waitFor(async () => expect(await words(gameId)).not.toBe(''));
    waiting.push(await words(gameId));
    await look();

    // The DM's own stream did carry them, so that this test would notice.
    expect(dm.heard()).toContain(waiting[3]);
    expect(dm.heard()).toContain('SECRET draft');

    const everything = [...received, table.heard()].join('\n');
    expect(everything).toContain('Aldric waits.');
    expect(everything).not.toContain('SECRET');
    for (const beat of waiting) {
      expect(beat).not.toBe('');
      expect(everything).not.toContain(beat);
    }

    // Not a list of known secrets, but of everything that is sent at all
    const last = JSON.parse(received[received.length - 1]!) as PlayersScreen;
    expect(last).toEqual({
      narration: ['Aldric waits.'],
      avatars: expect.any(Array),
      scene: { id: scene.id, name: 'The broken cart', sceneType: null },
      area: { id: 'default-area', name: 'The Crossroads', description: expect.any(String) },
    });
    for (const member of last.avatars) {
      expect(Object.keys(member).sort()).toEqual(['health', 'id', 'maxHealth', 'name', 'role']);
    }
    const messages = table.heard().split('\n\n').filter(Boolean);
    expect(messages.length).toBeGreaterThan(1);
    expect(new Set(messages)).toEqual(new Set(['event: view_changed\ndata: {"type":"view_changed"}']));
  });
});
