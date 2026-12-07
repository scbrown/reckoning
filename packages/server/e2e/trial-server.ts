import Fastify from 'fastify';
import { getDatabase } from '../src/db/index.js';
import { AreaRepository } from '../src/db/repositories/area-repository.js';
import { GameRepository } from '../src/db/repositories/game-repository.js';
import { EventRepository } from '../src/db/repositories/event-repository.js';
import { PixelsrcProjectManager } from '../src/services/pixelsrc/project.js';
import { MemoryJournalRepository } from '../src/db/repositories/memory-journal-repository.js';
import memoryRoutes from '../src/routes/memory.js';
import { chronicleRoutes } from '../src/routes/chronicle.js';

const db = getDatabase();
const areas = new AreaRepository(db);
const area = areas.create({ name: 'Court', description: 'A hall of judgment' });
const hostile = areas.createNPC({ name: 'Accuser', description: 'A hostile witness', currentAreaId: area.id, disposition: 'hostile' });
const friendly = areas.createNPC({ name: 'Defender', description: 'A friendly witness', currentAreaId: area.id, disposition: 'friendly' });
const game = new GameRepository(db).create('hero', area.id);
const event = new EventRepository(db).create({ gameId: game.id, turn: 1, eventType: 'party_action',
  content: 'The traveler spared a prisoner.', locationId: area.id,
  witnesses: [hostile.id, friendly.id], actorType: 'player', actorId: 'hero', action: 'spare_enemy' });
const memory = new MemoryJournalRepository(db).create({ gameId: game.id, characterId: hostile.id,
  sourceEventId: event.id, turn: 1, content: 'The traveler threatened the prisoner.',
  distortionType: 'villain_projecting', distortionStrength: 0.8 });
const source = [
  { type: 'palette', name: 'colors', colors: { skin: '#e6b89c', eyes: '#2d4a3e' } },
  { type: 'sprite', name: 'hero', size: [3, 2], palette: 'colors', regions: {
    skin: { rect: [0, 0, 3, 2], z: 0 }, eyes: { points: [[0, 0]], z: 1 } } },
].map(value => JSON.stringify(value)).join('\n');
await new PixelsrcProjectManager().writeFile(game.id, 'src/characters/hero.pxl', source);
const server = Fastify();
await server.register(chronicleRoutes, { prefix: '/api/chronicle' });
await server.register(memoryRoutes, { prefix: '/api/memory' });
server.get('/fixture', async () => ({ gameId: game.id, playerId: 'hero', source, memoryId: memory.id }));
await server.listen({ port: 3187, host: '127.0.0.1' });
