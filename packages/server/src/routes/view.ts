/**
 * View Routes
 *
 * API endpoints for display-only views (party, player, DM).
 * These routes return filtered game state appropriate for each view type.
 */

import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { getDatabase } from '../db/index.js';
import {
  GameRepository,
  CharacterRepository,
  PartyRepository,
  AreaRepository,
  EventRepository,
  SceneRepository,
  TraitRepository,
  RelationshipRepository,
  PerceivedRelationshipRepository,
} from '../db/repositories/index.js';
import { broadcastManager } from '../services/index.js';
import { GameStateFilterService, type FullGameState } from '../services/view-filter/index.js';

// =============================================================================
// Helper Functions
// =============================================================================

function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
  retryable = false
) {
  return reply.status(statusCode).send({
    error: {
      code,
      message,
      retryable,
    },
  });
}

// =============================================================================
// Routes
// =============================================================================

export async function viewRoutes(fastify: FastifyInstance) {
  const db = getDatabase();
  const gameRepo = new GameRepository(db);
  const characterRepo = new CharacterRepository(db);
  const partyRepo = new PartyRepository(db);
  const areaRepo = new AreaRepository(db);
  const sceneRepo = new SceneRepository(db);
  const eventRepo = new EventRepository(db);
  const traitRepo = new TraitRepository(db);
  const relationshipRepo = new RelationshipRepository(db);
  const perceivedRelationshipRepo = new PerceivedRelationshipRepository(db);
  const filterService = new GameStateFilterService(db);

  /**
   * Build full game state from repositories
   * Populates all fields needed for any view type (party, dm, player)
   */
  function buildFullGameState(gameId: string): FullGameState | null {
    const game = gameRepo.findById(gameId);
    if (!game) return null;

    // Get characters (party members)
    const [party] = partyRepo.findByGameId(gameId);
    const characters = party ? characterRepo.findByParty(party.id) : [];
    if (characters.length === 0) {
      // Games from before there were parties have only a player.
      const player = gameRepo.getSession(gameId)?.player;
      if (player) characters.push({ ...player, role: 'player', partyId: party?.id ?? gameId });
    }

    // Get current area with details (including NPCs)
    const currentArea = game.currentAreaId ? areaRepo.findById(game.currentAreaId) : null;

    // Get NPCs in current area
    const npcs = game.currentAreaId ? areaRepo.getNPCsInArea(game.currentAreaId) : [];

    // The scene that was started. Those the DM only planned are 'active' too.
    const currentSceneId = gameRepo.getCurrentSceneId(gameId);
    const currentScene = currentSceneId ? sceneRepo.findById(currentSceneId) : null;

    // Get recent narration (last 20 events)
    const recentEvents = eventRepo.getRecentContext(gameId, 20);
    const recentNarration = recentEvents
      .filter(e => e.eventType !== 'dm_injection')
      .map(e => e.speaker ? `${e.speaker}: ${e.content}` : e.content);

    // Get all traits for this game
    const traits = traitRepo.findByGame(gameId);

    // Get all relationships for this game
    const relationships = relationshipRepo.findByGame(gameId);

    // Get all perceived relationships for this game
    const perceivedRelationships = perceivedRelationshipRepo.findByGame(gameId);

    return {
      game: {
        id: game.id,
        playerId: game.playerId,
        currentAreaId: game.currentAreaId,
        turn: game.turn,
        createdAt: game.createdAt,
        updatedAt: game.updatedAt,
      },
      party: {
        id: party?.id ?? gameId,
        gameId,
        members: characters,
      },
      characters,
      currentArea,
      npcs,
      traits,
      relationships,
      perceivedRelationships,
      pendingEvolutions: [], // DM-only, populated separately if needed
      currentScene,
      recentNarration,
    };
  }

  /**
   * GET /api/view/:gameId/party
   * Get filtered state for party display view
   *
   * Returns narration, avatars, scene, and area info only.
   * No controls, no hidden data, no editing interfaces.
   */
  fastify.get<{ Params: { gameId: string } }>(
    '/:gameId/party',
    async (request: FastifyRequest<{ Params: { gameId: string } }>, reply: FastifyReply) => {
      const { gameId } = request.params;

      try {
        const fullState = buildFullGameState(gameId);
        if (!fullState) {
          return sendError(reply, 404, 'GAME_NOT_FOUND', `Game not found: ${gameId}`);
        }

        const partyViewState = filterService.filterGameStateForView(fullState, 'party');

        return reply.send(partyViewState);
      } catch (error) {
        request.log.error(error, 'Failed to get party view state');
        return sendError(reply, 500, 'INTERNAL_ERROR', 'Failed to get party view state');
      }
    }
  );

  /**
   * GET /api/view/:gameId/party/events (SSE)
   * Tells the party display when to ask for its state again, and nothing else
   */
  fastify.get<{ Params: { gameId: string } }>(
    '/:gameId/party/events',
    async (request: FastifyRequest<{ Params: { gameId: string } }>, reply: FastifyReply) => {
      const { gameId } = request.params;
      if (!gameRepo.findById(gameId)) {
        return sendError(reply, 404, 'GAME_NOT_FOUND', `Game not found: ${gameId}`);
      }

      const clientId = broadcastManager.subscribe({ gameId, response: reply, audience: 'players' });
      // The page may have missed something before it was connected.
      broadcastManager.send(clientId, { type: 'view_changed' });
      return reply;
    }
  );

  /**
   * GET /api/view/:gameId/dm
   * Get full state for DM view
   *
   * Returns everything - full visibility.
   */
  fastify.get<{ Params: { gameId: string } }>(
    '/:gameId/dm',
    async (request: FastifyRequest<{ Params: { gameId: string } }>, reply: FastifyReply) => {
      const { gameId } = request.params;

      try {
        const fullState = buildFullGameState(gameId);
        if (!fullState) {
          return sendError(reply, 404, 'GAME_NOT_FOUND', `Game not found: ${gameId}`);
        }

        const dmViewState = filterService.filterGameStateForView(fullState, 'dm');

        return reply.send(dmViewState);
      } catch (error) {
        request.log.error(error, 'Failed to get DM view state');
        return sendError(reply, 500, 'INTERNAL_ERROR', 'Failed to get DM view state');
      }
    }
  );

  /**
   * GET /api/view/:gameId/player/:characterId
   * Get filtered state for player view
   *
   * Returns character's perspective with filtered/perceived data.
   */
  fastify.get<{ Params: { gameId: string; characterId: string } }>(
    '/:gameId/player/:characterId',
    async (
      request: FastifyRequest<{ Params: { gameId: string; characterId: string } }>,
      reply: FastifyReply
    ) => {
      const { gameId, characterId } = request.params;

      try {
        const fullState = buildFullGameState(gameId);
        if (!fullState) {
          return sendError(reply, 404, 'GAME_NOT_FOUND', `Game not found: ${gameId}`);
        }

        // Verify character exists and belongs to this game
        const character = fullState.characters.find(c => c.id === characterId);
        if (!character) {
          return sendError(reply, 404, 'CHARACTER_NOT_FOUND', `Character not found: ${characterId}`);
        }

        const playerViewState = filterService.filterGameStateForView(fullState, 'player', characterId);

        return reply.send(playerViewState);
      } catch (error) {
        request.log.error(error, 'Failed to get player view state');
        return sendError(reply, 500, 'INTERNAL_ERROR', 'Failed to get player view state');
      }
    }
  );
}
