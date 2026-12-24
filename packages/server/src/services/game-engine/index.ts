/**
 * Game Engine
 *
 * Orchestrates content generation and the game loop.
 */

import type { Database } from 'better-sqlite3';
import { randomUUID } from 'crypto';
import type {
  GameState,
  GeneratedContent,
  CanonicalEvent,
  DMAction,
  PlaybackMode,
  DMEditorState,
  GenerationType,
  EventType,
  Result,
} from '@reckoning/shared';
import { Err } from '@reckoning/shared';
import type { BroadcastManager } from '../sse/index.js';
import type { SceneSSE } from '../sse/types.js';
import type { AIProvider } from '../ai/types.js';
import { createContextBuilder } from '../ai/context-builder.js';
import {
  GameRepository,
  PartyRepository,
  TraitRepository,
  RelationshipRepository,
  PendingEvolutionRepository,
  EmergenceNotificationRepository,
  SceneRepository,
  SceneAvailabilityRepository,
  SceneConnectionRepository,
  AreaRepository,
  CharacterRepository,
  PARTY_LIMITS,
  EventRepository,
  type CreateCharacterInput,
} from '../../db/repositories/index.js';
import type { Scene } from '../../db/repositories/scene-repository.js';
import { EvolutionService } from '../evolution/index.js';
import {
  EmergenceObserver,
  EmergenceNotificationService,
  EventBuilder,
  type AIStructuredMetadata,
  type BuildFromGenerationParams,
} from '../events/index.js';
import { SceneManager, type SceneEvent } from '../scene/index.js';
import { ScenarioGenerator } from '../chronicle/scenario-generator.js';
import { ContentPipeline, type GenerateOptions, type PipelineError } from './content-pipeline.js';
import { EventLoop } from './event-loop.js';
import { StateManager } from './state-manager.js';

// =============================================================================
// Re-exports
// =============================================================================

export { ContentPipeline, type GenerateOptions } from './content-pipeline.js';
export { EventLoop } from './event-loop.js';
export { StateManager } from './state-manager.js';

// =============================================================================
// Types
// =============================================================================

/**
 * Options for generation
 */
export interface GenerateNextOptions {
  /** Type of content to generate */
  type?: GenerationType;
  /** Optional DM guidance */
  dmGuidance?: string;
}

/**
 * Someone who joins the player's party when the game starts
 */
export type NewPartyMember = Pick<CreateCharacterInput, 'name' | 'description' | 'class'>;

/**
 * The part of a saved beat that says who did what and who saw it
 */
type Deed = Pick<
  CanonicalEvent,
  'eventType' | 'speaker' | 'action' | 'actorType' | 'actorId' | 'targetType' | 'targetId' | 'witnesses' | 'tags'
>;

/**
 * The DM answered a beat that no longer waits, because another page was faster
 */
export class BeatGoneError extends Error {
  constructor() {
    super('This beat was already answered on another page. Look at the story before you go on.');
  }
}

/**
 * Dependencies for creating a GameEngine
 */
export interface GameEngineDeps {
  db: Database;
  aiProvider: AIProvider;
  broadcaster: BroadcastManager;
  /** Enable scene management (optional - scenes are not required) */
  enableScenes?: boolean;
}

// =============================================================================
// GameEngine Class
// =============================================================================

/**
 * Main game engine that orchestrates content generation and game loop.
 */
export class GameEngine {
  private pipeline: ContentPipeline;
  private eventLoop: EventLoop;
  private stateManager: StateManager;
  private broadcaster: BroadcastManager;
  private gameRepo: GameRepository;
  private partyRepo: PartyRepository;
  private areaRepo: AreaRepository;
  private characterRepo: CharacterRepository;
  private eventRepo: EventRepository;
  private eventBuilder = new EventBuilder();
  private sceneManager: SceneManager | null = null;
  /** How many answers each game is waiting for */
  private waitingFor = new Map<string, number>();

