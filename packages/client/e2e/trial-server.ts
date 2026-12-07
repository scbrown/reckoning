import Fastify from 'fastify';
import { getDatabase } from '../../server/src/db/index.js';
import { AreaRepository } from '../../server/src/db/repositories/area-repository.js';
import { GameRepository } from '../../server/src/db/repositories/game-repository.js';
import { EventRepository } from '../../server/src/db/repositories/event-repository.js';
import { PixelsrcProjectManager } from '../../server/src/services/pixelsrc/project.js';
import { chronicleRoutes } from '../../server/src/routes/chronicle.js';

const db = getDatabase();
const areas = new AreaRepository(db);
const area = areas.create({ name: 'Court', description: 'A hall of judgment' });
const hostile = areas.createNPC({ name: 'Accuser', description: 'A hostile witness', currentAreaId: area.id, disposition: 'hostile' });
const friendly = areas.createNPC({ name: 'Defender', description: 'A friendly witness', currentAreaId: area.id, disposition: 'friendly' });
const game = new GameRepository(db).create('hero', area.id);
new EventRepository(db).create({ gameId: game.id, turn: 1, eventType: 'party_action',
  content: 'The traveler spared a prisoner.', locationId: area.id,
  witnesses: [hostile.id, friendly.id], actorType: 'player', actorId: 'hero', action: 'spare_enemy' });
const source = [
  { type: 'palette', name: 'colors', colors: { skin: '#e6b89c', eyes: '#2d4a3e' } },
  { type: 'sprite', name: 'hero', size: [3, 2], palette: 'colors', regions: {
    skin: { rect: [0, 0, 3, 2], z: 0 }, eyes: { points: [[0, 0]], z: 1 } } },
].map(value => JSON.stringify(value)).join('\n');
await new PixelsrcProjectManager().writeFile(game.id, 'src/characters/hero.pxl', source);
const server = Fastify();
await server.register(chronicleRoutes, { prefix: '/api/chronicle' });
server.get('/fixture', async () => ({ gameId: game.id, playerId: 'hero', source }));
await server.listen({ port: 3187, host: '127.0.0.1' });
