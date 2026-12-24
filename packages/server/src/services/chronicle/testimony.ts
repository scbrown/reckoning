import type Database from 'better-sqlite3';
import type { CanonicalEvent, TrialPresentation, TrialTestimony } from '@reckoning/shared/game';
import { PixelsrcProjectManager } from '../pixelsrc/project.js';
import { PixelsrcRenderer } from '../pixelsrc/renderer.js';
import { MemoryJournalRepository } from '../../db/repositories/memory-journal-repository.js';
import { EventBuilder } from '../events/index.js';
import { NEGATIVE_ACTIONS } from './trial.js';

/** The longest a witness speaks about one deed */
const MAX_ACCOUNT = 200;

/** How the person a deed was done to tells of it, after the name of who did it */
const DONE_TO_ME: Readonly<Record<string, string>> = {
  spare_enemy: 'spared me',
  show_mercy: 'showed me mercy',
  forgive: 'forgave me',
  heal_enemy: 'tended my wounds',
  release_prisoner: 'set me free',
  attack_first: 'attacked me first',
  threaten: 'threatened me',
  torture: 'tortured me',
  tell_truth: 'told me the truth',
  confess: 'confessed to me',
  reveal_secret: 'told me a secret',
  keep_promise: 'kept a promise to me',
  lie: 'lied to me',
  deceive: 'deceived me',
  break_promise: 'broke a promise to me',
  withhold_info: 'kept something from me',
  help: 'helped me',
  betray: 'betrayed me',
  befriend: 'became my friend',
  insult: 'insulted me',
  intimidate: 'frightened me',
  persuade: 'talked me into something',
  bribe: 'tried to bribe me',
  steal: 'stole from me',
};

const words = new EventBuilder();

/** Everyone who saw a deed of the character, or whom it was done to, can give an account of it. */
export async function buildTrialTestimony(
  db: Database.Database, gameId: string, playerId: string, events: CanonicalEvent[]
): Promise<Pick<TrialPresentation, 'testimony' | 'portrait'>> {
  const testimony: TrialTestimony[] = [];
  const memories = new MemoryJournalRepository(db);
  const character = db.prepare('SELECT name FROM characters WHERE id = ?').get(playerId) as
    { name: string } | undefined;
  const accused = character?.name ?? 'The accused';

  const dead = new Set(events
    .filter(({ action }) => action === 'kill' || action === 'execute').map(({ targetId }) => targetId));
  const wasDoneTo = (event: CanonicalEvent, id: string): boolean =>
    event.targetId === id && !words.isUnseen(event.content);
  const involved = events.flatMap(event => event.targetId ? [...event.witnesses, event.targetId] : event.witnesses);

  for (const id of new Set(involved)) {
    if (id === playerId || dead.has(id)) continue;
    // Someone met on the way, or a companion of the accused.
    const npc = db.prepare(`
      SELECT name, disposition FROM npcs WHERE id = ?
      UNION ALL SELECT name, 'friendly' FROM characters WHERE id = ?
    `).get(id, id) as
      { name: string; disposition: 'hostile' | 'neutral' | 'friendly' } | undefined;
    if (!npc) continue;
    const known = events.filter(event => event.witnesses.includes(id) || wasDoneTo(event, id));
    if (!known.length) continue;
    const journal = memories.findByCharacter(gameId, id);
    const accounts = known.map(event => {
      const written = journal.filter(memory => memory.sourceEventId === event.id);
      if (written.length) return written.map(memory => memory.dmOverride ?? memory.content).join(' ');
      return wasDoneTo(event, id) ? tellAsMyOwn(event, accused) : tellWhatISaw(event, accused);
    });
    const hostile = npc.disposition === 'hostile';
    const wronged = known.some(event => wasDoneTo(event, id) && NEGATIVE_ACTIONS.has(event.action ?? ''));
    testimony.push({
      npcId: id, npcName: npc.name, disposition: npc.disposition,
      side: hostile || wronged ? 'prosecution' : 'defense',
      trustLevel: hostile ? 0.2 : npc.disposition === 'friendly' ? 0.8 : 0.5,
      content: accounts.join('\n'),
      portraitVariant: {
        name: `witness_memory_${testimony.length}`,
        palette: hostile
          ? { skin: '#bc7180', eyes: '#ef3535', clothing: '#542f55' }
          : { skin: '#f6d7aa', eyes: '#55b8ca', clothing: '#416f9e' },
      },
    });
  }
  const project = new PixelsrcProjectManager();
  const path = `src/characters/${playerId}.pxl`;
  if (!await project.fileExists(gameId, path)) return { testimony };
  const source = await project.readFile(gameId, path);
  const renderer = new PixelsrcRenderer();
  await renderer.init();
  const spriteName = renderer.listSprites(source)[0];
  if (!spriteName) return { testimony };
  return { testimony, portrait: { characterId: playerId, characterName: accused, source, spriteName } };
}

function tellAsMyOwn(event: CanonicalEvent, accused: string): string {
  const phrase = event.action && DONE_TO_ME[event.action];
  const told = whereTheDeedIsTold(event, accused);
  if (!phrase) return `This was done to me: “${told}”`;
  return `${addressesTheAccused(told) ? 'You' : accused} ${phrase}.`;
}

function tellWhatISaw(event: CanonicalEvent, accused: string): string {
  const told = whereTheDeedIsTold(event, accused);
  if (told.startsWith(accused)) return `I saw how ${told}`;
  // Only words that are never names can lose their capital.
  return /^(You|The|An?|He|She|They|It|His|Her|Their|Your|At|In|On|As|When|While|After|Before|With|Then)\b/.test(told)
    ? `I saw how ${told[0]!.toLowerCase()}${told.slice(1)}`
    : `I saw this: ${told}`;
}

/**
 * The sentence of the beat in which the accused does the deed, and the next one if both are short.
 */
function whereTheDeedIsTold({ content, action }: CanonicalEvent, accused: string): string {
  const sentences = splitSentences(content);
  const aboutTheAccused = sentences.filter(sentence =>
    addressesTheAccused(sentence) || withoutSpeech(sentence).includes(accused));
  const start = aboutTheAccused.find(sentence => action && words.inferAction(sentence) === action)
    ?? aboutTheAccused[0] ?? sentences[0] ?? content;
  const both = [start, sentences[sentences.indexOf(start) + 1]].filter(Boolean).join(' ');
  if (both.length <= MAX_ACCOUNT) return both;
  if (start.length <= MAX_ACCOUNT) return start;
  return `${start.slice(0, MAX_ACCOUNT).replace(/[\s,;:]+\S*$/, '')}…`;
}

function addressesTheAccused(sentence: string): boolean {
  return /\byou\b/i.test(withoutSpeech(sentence));
}

function withoutSpeech(text: string): string {
  return text.replace(/"[^"]*"|“[^”]*”/g, ' ');
}

/** Split where a sentence ends, but not inside what someone says. */
function splitSentences(content: string): string[] {
  return (content.match(/(?:"[^"]*"|“[^”]*”|[^.!?])+(?:[.!?…]+["”’)]*|$)/g) ?? [])
    .map(sentence => sentence.trim()).filter(Boolean);
}