  constructor(deps: GameEngineDeps) {
    const { db, aiProvider, broadcaster, enableScenes } = deps;

    this.broadcaster = broadcaster;
    this.gameRepo = new GameRepository(db);
    this.partyRepo = new PartyRepository(db);
    this.areaRepo = new AreaRepository(db);
    this.characterRepo = new CharacterRepository(db);
    this.eventRepo = new EventRepository(db);

    // Create shared repositories
    const relationshipRepo = new RelationshipRepository(db);

    // Create evolution service for traits and relationships
    const evolutionService = new EvolutionService({
      traitRepo: new TraitRepository(db),
      relationshipRepo,
      pendingRepo: new PendingEvolutionRepository(db),
    });

    // Create context builder with evolution service and scenario generator
    const scenarioGenerator = new ScenarioGenerator();
    const contextBuilder = createContextBuilder(db, {
      evolutionRepo: evolutionService,
      scenarioGenerator,
    });

    // Create emergence observer and notification service (SEVT-011)
    const emergenceObserver = new EmergenceObserver({
      relationshipRepo,
    });
    const emergenceService = new EmergenceNotificationService({
      emergenceObserver,
      notificationRepo: new EmergenceNotificationRepository(db),
      broadcaster,
    });

    // Initialize components
    this.pipeline = new ContentPipeline({
      contextBuilder,
      aiProvider,
      eventBuilder: this.eventBuilder,
    });
    this.eventLoop = new EventLoop();
    this.stateManager = new StateManager(db, broadcaster, {
      emergenceService,
    });

    // Initialize SceneManager if scenes are enabled (optional)
    if (enableScenes) {
      const sceneRepo = new SceneRepository(db);
      const availabilityRepo = new SceneAvailabilityRepository(db);
      const connectionRepo = new SceneConnectionRepository(db);

      this.sceneManager = new SceneManager({
        sceneRepo,
        availabilityRepo,
        connectionRepo,
        gameRepo: this.gameRepo,
        eventEmitter: {
          emit: (event: SceneEvent) => this.handleSceneEvent(event),
        },
      });
    }

    // Wire up event loop callback
    this.eventLoop.setGenerateCallback(async (gameId) => {
      await this.generateNext(gameId);
    });
  }

  /**
   * Handle scene events and broadcast via SSE
   */
  private handleSceneEvent(event: SceneEvent): void {
    const sceneSSE = this.sceneToSSE(event.scene);

    switch (event.type) {
      case 'scene:started':
        this.broadcaster.broadcast(event.gameId, {
          type: 'scene_started',
          scene: sceneSSE,
          gameId: event.gameId,
        });
        break;

      case 'scene:completed':
        this.broadcaster.broadcast(event.gameId, {
          type: 'scene_completed',
          scene: sceneSSE,
          gameId: event.gameId,
        });
        break;

      case 'scene:abandoned':
        this.broadcaster.broadcast(event.gameId, {
          type: 'scene_abandoned',
          scene: sceneSSE,
          gameId: event.gameId,
        });
        break;

      case 'scene:created':
        // Scene created events are not broadcast - clients learn about scenes
        // when they start or via getAvailableScenes
        break;
    }
  }

  /**
   * Convert a Scene to SSE-safe format
   */
  private sceneToSSE(scene: Scene): SceneSSE {
    return {
      id: scene.id,
      name: scene.name,
      sceneType: scene.sceneType,
      status: scene.status,
      startedTurn: scene.startedTurn,
      completedTurn: scene.completedTurn,
    };
  }

  // ===========================================================================
  // Game Lifecycle
  // ===========================================================================

