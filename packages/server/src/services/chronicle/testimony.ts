import type Database from 'better-sqlite3';
import type { CanonicalEvent, TrialPresentation, TrialTestimony } from '@reckoning/shared/game';
import { PixelsrcProjectManager } from '../pixelsrc/project.js';
import { PixelsrcRenderer } from '../pixelsrc/renderer.js';
import { MemoryJournalRepository } from '../../db/repositories/memory-journal-repository.js';

/** Only recorded witnesses can give an account of the character's actions. */
export async function buildTrialTestimony(
  db: Database.Database, gameId: string, playerId: string, events: CanonicalEvent[]
): Promise<Pick<TrialPresentation, 'testimony' | 'portrait'>> {
  const testimony: TrialTestimony[] = [];
  const memories = new MemoryJournalRepository(db);
  for (const id of new Set(events.flatMap(event => event.witnesses))) {
    // Someone met on the way, or a companion of the accused.
    const npc = db.prepare(`
      SELECT name, disposition FROM npcs WHERE id = ?
      UNION ALL SELECT name, 'friendly' FROM characters WHERE id = ?
    `).get(id, id) as
      { name: string; disposition: 'hostile' | 'neutral' | 'friendly' } | undefined;
    if (!npc) continue;
    const witnessed = events.filter(event => event.witnesses.includes(id));
    const accounts = memories.findByCharacter(gameId, id)
      .filter(memory => witnessed.some(event => event.id === memory.sourceEventId));
    const hostile = npc.disposition === 'hostile';
    testimony.push({
      npcId: id, npcName: npc.name, disposition: npc.disposition,
      side: hostile ? 'prosecution' : 'defense',
      trustLevel: hostile ? 0.2 : npc.disposition === 'friendly' ? 0.8 : 0.5,
      content: accounts.length ? accounts.map(account => account.dmOverride ?? account.content).join(' ') :
        witnessed.map(event => event.content).join(' '),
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
  const character = db.prepare('SELECT name FROM characters WHERE id = ?').get(playerId) as
    { name: string } | undefined;
  return { testimony, portrait: { characterId: playerId, characterName: character?.name ?? 'The accused', source, spriteName } };
}
