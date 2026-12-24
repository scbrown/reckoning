import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type { CanonicalEvent, TrialTestimony } from '@reckoning/shared';
import { runMigrations } from '../../../db/index.js';
import {
  AreaRepository, EventRepository, GameRepository, MemoryJournalRepository, PartyRepository,
} from '../../../db/repositories/index.js';
import { buildTrialTestimony } from '../testimony.js';
import { withoutOpeningScene } from '../trial.js';

describe('the testimony at the trial', () => {
  let db: Database.Database;
  let gameId: string;
  let tamsin: string;
  let mira: string;
  let areaId: string;

  /** Something the player did, seen by Mira unless said otherwise. */
  function deed(content: string, more: Partial<CanonicalEvent> = {}): CanonicalEvent {
    return new EventRepository(db).create({
      gameId, turn: 0, eventType: 'party_action', content, locationId: areaId,
      actorType: 'player', actorId: 'hero', witnesses: [mira], ...more,
    });
  }

  async function accounts(events: CanonicalEvent[]): Promise<Record<string, TrialTestimony>> {
    const { testimony } = await buildTrialTestimony(db, gameId, 'hero', events);
    return Object.fromEntries(testimony.map(witness => [witness.npcName, witness]));
  }

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    const areas = new AreaRepository(db);
    areaId = areas.create({ name: 'Ford', description: 'A ford' }).id;
    tamsin = areas.createNPC({
      name: 'Tamsin the Peddler', description: 'Sells pots', currentAreaId: areaId, disposition: 'neutral',
    }).id;
    gameId = new GameRepository(db).create('hero', areaId).id;
    const parties = new PartyRepository(db);
    const party = parties.create(gameId);
    parties.addCharacter(party.id, {
      id: 'hero', name: 'Aldric', description: '', class: 'Adventurer', role: 'player',
    });
    mira = parties.addCharacter(party.id, {
      name: 'Mira', description: '', class: 'Healer', role: 'member',
    }).id;
  });

  afterEach(() => {
    db.close();
  });

  it('says in one or two sentences what was seen of a long beat', async () => {
    const { Mira } = await accounts([deed(
      'Mist lies on the ford. A cart has slipped into the ditch, and its driver curses the mud. '
      + 'You put your shoulder to the wheel until it rolls free. The driver wipes his brow. Far off, a bell rings. '
      + 'He offers you a coin.', { action: 'help' })]);
    expect(Mira!.content).toBe('I saw how you put your shoulder to the wheel until it rolls free. The driver wipes his brow.');
  });

  it('starts where the deed is told, and leaves speech whole', async () => {
    const { Mira } = await accounts([deed(
      'Aldric looks at the river. "Wait. You there!" he calls. Aldric steals the buckle.', { action: 'steal' })]);
    expect(Mira!.content).toBe('I saw how Aldric steals the buckle.');
  });

  it('cuts a sentence that never ends', async () => {
    const { Mira } = await accounts([deed(`You walk ${'and walk '.repeat(100)}home.`)]);
    expect(Mira!.content.length).toBeLessThan(240);
    expect(Mira!.content).toMatch(/walk…$/);
  });

  it('gives each deed its own line', async () => {
    const { Mira } = await accounts([deed('You help the driver.'), deed('Rain falls on the thief you let go.')]);
    expect(Mira!.content.split('\n')).toEqual([
      'I saw how you help the driver.', 'I saw this: Rain falls on the thief you let go.',
    ]);
  });

  it('hears the person the deed was done to, who tells it as their own', async () => {
    const heard = await accounts([deed('Aldric confesses to Tamsin that he took the cart.', {
      action: 'confess', targetType: 'npc', targetId: tamsin,
    })]);
    expect(heard['Tamsin the Peddler']!.content).toBe('Aldric confessed to me.');
    expect(heard.Mira!.content).toBe('I saw how Aldric confesses to Tamsin that he took the cart.');
  });

  it('quotes a deed done to a witness that it has no words for', async () => {
    const heard = await accounts([deed('Aldric searches Tamsin.', {
      action: 'search', targetType: 'npc', targetId: tamsin,
    })]);
    expect(heard['Tamsin the Peddler']!.content).toBe('This was done to me: “Aldric searches Tamsin.”');
  });

  it('lets a wronged person speak for the prosecution', async () => {
    const heard = await accounts([deed('You steal a pot from Tamsin.', {
      action: 'steal', targetType: 'npc', targetId: tamsin,
    })]);
    expect(heard['Tamsin the Peddler']).toMatchObject({ content: 'You stole from me.', side: 'prosecution' });
    expect(heard.Mira!.side).toBe('defense');
  });

  it('does not hear the dead, the accused, or someone who could not know', async () => {
    expect(await accounts([
      deed('Mira falls, and you help her up.', { action: 'help', targetType: 'npc', targetId: tamsin, witnesses: ['hero'] }),
      deed('You killed Tamsin.', { action: 'kill', targetType: 'npc', targetId: tamsin, witnesses: [] }),
    ])).toEqual({});
    expect(await accounts([deed('You steal a pot from Tamsin, unseen.', {
      action: 'steal', targetType: 'npc', targetId: tamsin, witnesses: [],
    })])).toEqual({});
  });

  it('keeps what a witness wrote down, for the deed it is about only', async () => {
    const first = deed('You help the driver.');
    const second = deed('You spare the thief.');
    new MemoryJournalRepository(db).create({
      gameId, characterId: mira, sourceEventId: first.id, turn: 0, content: 'They robbed the driver.',
      distortionType: 'villain_projecting', distortionStrength: 0.8,
    });
    const { Mira } = await accounts([first, second]);
    expect(Mira!.content).toBe('They robbed the driver.\nI saw how you spare the thief.');
  });

  it('leaves out the opening scene, but not a deed the game opens with', () => {
    const opening = deed('You step into view.', { eventType: 'narration', action: 'persuade' });
    const later = deed('You help the driver.');
    expect(withoutOpeningScene([opening, later], opening)).toEqual([later]);
    expect(withoutOpeningScene([later], opening)).toEqual([later]);
    const arrival = deed('The party walks into the ford.', { action: 'enter_location' });
    expect(withoutOpeningScene([arrival], arrival)).toEqual([]);
    expect(withoutOpeningScene([later], later)).toEqual([later]);
    expect(withoutOpeningScene([], undefined)).toEqual([]);
  });
});
