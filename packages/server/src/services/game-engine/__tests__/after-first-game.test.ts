/**
 * What the first game with the real storyteller got wrong. The answers are recorded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { CanonicalEvent, GameState } from '@reckoning/shared';
import { runMigrations } from '../../../db/index.js';
import { AreaRepository, EventRepository } from '../../../db/repositories/index.js';
import type { AIProvider } from '../../ai/types.js';
import { BroadcastManager } from '../../sse/index.js';
import { GameEngine } from '../index.js';

const PEDDLER = 'crossroads-peddler';

const question = {
  eventType: 'party_dialogue',
  content: 'Bram glances at Tamsin. "Tell us which way it went and we\'ll call the bandage even."',
  speaker: 'Bram',
  metadata: {
    action: 'persuade',
    actor: { type: 'character', id: 'bram' },
    targets: [{ type: 'npc', id: PEDDLER }],
    witnesses: [{ type: 'character', id: 'mira' }, { type: 'character', id: 'aldric' }],
    tags: ['negotiation'],
  },
};

describe('after the first game with the real storyteller', () => {
  let db: Database.Database;
  let engine: GameEngine;
  let broadcaster: BroadcastManager;
  let game: GameState;
  let ids: Record<string, string>;

  function engineWith(aiProvider: AIProvider): GameEngine {
    return new GameEngine({ db, aiProvider, broadcaster });
  }

  function answering(execute: AIProvider['execute']): AIProvider {
    return { name: 'recorded', isAvailable: async () => true, execute };
  }

  const recorded = (beat: unknown): AIProvider => answering(
    async () => ({ ok: true, value: { content: JSON.stringify(beat), durationMs: 1 } }));

  const saved = (): CanonicalEvent[] => new EventRepository(db).findByGame(game.id);

  beforeEach(async () => {
    db = new Database(':memory:');
    runMigrations(db);
    broadcaster = new BroadcastManager();
    engine = engineWith(recorded(question));
    game = await engine.startGame('Aldric', undefined, [{ name: 'Mira' }, { name: 'Bram' }]);
    await engine.setPlaybackMode(game.id, 'paused');
    const everyone = db.prepare('SELECT id, name FROM characters').all() as Array<{ id: string; name: string }>;
    ids = Object.fromEntries(everyone.map(({ id, name }) => [name, id]));
  });

  afterEach(() => {
    db.close();
  });

  describe('accepting a beat', () => {
    it.each([
      ['ACCEPT', () => engine.submit(game.id, { type: 'ACCEPT' })],
      ['EDIT', () => engine.submit(game.id, { type: 'EDIT', content: 'Bram asks again.' })],
      ['inject', () => engine.inject(game.id, 'Rain begins to fall.', 'narration')],
    ])('does not wait for the next one after %s', async (_, act) => {
      await engine.generateNext(game.id, { type: 'dm_continuation' });
      await engine.setPlaybackMode(game.id, 'auto');
      let answer = (): void => {};
      const told = vi.spyOn(broadcaster, 'broadcast');
      vi.spyOn(engine['pipeline'], 'generate').mockImplementation(() => new Promise(resolve => {
        answer = () => resolve({ ok: true, value: {
          id: 'next', generationType: 'dm_continuation', eventType: 'narration', content: 'Next.', metadata: {},
        } });
      }));

      const event = await act();

      expect(saved().map(({ id }) => id)).toEqual([event!.id]);
      expect(engine.getEditorState(game.id).status).toBe('generating');
      expect(told).toHaveBeenCalledWith(game.id, expect.objectContaining({ type: 'generation_started' }));
      expect(engine.getPendingContent(game.id)).toBeNull();

      answer();
      await engine.nextBeat(game.id);
      expect(engine.getPendingContent(game.id)?.content).toBe('Next.');
    });

    it('tells the DM when the next one cannot be asked for', async () => {
      await engine.generateNext(game.id, { type: 'dm_continuation' });
      await engine.setPlaybackMode(game.id, 'auto');
      vi.spyOn(engine, 'generateNext').mockRejectedValue(new Error('Out of ink'));
      const told = vi.spyOn(broadcaster, 'broadcast');

      await engine.submit(game.id, { type: 'ACCEPT' });
      await engine.nextBeat(game.id);

      expect(told).toHaveBeenCalledWith(game.id, { type: 'generation_error', error: 'Out of ink' });
    });
  });

  describe('a short name in the words of the DM', () => {
    it.each([
      ['Aldric confesses to Tamsin that he took the cart.', 'confess', 'Aldric'],
      ['Mira steals the buckle from Tamsin while Bram looks away.', 'steal', 'Mira'],
      ['You help Tamsin to her feet.', 'help', 'Aldric'],
    ])('is the target of "%s"', async (content, action, who) => {
      await engine.inject(game.id, content, 'narration');
      expect(saved()[0]).toMatchObject({
        eventType: 'party_action', action, actorId: ids[who], targetType: 'npc', targetId: PEDDLER,
      });
      expect(saved()[0]!.witnesses).not.toContain(PEDDLER);
    });

    it.each([
      ['Tamsin steals the buckle from Mira.', 'steal', 'Mira'],
      ['Tamsin the Peddler helps Bram into the cart.', 'help', 'Bram'],
    ])('is the actor of "%s"', async (content, action, whom) => {
      await engine.inject(game.id, content, 'narration');
      expect(saved()[0]).toMatchObject({
        eventType: 'npc_action', action, actorType: 'npc', actorId: PEDDLER, targetId: ids[whom],
      });
      expect(saved()[0]!.witnesses).not.toContain(PEDDLER);
    });

    it('is the actor or the target of a beat the DM edits', async () => {
      await engine.generateNext(game.id, { type: 'dm_continuation' });
      await engine.submit(game.id, { type: 'EDIT', content: 'Tamsin threatens Bram with a hook.' });
      await engine.generateNext(game.id, { type: 'dm_continuation' });
      await engine.submit(game.id, { type: 'EDIT', content: 'Aldric helps Tamsin fold her awning.' });

      expect(saved()).toEqual([
        expect.objectContaining({ eventType: 'npc_dialogue', action: 'threaten', actorId: PEDDLER, targetId: ids.Bram }),
        expect.objectContaining({ eventType: 'party_dialogue', action: 'help', actorId: game.playerId, targetId: PEDDLER }),
      ]);
      expect(saved()[0]!.speaker).toBeUndefined();
    });

    it('is nobody when two people who are present share it', async () => {
      new AreaRepository(db).createNPC({
        name: 'Tamsin Reed', description: 'A child', currentAreaId: game.currentAreaId, disposition: 'neutral',
      });
      await engine.inject(game.id, 'Aldric helps Tamsin to her feet.', 'narration');
      expect(saved()[0]).toMatchObject({ action: 'help', actorId: game.playerId });
      expect(saved()[0]!.targetId).toBeUndefined();

      await engine.inject(game.id, 'Aldric helps Tamsin the Peddler to her feet.', 'narration');
      expect(saved()[1]).toMatchObject({ targetId: PEDDLER });
    });

    it.each([
      ['Aldric helps Mira. "Look out, Tamsin!" Bram cries.', 'Aldric'],
      ['Tamsin watches. Bram steals the buckle.', 'Bram'],
      ['Tamsin\'s mule brays as Bram steals the buckle.', 'Bram'],
      ['When Bram steals the buckle, Tamsin shouts.', 'Bram'],
    ])('does not make a bystander the actor of "%s"', async (content, who) => {
      await engine.inject(game.id, content, 'party_action');
      expect(saved()[0]).toMatchObject({ actorId: ids[who] });
    });

    it.each([
      ['Tamsin steals Mira\'s purse.', { eventType: 'npc_action', action: 'steal', actorId: PEDDLER }],
      ['The road ends here. You step into view, and Tamsin looks up.', { eventType: 'narration' }],
    ])('is seen when the DM rewrites the opening scene as "%s"', async (content, expected) => {
      engine = engineWith(recorded({
        eventType: 'narration', speaker: null,
        content: 'The road ends where strangers meet. You step into view, and Tamsin looks up.',
        metadata: { action: 'enter_location', actor: { type: 'player', id: 'player' } },
      }));
      await engine.generateNext(game.id, { type: 'narration' });
      await engine.submit(game.id, { type: 'EDIT', content });
      expect(saved()[0]).toMatchObject({ actorId: game.playerId, ...expected });
    });

    it.each([
      ['Tamsin watches. A wolf kills a sheep.'],
      ['Rain begins to fall on Tamsin.'],
    ])('does not make a deed of "%s"', async content => {
      await engine.inject(game.id, content, 'narration');
      expect(saved()[0]).toMatchObject({ eventType: 'narration', actorType: 'system' });
    });

    it.each([
      ['Aldric helps Mira while Tamsin watches.', undefined],
      ['Aldric tells the truth. "Tamsin, I took the cart."', PEDDLER],
      ['Aldric steals the buckle while Tamsin sleeps.', PEDDLER],
    ])('is a target only when the deed is done to them in "%s"', async (content, target) => {
      await engine.inject(game.id, content, 'narration');
      expect(saved()[0]!.targetId).toBe(target);
    });

    it('is found in a long text without reading it over and over', async () => {
      const long = `${'The river runs past the old mill and the reeds whisper. '.repeat(80)}Tamsin helps Mira up.`;
      const read = vi.spyOn(engine['eventBuilder'], 'inferAction');
      await engine.inject(game.id, long, 'npc_action');
      const lengths = read.mock.calls.map(([words]) => words.length);
      expect(lengths.reduce((sum, length) => sum + length, 0)).toBeLessThan(20 * long.length);
      expect(saved()[0]).toMatchObject({ actorId: PEDDLER, targetId: ids.Mira });
    });

    it('is not found in a word that only looks like it', async () => {
      new AreaRepository(db).createNPC({
        name: 'Will the Smith', description: 'A smith', currentAreaId: game.currentAreaId, disposition: 'neutral',
      });
      await engine.inject(game.id, 'Aldric swears that he will help the stranger.', 'party_action');
      expect(saved()[0]!.targetId).toBeUndefined();
    });
  });

  describe('a waiting beat after the server restarted', () => {
    const wait = async (): Promise<GameEngine> => {
      await engine.generateNext(game.id, { type: 'dm_continuation' });
      return engineWith(recorded(question));
    };

    it('is the same beat', async () => {
      const restarted = await wait();
      expect(restarted.getPendingContent(game.id)).toEqual(engine.getPendingContent(game.id));
      expect(restarted.getPendingContent(game.id)?.metadata.speaker).toBe('Bram');
    });

    it('can be accepted, and keeps who did what and who saw it', async () => {
      const restarted = await wait();
      await restarted.submit(game.id, { type: 'ACCEPT' });
      expect(saved()[0]).toMatchObject({
        content: question.content, eventType: 'party_dialogue', action: 'persuade', actorId: ids.Bram, targetId: PEDDLER,
      });
      expect([...saved()[0]!.witnesses].sort()).toEqual([ids.Mira, game.playerId].sort());
      expect(restarted.getPendingContent(game.id)).toBeNull();
    });

    it('can be accepted when an older version saved only its words', async () => {
      db.exec('DROP TABLE editor_state');
      db.exec(`CREATE TABLE editor_state (
        game_id TEXT PRIMARY KEY REFERENCES games(id), pending_content TEXT, edited_content TEXT,
        status TEXT DEFAULT 'empty', updated_at TEXT DEFAULT (datetime('now')))`);
      db.prepare("INSERT INTO editor_state (game_id, pending_content, status) VALUES (?, ?, 'editing')")
        .run(game.id, 'Aldric helps Tamsin to her feet.');
      runMigrations(db);

      const restarted = engineWith(recorded(question));
      expect(restarted.getPendingContent(game.id)?.content).toBe('Aldric helps Tamsin to her feet.');
      await restarted.submit(game.id, { type: 'ACCEPT' });
      expect(saved()[0]).toMatchObject({ action: 'help', actorId: game.playerId, targetId: PEDDLER });
      expect(saved()[0]!.witnesses).toHaveLength(2);
    });

    it('is gone once another one was asked for', async () => {
      await engine.generateNext(game.id, { type: 'dm_continuation' });
      const failing = engineWith(answering(async () => (
        { ok: false, error: { code: 'TIMEOUT', message: 'Too late', retryable: true } })));
      await failing.submit(game.id, { type: 'REGENERATE' });
      expect(engineWith(recorded(question)).getPendingContent(game.id)).toBeNull();
    });
  });
});
