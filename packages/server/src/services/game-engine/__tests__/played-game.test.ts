/**
 * A game played from the first scene with the built-in mock storyteller.
 *
 * Habits, memories and the trial are all read from saved beats, so these tests
 * follow a beat from the storyteller, through the DM, into each of them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { CanonicalEvent, GameState } from '@reckoning/shared';
import { runMigrations } from '../../../db/index.js';
import { EventRepository } from '../../../db/repositories/index.js';
import { MockAIProvider } from '../../ai/mock-provider.js';
import type { AIProvider } from '../../ai/types.js';
import { PatternObserver } from '../../chronicle/pattern-observer.js';
import { buildTrialTestimony } from '../../chronicle/testimony.js';
import { BroadcastManager } from '../../sse/index.js';
import { GameEngine } from '../index.js';

describe('a played game', () => {
  let db: Database.Database;
  let engine: GameEngine;

  function engineWith(aiProvider: AIProvider): GameEngine {
    return new GameEngine({ db, aiProvider, broadcaster: new BroadcastManager() });
  }

  function storyteller(beat: Record<string, unknown>): AIProvider {
    return {
      name: 'scripted',
      execute: async () => ({ ok: true, value: { content: JSON.stringify(beat), durationMs: 1 } }),
      isAvailable: async () => true,
    };
  }

  function savedBeats(gameId: string): CanonicalEvent[] {
    return new EventRepository(db).findByGame(gameId);
  }

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    engine = engineWith(new MockAIProvider());
  });

  afterEach(() => {
    db.close();
  });

  it('offers the next beat each time one is accepted', async () => {
    const game = await engine.startGame('Aldric');
    await engine.generateNext(game.id);

    for (let beat = 1; beat <= 3; beat++) {
      const offered = engine.getPendingContent(game.id);
      expect(offered, `beat ${beat} was not offered`).not.toBeNull();
      await engine.submit(game.id, { type: 'ACCEPT' });
      await engine.nextBeat(game.id);
      expect(engine.getPendingContent(game.id)?.id).not.toBe(offered!.id);
    }

    expect(savedBeats(game.id)).toHaveLength(3);
    expect(engine.getPendingContent(game.id)).not.toBeNull();
  });

  it('keeps the playback mode of a game saved before the server restarted', async () => {
    const game = await engine.startGame('Aldric');
    await engine.setPlaybackMode(game.id, 'paused');

    const restarted = engineWith(new MockAIProvider());
    await restarted.generateNext(game.id);
    await restarted.submit(game.id, { type: 'ACCEPT' });
    expect(restarted.getPendingContent(game.id)).toBeNull();

    await restarted.setPlaybackMode(game.id, 'auto');
    const again = engineWith(new MockAIProvider());
    await again.generateNext(game.id);
    await again.submit(game.id, { type: 'ACCEPT' });
    await again.nextBeat(game.id);
    expect(again.getPendingContent(game.id)).not.toBeNull();
  });

  it('saves who acted, what they did and who saw it with each accepted beat', async () => {
    const game = await engine.startGame('Aldric');
    await engine.generateNext(game.id);
    for (let beat = 0; beat < 3; beat++) {
      await engine.submit(game.id, { type: 'ACCEPT' });
      await engine.nextBeat(game.id);
    }

    for (const beat of savedBeats(game.id)) {
      expect(beat).toMatchObject({ actorType: 'player', actorId: game.playerId });
      expect(beat.action, beat.content).toBeTruthy();
      expect(beat.witnesses.length, beat.content).toBeGreaterThan(0);
      expect(beat.witnesses, 'nobody witnesses their own deed').not.toContain(game.playerId);
    }
  });

  it('gives habits and the trial something from the game', async () => {
    const game = await engine.startGame('Aldric');
    await engine.generateNext(game.id);
    for (let beat = 0; beat < 3; beat++) {
      await engine.submit(game.id, { type: 'ACCEPT' });
      await engine.nextBeat(game.id);
    }

    const events = new EventRepository(db);
    expect(new PatternObserver(events).getPlayerPatterns(game.id, game.playerId).totalEvents).toBe(3);

    const deeds = events.findByActor(game.id, 'player', game.playerId);
    const { testimony } = await buildTrialTestimony(db, game.id, game.playerId, deeds);
    expect(testimony.length).toBeGreaterThan(0);
    expect(testimony[0]!.content).toContain('I saw how you put your shoulder to the wheel until it rolls free.');
  });

  it('lets companions chosen for the new game witness and testify', async () => {
    const game = await engine.startGame('Aldric', undefined, [
      { name: 'Mira', class: 'Healer', description: 'Counts every debt.' },
    ]);
    await engine.generateNext(game.id);
    await engine.submit(game.id, { type: 'ACCEPT' });

    const deeds = savedBeats(game.id);
    const { testimony } = await buildTrialTestimony(db, game.id, game.playerId, deeds);
    expect(testimony.map(witness => witness.npcName)).toContain('Mira');
    expect(testimony.map(witness => witness.npcName)).not.toContain('Aldric');
  });

  describe('with a storyteller that describes the deed', () => {
    const mercy = {
      eventType: 'party_action',
      content: 'Aldric lowers the blade and lets the bandit run.',
      speaker: 'Aldric',
      metadata: {
        action: 'spare_enemy',
        actor: { type: 'player', id: 'player' },
        targets: [{ type: 'npc', id: 'bandit' }],
        tags: ['moral_choice'],
      },
    };

    it('saves the target, speaker and tags too', async () => {
      engine = engineWith(storyteller(mercy));
      const game = await engine.startGame('Aldric');
      await engine.generateNext(game.id);
      await engine.submit(game.id, { type: 'ACCEPT' });

      expect(savedBeats(game.id)[0]).toMatchObject({
        action: 'spare_enemy',
        actorId: game.playerId,
        targetType: 'npc',
        targetId: 'bandit',
        speaker: 'Aldric',
        tags: expect.arrayContaining(['moral_choice', 'mercy']),
      });
    });

    it('records the deed the DM wrote, not the one that was offered', async () => {
      engine = engineWith(storyteller(mercy));
      const game = await engine.startGame('Aldric');
      await engine.generateNext(game.id);
      await engine.submit(game.id, { type: 'EDIT', content: 'Aldric killed the bandit.' });

      const [beat] = savedBeats(game.id);
      expect(beat).toMatchObject({ action: 'kill', actorId: game.playerId });
      expect(beat!.tags).not.toContain('mercy');
      expect(beat!.witnesses.length).toBeGreaterThan(0);
    });

    it.each([
      ['Mira killed the bandit.', 'Mira'],
      ['You killed the bandit while Mira watched.', 'the player'],
    ])('blames the right person when the DM writes "%s"', async (content, who) => {
      engine = engineWith(storyteller(mercy));
      const game = await engine.startGame('Aldric', undefined, [{ name: 'Mira' }]);
      const { id: miraId } = db.prepare("SELECT id FROM characters WHERE name = 'Mira'").get() as { id: string };
      await engine.generateNext(game.id);
      await engine.submit(game.id, { type: 'EDIT', content });

      const [beat] = savedBeats(game.id);
      expect(beat).toMatchObject(who === 'Mira'
        ? { actorType: 'character', actorId: miraId }
        : { actorType: 'player', actorId: game.playerId });
      expect(beat!.witnesses).toContain(who === 'Mira' ? game.playerId : miraId);
      expect(beat!.witnesses).not.toContain(who === 'Mira' ? miraId : game.playerId);
    });

    it('credits the player when "you" act on a companion', async () => {
      engine = engineWith(storyteller({ eventType: 'party_action', content: 'You helped Mira to her feet.' }));
      const game = await engine.startGame('Aldric', undefined, [{ name: 'Mira' }]);
      await engine.generateNext(game.id);
      await engine.submit(game.id, { type: 'ACCEPT' });

      expect(savedBeats(game.id)[0]).toMatchObject({ action: 'help', actorType: 'player', actorId: game.playerId });
    });

    it('keeps the offered deed when the DM only rewords it', async () => {
      engine = engineWith(storyteller(mercy));
      const game = await engine.startGame('Aldric');
      await engine.generateNext(game.id);
      await engine.submit(game.id, { type: 'EDIT', content: 'Aldric lowers his blade. The bandit runs.' });

      expect(savedBeats(game.id)[0]).toMatchObject({ action: 'spare_enemy', targetId: 'bandit' });
    });

    it('believes the storyteller when nobody saw it', async () => {
      engine = engineWith(storyteller({ ...mercy, metadata: { ...mercy.metadata, witnesses: [] } }));
      const game = await engine.startGame('Aldric');
      await engine.generateNext(game.id);
      await engine.submit(game.id, { type: 'ACCEPT' });

      expect(savedBeats(game.id)[0]!.witnesses).toEqual([]);
    });
  });

  it('still plays a game saved before the player\'s character shared the player\'s ID', async () => {
    const game = await engine.startGame('Aldric');
    db.prepare("UPDATE characters SET id = 'older-character' WHERE role = 'player'").run();
    new EventRepository(db).create({
      gameId: game.id, turn: 0, eventType: 'narration', content: 'An older beat.',
      locationId: game.currentAreaId, witnesses: [],
    });

    const reopened = engineWith(new MockAIProvider());
    await reopened.generateNext(game.id);
    await reopened.submit(game.id, { type: 'ACCEPT' });

    const [older, newer] = savedBeats(game.id);
    expect(older).toMatchObject({ content: 'An older beat.', witnesses: [] });
    expect(newer).toMatchObject({ actorType: 'player', actorId: game.playerId });
    expect(newer!.witnesses.length).toBeGreaterThan(0);
    expect(newer!.witnesses).not.toContain('older-character');
  });

  it('can ask again when the storyteller fails to write the opening scene', async () => {
    let fails = true;
    const mock = new MockAIProvider();
    engine = engineWith({
      name: 'unreliable',
      isAvailable: async () => true,
      execute: async request => fails
        ? { ok: false, error: { code: 'TIMEOUT', message: 'Request timed out', retryable: true } }
        : mock.execute(request),
    });
    const game = await engine.startGame('Aldric');
    await engine.generateNext(game.id);
    expect(engine.getPendingContent(game.id)).toBeNull();

    fails = false;
    await engine.submit(game.id, { type: 'REGENERATE' });
    expect(engine.getPendingContent(game.id)).not.toBeNull();
  });

  describe('with an answer recorded from the real storyteller', () => {
    const recorded = {
      eventType: 'party_dialogue',
      content: 'Bram glances at Tamsin. "Tell us which way it went and we\'ll call the bandage even. Lie to us, and the next person might be less patient."',
      speaker: 'Bram',
      metadata: {
        action: 'persuade',
        actor: { type: 'character', id: 'bram' },
        targets: [{ type: 'npc', id: 'crossroads-peddler' }],
        witnesses: [
          { type: 'character', id: 'mira' },
          { type: 'character', id: 'aldric' },
          { type: 'npc', id: 'crossroads-peddler' },
        ],
        tags: ['negotiation', 'wagon'],
      },
    };
    let game: GameState;
    let ids: Record<string, string>;
    let asked: string[];

    beforeEach(async () => {
      asked = [];
      const answers = storyteller(recorded);
      engine = engineWith({
        ...answers,
        execute: async request => { asked.push(request.prompt); return answers.execute(request); },
      });
      game = await engine.startGame('Aldric', undefined, [{ name: 'Mira' }, { name: 'Bram' }]);
      await engine.setPlaybackMode(game.id, 'paused');
      const everyone = db.prepare('SELECT id, name FROM characters').all() as Array<{ id: string; name: string }>;
      ids = Object.fromEntries(everyone.map(({ id, name }) => [name, id]));
      await engine.generateNext(game.id, { type: 'dm_continuation' });
    });

    it('keeps who acted and who saw it', async () => {
      await engine.submit(game.id, { type: 'ACCEPT' });

      expect(savedBeats(game.id)[0]).toMatchObject({
        action: 'persuade', actorType: 'character', actorId: ids.Bram, targetId: 'crossroads-peddler',
      });
      expect([...savedBeats(game.id)[0]!.witnesses].sort()).toEqual([ids.Mira, game.playerId].sort());
    });

    it('saves what the DM made the player do instead', async () => {
      await engine.submit(game.id, {
        type: 'EDIT',
        content: 'Aldric quiets Bram and tells Tamsin that he took the cart. He confesses it plainly.',
      });

      expect(savedBeats(game.id)[0]).toMatchObject({ action: 'confess', actorType: 'player', actorId: game.playerId });
      expect(savedBeats(game.id)[0]!.tags).not.toContain('negotiation');
    });

    it('believes the storyteller about the deed when the DM only rewords it', async () => {
      await engine.submit(game.id, {
        type: 'EDIT',
        content: 'Bram looks at Tamsin. "Tell us which way it went and we\'ll call the bandage even."',
      });

      expect(savedBeats(game.id)[0]).toMatchObject({ action: 'persuade', actorId: ids.Bram });
    });

    it('tells the storyteller who the player is and lets others answer', () => {
      expect(asked[0]).toMatch(/- Aldric: .*the player's character/);
      expect(asked[0]).not.toMatch(/- Bram: .*the player's character/);
      expect(asked[0]).toContain('"npc_dialogue"');
      expect(asked[0]).toContain("Only the player answers for the player's character");
    });

    it('tells the storyteller who arrives with the player, and what everyone is called in the game', async () => {
      await engine.generateNext(game.id, { type: 'narration' });
      expect(asked[1]).toContain("The Party: Aldric (the player's character), Mira, Bram");
      expect(asked[1]).toContain('(id: default-area)');
      expect(asked[1]).toContain('Tamsin the Peddler (neutral, id: crossroads-peddler)');
    });
  });

  it('keeps everyone a deed was done to, as recorded in a real opening scene', async () => {
    engine = engineWith(storyteller({
      eventType: 'narration',
      content: 'Tamsin the Peddler looks up as you arrive, and offers a thin smile.',
      speaker: null,
      metadata: {
        action: 'enter_location',
        actor: { type: 'player', id: 'party' },
        targets: [{ type: 'area', id: 'the_crossroads' }, { type: 'npc', id: 'tamsin_the_peddler' }],
        witnesses: [],
      },
    }));
    const game = await engine.startGame('Aldric');
    await engine.generateNext(game.id);
    await engine.submit(game.id, { type: 'ACCEPT' });

    expect(savedBeats(game.id)[0]).toMatchObject({ actorId: game.playerId, witnesses: ['crossroads-peddler'] });
  });

  it.each([
    ['Aldric helps Tamsin to her feet and presses ten silver into her hand.', 'help', 'Aldric'],
    ['Rain begins to fall. You help Mira into the cart.', 'help', 'Aldric'],
    ['Mira steals the buckle.', 'steal', 'Mira'],
  ])('counts the deed when the DM injects "%s"', async (content, action, who) => {
    const game = await engine.startGame('Aldric', undefined, [{ name: 'Mira' }]);
    // The editor sends what the DM writes as narration, whatever it is about.
    await engine.inject(game.id, content, 'narration');

    const { id } = db.prepare('SELECT id FROM characters WHERE name = ?').get(who) as { id: string };
    expect(savedBeats(game.id)[0]).toMatchObject({ eventType: 'party_action', action, actorId: id });
  });

  it.each([
    'Rain begins to fall on the crossroads.',
    'You see smoke in the east.',
    'A wolf kills a sheep while Aldric sleeps.',
  ])('leaves it a narration when the DM injects "%s"', async content => {
    const game = await engine.startGame('Aldric');
    await engine.inject(game.id, content, 'narration');
    expect(savedBeats(game.id)[0]).toMatchObject({ eventType: 'narration', actorType: 'system' });
  });

  it('says what went wrong and how to go on when an answer is late', async () => {
    const broadcaster = new BroadcastManager();
    const told = vi.spyOn(broadcaster, 'broadcast');
    engine = new GameEngine({ db, broadcaster, aiProvider: {
      name: 'late',
      isAvailable: async () => true,
      execute: async () => ({ ok: false, error: { code: 'TIMEOUT', message: 'Please run /login', retryable: true } }),
    } });
    const game = await engine.startGame('Aldric');
    await engine.generateNext(game.id);

    expect(told).toHaveBeenCalledWith(game.id, {
      type: 'generation_error',
      error: 'Please run /login. Use Regenerate to ask again, or Inject to write your own.',
    });
    expect(engine.getEditorState(game.id).status).toBe('idle');
  });

  it('does not stay on "Generating" when asking the storyteller fails', async () => {
    const game = await engine.startGame('Aldric');
    db.prepare('DELETE FROM npcs').run();
    // Nobody is there to respond, so not even the prompt can be written.
    await engine.generateNext(game.id, { type: 'npc_response' });
    expect(engine.getEditorState(game.id).status).toBe('idle');
  });

  it('does not stay on "Generating" when the server stopped before the answer came', async () => {
    let asked = (): void => {};
    const waiting = new Promise<void>(resolve => { asked = resolve; });
    engine = engineWith({
      name: 'endless',
      isAvailable: async () => true,
      execute: () => { asked(); return new Promise(() => {}); },
    });
    const game = await engine.startGame('Aldric');
    void engine.generateNext(game.id);
    await waiting;
    expect(engine.getEditorState(game.id).status).toBe('generating');

    const restarted = engineWith(new MockAIProvider());
    expect(restarted.getEditorState(game.id).status).toBe('idle');
  });

  it('keeps who saw a beat the DM injects', async () => {
    const game = await engine.startGame('Aldric');
    await engine.inject(game.id, 'Aldric helped an old man to his feet.', 'party_action');

    const [beat] = savedBeats(game.id);
    expect(beat).toMatchObject({ action: 'help', actorType: 'player', actorId: game.playerId });
    expect(beat!.witnesses.length).toBeGreaterThan(0);
  });
});