  /**
   * Start a new game
   *
   * @param playerName - Name of the player
   * @param playerDescription - Optional description of the player character
   * @param companions - Up to four others who travel with the player
   * @returns The initial game state
   */
  async startGame(
    playerName: string,
    playerDescription?: string,
    companions: NewPartyMember[] = []
  ): Promise<GameState> {
    // Create player first
    const playerId = randomUUID();

    // Get default starting area (first area in DB or create one)
    const startAreaId = 'default-area';

    // Create the game
    const game = this.gameRepo.create(playerId, startAreaId);

    // Create player record (for getSession to work)
    this.createPlayer(game.id, playerId, playerName, playerDescription);

    // Create party and add player character
    const party = this.partyRepo.create(game.id);
    this.partyRepo.addCharacter(party.id, {
      id: playerId,
      name: playerName,
      description: playerDescription || 'The adventurer',
      class: 'Adventurer',
      role: 'player',
      stats: { health: 100, maxHealth: 100 },
    });

    companions.forEach((companion, index) => {
      const role = index < PARTY_LIMITS.member ? 'member' : 'companion';
      this.partyRepo.addCharacter(party.id, { ...companion, role });
    });

    this.restorePlaybackMode(game.id);

    return game;
  }

  /**
   * Create a player record in the players table
   */
  private createPlayer(gameId: string, playerId: string, name: string, description?: string): void {
    const db = this.gameRepo['db'] as import('better-sqlite3').Database;
    db.prepare(`
      INSERT INTO players (id, game_id, name, description, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(playerId, gameId, name, description || 'The adventurer', new Date().toISOString());
  }

  /**
   * Load an existing game
   *
   * @param gameId - ID of the game to load
   * @returns The game state or null if not found
   */
  async loadGame(gameId: string): Promise<GameState | null> {
    const game = this.gameRepo.findById(gameId);
    if (!game) {
      return null;
    }

    this.restorePlaybackMode(gameId);

    return game;
  }

  /**
   * The saved mode is the one the DM sees, so play always follows it.
   */
  private restorePlaybackMode(gameId: string): void {
    const mode = this.gameRepo.getPlaybackMode(gameId);
    if (mode) {
      this.eventLoop.setMode(gameId, mode);
    }
  }

  // ===========================================================================
  // Content Generation
  // ===========================================================================

  /**
   * Generate next content (triggers AI)
   * Result is delivered via SSE, not returned directly.
   *
   * @param gameId - ID of the game
   * @param options - Generation options
   */
  async generateNext(
    gameId: string,
    options?: GenerateNextOptions
  ): Promise<void> {
    // A game opens on a description of the place. After that, the party acts in it.
    const type = options?.type
      ?? (this.eventRepo.countByGame(gameId) === 0 ? 'narration' : 'dm_continuation');

    // Broadcast generation started
    this.broadcaster.broadcast(gameId, {
      type: 'generation_started',
      contentType: type,
    });

    // Update editor state to generating
    this.stateManager.updateEditorState(gameId, {
      pending: null,
      editedContent: null,
      status: 'generating',
    });

    // Generate content - only pass dmGuidance if defined
    const generateOptions = options?.dmGuidance !== undefined
      ? { dmGuidance: options.dmGuidance }
      : undefined;

    const result = await this.askStoryteller(gameId, type, generateOptions);

    if (!result.ok) {
      // Broadcast error
      const { message, retryable } = result.error;
      this.broadcaster.broadcast(gameId, {
        type: 'generation_error',
        error: retryable
          ? `${message.replace(/[.\s]*$/, '.')} Use Regenerate to ask again, or Inject to write your own.`
          : message,
      });

      // Reset editor state
      this.stateManager.updateEditorState(gameId, {
        pending: null,
        editedContent: null,
        status: 'idle',
      });
      return;
    }

    // Broadcast generation complete with eventType and metadata
    this.broadcaster.broadcast(gameId, {
      type: 'generation_complete',
      generationId: result.value.id,
      content: result.value.content,
      eventType: result.value.eventType,
      metadata: result.value.metadata,
    });

    this.stateManager.offerBeat(gameId, result.value);
  }

  /**
   * Ask for a beat. Whatever goes wrong comes back as an error, so that the DM hears of it.
   */
  private async askStoryteller(
    gameId: string,
    type: GenerationType,
    options?: GenerateOptions
  ): Promise<Result<GeneratedContent, PipelineError>> {
    this.waitingFor.set(gameId, (this.waitingFor.get(gameId) ?? 0) + 1);
    try {
      return await this.pipeline.generate(gameId, type, options);
    } catch (error) {
      console.error('[GameEngine] Generation failed:', error);
      return Err({
        code: 'AI_ERROR',
        message: error instanceof Error ? error.message : 'Unknown error',
        retryable: true,
      });
    } finally {
      const others = this.waitingFor.get(gameId)! - 1;
      if (others) this.waitingFor.set(gameId, others);
      else this.waitingFor.delete(gameId);
    }
  }

  /**
   * Submit DM-approved content
   *
   * @param gameId - ID of the game
   * @param action - The DM action to perform
   * @param beatId - The beat the DM saw. When it no longer waits, nothing is saved.
   * @returns The created canonical event
   */
  async submit(gameId: string, action: DMAction, beatId?: string): Promise<CanonicalEvent | null> {
    const game = this.gameRepo.findById(gameId);
    if (!game) {
      throw new Error(`Game not found: ${gameId}`);
    }

    if (beatId !== undefined && this.getPendingContent(gameId)?.id !== beatId) {
      throw new BeatGoneError();
    }

    switch (action.type) {
      case 'ACCEPT':
        return this.handleAccept(gameId, game);

      case 'EDIT':
        return this.handleEdit(gameId, game, action.content);

      case 'REGENERATE':
        await this.handleRegenerate(gameId, action.guidance);
        return null;

      case 'INJECT':
        return this.handleInject(
          gameId,
          game,
          action.content,
          (action.eventType as EventType) ?? 'dm_injection'
        );

      default:
        throw new Error(`Unknown action type: ${(action as { type: string }).type}`);
    }
  }

  /**
   * Request regeneration with optional feedback
   *
   * @param gameId - ID of the game
   * @param feedback - Optional feedback for regeneration
   */
  async regenerate(gameId: string, feedback?: string): Promise<void> {
    await this.handleRegenerate(gameId, feedback);
  }

  /**
   * Inject DM-authored content directly
   *
   * @param gameId - ID of the game
   * @param content - The content to inject
   * @param eventType - Type of event to create
   * @param speaker - Who speaks or acts in it
   * @returns The created canonical event
   */
  async inject(
    gameId: string,
    content: string,
    eventType: EventType,
    speaker?: string
  ): Promise<CanonicalEvent> {
    const game = this.gameRepo.findById(gameId);
    if (!game) {
      throw new Error(`Game not found: ${gameId}`);
    }

    return this.handleInject(gameId, game, content, eventType, speaker);
  }

  // ===========================================================================
  // Playback Control
  // ===========================================================================

  /**
   * Set playback mode for a game
   *
   * @param gameId - ID of the game
   * @param mode - New playback mode
   */
  async setPlaybackMode(gameId: string, mode: PlaybackMode): Promise<void> {
    this.eventLoop.setMode(gameId, mode);
    this.gameRepo.setPlaybackMode(gameId, mode);
    this.broadcaster.broadcast(gameId, { type: 'playback_changed', mode });
  }

  /**
   * Get current playback mode
   *
   * @param gameId - ID of the game
   * @returns Current playback mode
   */
  getPlaybackMode(gameId: string): PlaybackMode {
    return this.eventLoop.getMode(gameId);
  }

  // ===========================================================================
  // Scene Operations (Optional)
  // ===========================================================================

  /**
   * Check if scene management is enabled
   *
   * @returns True if scenes are enabled
   */
  isScenesEnabled(): boolean {
    return this.sceneManager !== null;
  }

  /**
   * Start a scene, making it the current active scene for the game.
   *
   * Requires scenes to be enabled via the enableScenes option.
   *
   * @param gameId - ID of the game
   * @param sceneId - ID of the scene to start
   * @param turn - Current turn number
   * @returns The started scene
   * @throws Error if scenes not enabled or scene not found
   */
  startScene(gameId: string, sceneId: string, turn: number): Scene {
    if (!this.sceneManager) {
      throw new Error('Scene management is not enabled');
    }

    return this.sceneManager.startScene({ gameId, sceneId, turn });
  }

  /**
   * End (complete) a scene.
   *
   * Requires scenes to be enabled via the enableScenes option.
   *
   * @param gameId - ID of the game
   * @param sceneId - ID of the scene to complete
   * @param turn - Current turn number
   * @returns The completed scene
   * @throws Error if scenes not enabled or scene not found
   */
  endScene(gameId: string, sceneId: string, turn: number): Scene {
    if (!this.sceneManager) {
      throw new Error('Scene management is not enabled');
    }

    return this.sceneManager.completeScene({ gameId, sceneId, turn });
  }

  /**
   * Get all available (unlocked) scenes for a game.
   *
   * Requires scenes to be enabled via the enableScenes option.
   *
   * @param gameId - ID of the game
   * @returns Array of available scenes
   * @throws Error if scenes not enabled
   */
  getAvailableScenes(gameId: string): Scene[] {
    if (!this.sceneManager) {
      throw new Error('Scene management is not enabled');
    }

    return this.sceneManager.getAvailableScenes(gameId);
  }

  /**
   * Get the current active scene for a game.
   *
   * Requires scenes to be enabled via the enableScenes option.
   *
   * @param gameId - ID of the game
   * @returns The current scene or null if none is active
   * @throws Error if scenes not enabled
   */
  getCurrentScene(gameId: string): Scene | null {
    if (!this.sceneManager) {
      throw new Error('Scene management is not enabled');
    }

    return this.sceneManager.getCurrentScene(gameId);
  }

  // ===========================================================================
  // Pending Content & Editor State
  // ===========================================================================

  /**
   * Get current pending content (if any)
   *
   * @param gameId - ID of the game
   * @returns Pending content or null
   */
  getPendingContent(gameId: string): GeneratedContent | null {
    const beat = this.stateManager.getOfferedBeat(gameId);
    if (beat) return beat;

    // An older version saved only the words, so they are read like those of the DM.
    const { pending: content } = this.stateManager.getEditorState(gameId);
    const game = content ? this.gameRepo.findById(gameId) : null;
    if (!content || !game) return null;
    const { eventType, ...metadata } = this.readDeed(game, content, 'narration');
    return { id: `waiting-${gameId}`, generationType: 'dm_continuation', eventType, content, metadata };
  }

  /**
   * Wait until the next beat, asked for when the last one was saved, is there or has failed
   *
   * @param gameId - ID of the game
   */
  async nextBeat(gameId: string): Promise<void> {
    await this.eventLoop.waitForPending(gameId);
  }

  /**
   * Get current editor state
   *
   * @param gameId - ID of the game
   * @returns Editor state
   */
  getEditorState(gameId: string): DMEditorState {
    const state = this.stateManager.getEditorState(gameId);
    // The answer that was awaited when the server stopped never comes.
    return state.status === 'generating' && !this.waitingFor.has(gameId)
      ? { ...state, status: 'idle' }
      : state;
  }

  /**
   * Update editor state
   *
   * @param gameId - ID of the game
   * @param state - Partial editor state to update
   */
  async updateEditorState(
    gameId: string,
    state: Partial<DMEditorState>
  ): Promise<void> {
    const current = this.stateManager.getEditorState(gameId);
    this.stateManager.updateEditorState(gameId, {
      ...current,
      ...state,
    });
  }

  // ===========================================================================
  // Private Helpers
  // ===========================================================================

  /**
   * Work out who did what, and who saw it, in the beat that is being saved.
   *
   * The storyteller already said so for the beat it offered. When the DM
   * changed the words, the words are read again.
   */
  private describeDeed(game: GameState, content: string, offered: GeneratedContent): Deed {
    const { eventType, metadata: was } = offered;
    if (offered.content === content) {
      const { suggestedActions: _, sceneBoundarySuggestion: __, ...deed } = was;
      return { eventType, witnesses: [], ...deed };
    }

    const { npcsPresent, partyMembers } = this.whoIsPresent(game);
    // Reworded, a deed is still the one the storyteller named. Only new words for another
    // deed change it.
    const written = this.eventBuilder.inferAction(content);
    const reworded = written === this.eventBuilder.inferAction(offered.content);
    const action = (reworded ? was.action : undefined) ?? written ?? was.action;
    const metadata: AIStructuredMetadata = {};
    if (action) metadata.action = action;

    // The storyteller knows best who acts, unless the DM's words name someone else.
    const told = this.eventBuilder.typeOfDeed(content, partyMembers, npcsPresent) ?? eventType;
    const actsIn = (words: string, type: EventType): string | undefined => {
      const who = this.eventBuilder.whoActs(words, type, partyMembers, npcsPresent);
      return who?.type === 'player' ? game.playerId : who?.id;
    };
    const doer = actsIn(content, told);
    const didAct = actsIn(offered.content, /^(party|npc)_/.test(eventType) ? eventType : told);
    const sameActor = !doer || doer === was.actorId || doer === didAct;
    if (sameActor && was.actorType && was.actorId) {
      metadata.actor = { type: was.actorType, id: was.actorId };
    }
    let savedAs = eventType;
    if (doer && !(sameActor && reworded)) {
      const by = npcsPresent.some(({ id }) => id === doer) ? 'npc' : 'party';
      savedAs = eventType.endsWith('_dialogue') ? `${by}_dialogue` : `${by}_action`;
    }

    // The same goes for whom it is done to.
    const named = this.eventBuilder.extractTargets(content, savedAs, npcsPresent, partyMembers);
    const sameTarget = named.length === 0
      ? sameActor || reworded
      : named.some(({ id }) => id === was.targetId);
    if (sameTarget && was.targetType && was.targetId) {
      metadata.targets = [{ type: was.targetType, id: was.targetId }];
    }
    // Nobody saw the offered beat, so nobody saw the reworded one.
    if (was.witnesses?.length === 0) metadata.witnesses = [];
    if (was.tags && action === was.action) metadata.tags = was.tags;

    return this.readDeed(game, content, savedAs, {
      generationType: offered.generationType,
      metadata,
      ...(sameActor && was.speaker ? { speaker: was.speaker } : {}),
    });
  }

  /**
   * Read who did what, and who saw it, from the words of the DM.
   */
  private readDeed(
    game: GameState,
    content: string,
    eventType: EventType,
    known: Partial<Pick<BuildFromGenerationParams, 'generationType' | 'metadata' | 'speaker'>> = {}
  ): Deed {
    const present = this.whoIsPresent(game);
    const { speaker } = known;
    // The editor sends everything the DM writes as narration, also what people do.
    const savedAs = eventType === 'narration' && !speaker && !known.metadata
      ? this.eventBuilder.typeOfDeed(content, present.partyMembers, present.npcsPresent) ?? eventType
      : eventType;

    const { witnesses, tags, ...built } = this.eventBuilder.buildFromGeneration({
      generationType: 'dm_continuation',
      ...known,
      eventType: savedAs,
      content,
      playerId: game.playerId,
      ...present,
    });
    const deed: Deed = { eventType: savedAs, witnesses, tags };
    if (speaker) deed.speaker = speaker;
    if (built.action) deed.action = built.action;
    if (built.actorType) deed.actorType = built.actorType;
    if (built.actorId) deed.actorId = built.actorId;
    if (built.targetType) deed.targetType = built.targetType;
    if (built.targetId) deed.targetId = built.targetId;
    return deed;
  }

  /**
   * The people at the place where the game is now
   */
  private whoIsPresent(
    game: GameState
  ): Required<Pick<BuildFromGenerationParams, 'npcsPresent' | 'partyMembers'>> {
    const party = this.partyRepo.findByGameId(game.id)
      .flatMap(({ id }) => this.characterRepo.findByParty(id));
    return {
      npcsPresent: this.areaRepo.getNPCsInArea(game.currentAreaId)
        .map(({ id, name }) => ({ id, name })),
      partyMembers: party.map(({ id, name, role }) => ({
        id: role === 'player' ? game.playerId : id,
        name,
      })),
    };
  }

  /**
   * Continue the way the DM chose, once a beat is part of the story
   */
  private advance(gameId: string): void {
    this.restorePlaybackMode(gameId);
    // The beat that was just saved must not wait for the storyteller.
    this.eventLoop.onSubmit(gameId).catch((error: unknown) => {
      console.error('[GameEngine] Could not ask for the next beat:', error);
      this.broadcaster.broadcast(gameId, {
        type: 'generation_error',
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    });
  }

  /**
   * Handle ACCEPT action
   */
  private async handleAccept(
    gameId: string,
    game: GameState
  ): Promise<CanonicalEvent> {
    const pending = this.getPendingContent(gameId);
    const editorState = this.stateManager.getEditorState(gameId);

    // Use edited content if available, otherwise pending
    const content = editorState.editedContent ?? pending?.content ?? '';

    if (!content) {
      throw new Error('No content to accept');
    }

    // Create the canonical event
    const event = this.stateManager.commitEvent(gameId, {
      gameId,
      turn: game.turn,
      content,
      locationId: game.currentAreaId,
      ...(pending ? this.describeDeed(game, content, pending) : this.readDeed(game, content, 'narration')),
    });

    // Clear pending content and editor state
    this.stateManager.clearEditorState(gameId);

    // Trigger auto-advance if in auto mode
    this.advance(gameId);

    return event;
  }

  /**
   * Handle EDIT action
   */
  private async handleEdit(
    gameId: string,
    game: GameState,
    content: string
  ): Promise<CanonicalEvent> {
    const pending = this.getPendingContent(gameId);

    // Build event data - only include originalGenerated if it exists
    const eventData: Omit<CanonicalEvent, 'id' | 'timestamp'> = {
      gameId,
      turn: game.turn,
      content,
      locationId: game.currentAreaId,
      ...(pending ? this.describeDeed(game, content, pending) : this.readDeed(game, content, 'narration')),
    };

    // Add original content if we have it
    if (pending?.content) {
      eventData.originalGenerated = pending.content;
    }

    // Create event with edited content
    const event = this.stateManager.commitEvent(gameId, eventData);

    // Clear pending content and editor state
    this.stateManager.clearEditorState(gameId);

    // Trigger auto-advance if in auto mode
    this.advance(gameId);

    return event;
  }

  /**
   * Handle REGENERATE action
   */
  private async handleRegenerate(
    gameId: string,
    guidance?: string
  ): Promise<void> {
    // Generate new content - only pass options if guidance is provided
    if (guidance !== undefined) {
      await this.generateNext(gameId, { dmGuidance: guidance });
    } else {
      await this.generateNext(gameId);
    }
  }

  /**
   * Handle INJECT action
   */
  private async handleInject(
    gameId: string,
    game: GameState,
    content: string,
    eventType: EventType,
    speaker?: string
  ): Promise<CanonicalEvent> {
    // Create event directly (no pending content involved)
    const event = this.stateManager.commitEvent(gameId, {
      gameId,
      turn: game.turn,
      content,
      locationId: game.currentAreaId,
      ...this.readDeed(game, content, eventType, speaker ? { speaker } : {}),
    });

    // Trigger auto-advance if in auto mode
    this.advance(gameId);

    return event;
  }
}

// =============================================================================
// Factory Function
// =============================================================================

/**
 * Create a configured GameEngine instance
 *
 * @param deps - Dependencies for the engine
 * @returns Configured GameEngine
 */
export function createGameEngine(deps: GameEngineDeps): GameEngine {
  return new GameEngine(deps);
}
