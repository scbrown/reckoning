/**
 * Game State Manager
 *
 * Manages client-side game state synchronized with SSE events.
 */

import type {
  DMAction,
  EventType,
  PlaybackMode,
  CanonicalEvent,
  DMEditorState,
  GeneratedContent,
} from '@reckoning/shared';
import type { SSEService } from '../services/sse/index.js';
import { GameServiceError, type GameService, type NewCompanion } from '../services/game/index.js';
import type {
  ClientGameState,
  StateListener,
} from './types.js';
import { createInitialState } from './types.js';
import { catchUpStory, toEntry } from './story.js';

/**
 * Manages client-side game state synchronized with SSE events
 */
export class GameStateManager {
  private state: ClientGameState;
  private listeners: Set<StateListener> = new Set();
  private sseService: SSEService;
  private gameService: GameService;
  private unsubscribers: (() => void)[] = [];
  /** Counts changes of the waiting beat, so that a late answer cannot undo a newer one */
  private pendingVersion = 0;
  /** Counts changes of the playback mode, for the same reason */
  private playbackVersion = 0;
  /** Counts the times the story was asked for anew: only the last answer is used */
  private catchUps = 0;
  private isLoadingOlder = false;

  constructor(sseService: SSEService, gameService: GameService) {
    this.sseService = sseService;
    this.gameService = gameService;
    this.state = createInitialState();
  }

  // ===========================================================================
  // State Access
  // ===========================================================================

  /**
   * Get current state (immutable copy)
   */
  getState(): Readonly<ClientGameState> {
    return this.state;
  }

  /**
   * Subscribe to state changes
   * @param listener - Callback invoked on state change
   * @returns Unsubscribe function
   */
  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // ===========================================================================
  // Game Initialization
  // ===========================================================================

  /**
   * Initialize with an existing game
   * @param gameId - The game ID to load
   */
  async initGame(gameId: string): Promise<void> {
    this.updateState({ isLoading: true, error: null });

    try {
      const [{ session, editorState, playbackMode }, { pending }, { system, observation }, story] = await Promise.all([
        this.gameService.getSession(gameId),
        this.gameService.getPending(gameId),
        this.gameService.getStatus(gameId),
        this.gameService.getStory(gameId),
      ]);

      // Connect to SSE stream
      this.setupSSEHandlers();
      this.sseService.connect(gameId);

      this.updateState({
        gameId,
        session,
        editorState,
        playbackMode,
        pendingContent: pending,
        systemStatus: system,
        observation,
        narrativeHistory: story.beats.map(toEntry),
        hasOlderBeats: story.hasOlder,
        connected: true,
        isLoading: editorState.status === 'generating',
      });
    } catch (error) {
      this.updateState({
        isLoading: false,
        error: error instanceof Error ? error.message : 'Failed to load game',
      });
      throw error;
    }
  }

  /**
   * Start a new game
   * @param playerName - Name of the player character
   * @param description - Optional character description
   * @param companions - Others who join the party
   */
  async startNewGame(
    playerName: string,
    description?: string,
    companions?: NewCompanion[]
  ): Promise<void> {
    this.updateState({ isLoading: true, error: null });

    try {
      const session = await this.gameService.newGame(playerName, description, companions);
      const gameId = session.state.id;

      // The opening scene was written while the game was created, before anyone
      // could be connected to hear about it.
      const { pending } = await this.gameService.getPending(gameId);

      // Connect to SSE stream
      this.setupSSEHandlers();
      this.sseService.connect(gameId);

      this.updateState({
        gameId,
        session,
        ...this.offer(pending),
        playbackMode: null,
        systemStatus: null,
        observation: null,
        connected: true,
        isLoading: false,
        narrativeHistory: [],
        hasOlderBeats: false,
        ...(pending ? {} : { error: 'The storyteller sent no opening scene. Use Regenerate to ask again, or Inject to write your own.' }),
      });
    } catch (error) {
      this.updateState({
        isLoading: false,
        error:
          error instanceof Error ? error.message : 'Failed to start new game',
      });
      throw error;
    }
  }

  /**
   * Clear the current game and disconnect
   */
  clearGame(): void {
    this.cleanupSSEHandlers();
    this.sseService.disconnect();
    this.state = createInitialState();
    this.notifyListeners();
  }

  /**
   * Put the beats told before the oldest one shown in front of it
   */
  async loadOlderBeats(): Promise<void> {
    const { gameId, narrativeHistory: [oldest], hasOlderBeats } = this.state;
    if (!gameId || !oldest || !hasOlderBeats || this.isLoadingOlder) return;

    this.isLoadingOlder = true;
    try {
      const { beats, hasOlder } = await this.gameService.getStory(gameId, oldest.id);
      if (this.state.gameId === gameId && this.state.narrativeHistory[0]?.id === oldest.id) {
        this.updateState({
          narrativeHistory: [...beats.map(toEntry), ...this.state.narrativeHistory],
          hasOlderBeats: hasOlder,
        });
      }
    } catch (error) {
      this.updateState({
        error: error instanceof Error ? error.message : 'Failed to get the earlier beats',
      });
    } finally {
      this.isLoadingOlder = false;
    }
  }

  // ===========================================================================
  // Game Actions
  // ===========================================================================

  /**
   * Submit content with a DM action
   * @param action - The DM action to submit
   */
  async submitContent(action: DMAction): Promise<void> {
    const gameId = this.state.gameId;
    if (!gameId) {
      throw new Error('No game ID available');
    }

    const submitted = this.pendingVersion;
    this.updateState({ isLoading: true, error: null });

    try {
      const { event, session } = await this.gameService.submit(
        gameId, action, this.state.pendingContent?.id
      );

      // Add to narrative history
      this.addToNarrativeHistory(event);

      // In auto mode the next beat can arrive before this answer does.
      const nextHasArrived =
        this.pendingVersion !== submitted && this.state.pendingContent !== null;
      this.updateState({
        session,
        ...(nextHasArrived || this.isBeingWritten() ? {} : this.offer(null)),
        isLoading: this.isBeingWritten(),
      });
    } catch (error) {
      this.updateState({
        isLoading: false,
        error:
          error instanceof Error ? error.message : 'Failed to submit content',
      });
      // Another page was faster, and this one has not heard of it.
      if (error instanceof GameServiceError && error.code === 'BEAT_GONE') void this.catchUp();
      throw error;
    }
  }

  /**
   * Request content regeneration
   * @param feedback - Optional feedback to guide regeneration
   */
  async regenerateContent(feedback?: string): Promise<void> {
    const gameId = this.state.gameId;
    if (!gameId) {
      throw new Error('No game ID available');
    }

    this.updateState({
      isLoading: true,
      error: null,
      editorState: this.state.editorState
        ? { ...this.state.editorState, status: 'generating' }
        : null,
    });

    try {
      await this.gameService.regenerate(gameId, feedback);
      // State updates will come via SSE events
    } catch (error) {
      this.updateState({
        isLoading: false,
        error:
          error instanceof Error
            ? error.message
            : 'Failed to regenerate content',
      });
      throw error;
    }
  }

  /**
   * Inject custom content directly into the game
   * @param content - The content to inject
   * @param eventType - The type of event to create
   * @param speaker - Optional speaker for dialogue events
   */
  async injectContent(
    content: string,
    eventType: EventType,
    speaker?: string
  ): Promise<void> {
    const gameId = this.state.gameId;
    if (!gameId) {
      throw new Error('No game ID available');
    }

    this.updateState({ isLoading: true, error: null });

    try {
      const { event, session } = await this.gameService.inject(
        gameId,
        content,
        eventType,
        speaker
      );

      // Add to narrative history
      this.addToNarrativeHistory(event);

      this.updateState({
        session,
        isLoading: this.isBeingWritten(),
      });
    } catch (error) {
      this.updateState({
        isLoading: false,
        error:
          error instanceof Error ? error.message : 'Failed to inject content',
      });
      throw error;
    }
  }

  /**
   * Trigger the next content generation
   * @param options - Optional generation options
   */
  async triggerNext(options?: {
    type?: string;
    dmGuidance?: string;
  }): Promise<void> {
    const gameId = this.state.gameId;
    if (!gameId) {
      throw new Error('No game ID available');
    }

    this.updateState({ isLoading: true, error: null });

    try {
      await this.gameService.next(gameId, options);
      // State updates will come via SSE events
    } catch (error) {
      this.updateState({
        isLoading: false,
        error:
          error instanceof Error
            ? error.message
            : 'Failed to trigger next generation',
      });
      throw error;
    }
  }

  /**
   * Set the playback mode
   * @param mode - The playback mode to set
   */
  async setPlaybackMode(mode: PlaybackMode): Promise<void> {
    const gameId = this.state.gameId;
    if (!gameId) {
      throw new Error('No game ID available');
    }

    try {
      this.showPlaybackMode(await this.gameService.setPlaybackMode(gameId, mode));
    } catch (error) {
      this.updateState({
        error:
          error instanceof Error
            ? error.message
            : 'Failed to set playback mode',
      });
      throw error;
    }
  }

  /**
   * Save the current game
   * @param name - Display name for the save
   */
  async saveGame(name: string): Promise<void> {
    const gameId = this.state.gameId;
    if (!gameId) {
      throw new Error('No game ID available');
    }

    try {
      await this.gameService.saveGame(gameId, name);
    } catch (error) {
      this.updateState({
        error: error instanceof Error ? error.message : 'Failed to save game',
      });
      throw error;
    }
  }

  /**
   * Update editor content (local + server sync)
   * @param content - The new editor content
   */
  async updateEditorContent(content: string): Promise<void> {
    const gameId = this.state.gameId;
    if (!gameId) {
      throw new Error('No game ID available');
    }

    // Update local state immediately
    this.updateState({
      editorState: this.state.editorState
        ? { ...this.state.editorState, editedContent: content, status: 'editing' }
        : { pending: null, editedContent: content, status: 'editing' },
    });

    try {
      // Sync to server
      const editorState = await this.gameService.updateEditor(gameId, {
        editedContent: content,
        status: 'editing',
      });

      this.updateState({ editorState });
    } catch (error) {
      this.updateState({
        error:
          error instanceof Error ? error.message : 'Failed to update editor',
      });
      throw error;
    }
  }

  // ===========================================================================
  // SSE Event Handling
  // ===========================================================================

  /**
   * Set up SSE event handlers
   */
  private setupSSEHandlers(): void {
    // Clean up any existing handlers first
    this.cleanupSSEHandlers();

    // Whatever happened before the stream opened was not heard here.
    this.unsubscribers.push(this.sseService.onOpen(() => void this.catchUp()));

    // generation_started
    this.unsubscribers.push(
      this.sseService.on('generation_started', () => {
        this.updateState({
          isLoading: true,
          // The server let go of the old beat.
          ...this.offer(null),
          editorState: { pending: null, editedContent: null, status: 'generating' },
          systemStatus: this.state.systemStatus
            ? {
                ...this.state.systemStatus,
                ai: { status: 'ok' },
              }
            : null,
        });
      })
    );

    // generation_complete
    this.unsubscribers.push(
      this.sseService.on('generation_complete', (event) => {
        const pendingContent: GeneratedContent = {
          id: event.generationId,
          generationType: 'narration',
          eventType: (event.eventType as EventType | undefined) ?? 'narration',
          content: event.content,
          metadata: event.metadata ?? {},
        };

        this.updateState({
          isLoading: false,
          ...this.offer(pendingContent),
          systemStatus: this.state.systemStatus
            ? {
                ...this.state.systemStatus,
                ai: { status: 'ok' },
              }
            : null,
        });
      })
    );

    // generation_error
    this.unsubscribers.push(
      this.sseService.on('generation_error', (event) => {
        this.updateState({
          isLoading: false,
          error: event.error,
          // The server let go of the old beat when it asked for a new one.
          ...this.offer(null),
          systemStatus: this.state.systemStatus
            ? {
                ...this.state.systemStatus,
                ai: { status: 'error', errorMessage: event.error },
              }
            : null,
        });
      })
    );

    // state_changed
    this.unsubscribers.push(
      this.sseService.on('state_changed', (event) => {
        // Update session state based on the change
        if (this.state.session) {
          this.updateState({
            session: {
              ...this.state.session,
              state: {
                ...this.state.session.state,
                // Merge in new state from event
                ...(event.newState ? { state: event.newState } : {}),
              },
            },
          });
        }
      })
    );

    // beat_added: also for the beats of this page, which are then known already
    this.unsubscribers.push(
      this.sseService.on('beat_added', ({ beat }) => this.addToNarrativeHistory(beat))
    );

    // playback_changed
    this.unsubscribers.push(
      this.sseService.on('playback_changed', ({ mode }) => this.showPlaybackMode(mode))
    );

    // editor_state
    this.unsubscribers.push(
      this.sseService.on('editor_state', ({ editorState }) => {
        const { pending, editedContent, status } = editorState;
        // The answer may have come, or failed, while the stream was not connected.
        const isOver = this.isBeingWritten() && (status === 'idle' || status === 'editing');
        this.updateState({
          ...(isOver ? { isLoading: false } : {}),
          // Answered, perhaps on another page
          ...(!pending && this.state.pendingContent ? this.offer(null) : {}),
          editorState: {
            pending: pending ? this.state.pendingContent?.content ?? null : null,
            editedContent,
            status: status === 'regenerating' ? 'generating' : status,
          },
        });
        if (pending && !this.state.pendingContent) {
          this.fetchPending();
        }
      })
    );

    // party_changed
    this.unsubscribers.push(
      this.sseService.on('party_changed', (event) => {
        this.updateState({
          party: event.party,
        });
      })
    );

    // tts_started
    this.unsubscribers.push(
      this.sseService.on('tts_started', (event) => {
        this.markTTSPlaying(event.requestId, true);
      })
    );

    // tts_complete
    this.unsubscribers.push(
      this.sseService.on('tts_complete', (event) => {
        this.markTTSPlaying(event.requestId, false);
      })
    );
  }

  /**
   * Clean up SSE event handlers
   */
  private cleanupSSEHandlers(): void {
    this.unsubscribers.forEach((unsubscribe) => unsubscribe());
    this.unsubscribers = [];
  }

  // ===========================================================================
  // Private State Management
  // ===========================================================================

  /**
   * The beat the DM is asked about, or none
   */
  private offer(
    pendingContent: GeneratedContent | null
  ): Pick<ClientGameState, 'pendingContent' | 'editorState'> {
    this.pendingVersion++;
    const content = pendingContent?.content ?? null;
    return {
      pendingContent,
      editorState: { pending: content, editedContent: content, status: content ? 'editing' : 'idle' },
    };
  }

  private showPlaybackMode(playbackMode: PlaybackMode): void {
    this.playbackVersion++;
    this.updateState({ playbackMode });
  }

  /**
   * Whether the storyteller is writing the next beat
   */
  private isBeingWritten(): boolean {
    return this.state.editorState?.status === 'generating';
  }

  /**
   * Get a beat the server says is waiting but that never arrived here, because
   * it was finished while the event stream was not connected.
   */
  private async fetchPending(): Promise<void> {
    const { gameId } = this.state;
    if (!gameId) return;
    const version = this.pendingVersion;
    try {
      const { pending } = await this.gameService.getPending(gameId);
      if (pending && this.pendingVersion === version && this.state.gameId === gameId) {
        this.updateState({ ...this.offer(pending), isLoading: false });
      }
    } catch (error) {
      this.updateState({
        isLoading: false,
        error: error instanceof Error ? error.message : 'Failed to get the next beat',
      });
    }
  }

  /**
   * Show the game as the server has it now, after the event stream was not connected
   */
  private async catchUp(): Promise<void> {
    const { gameId, narrativeHistory: asked } = this.state;
    if (!gameId) return;
    const turn = ++this.catchUps;
    const version = this.pendingVersion;
    const playbackVersion = this.playbackVersion;
    try {
      const [{ session, editorState, playbackMode }, { pending }, story] = await Promise.all([
        this.gameService.getSession(gameId),
        this.gameService.getPending(gameId),
        this.gameService.getStory(gameId),
      ]);
      if (this.state.gameId !== gameId || turn !== this.catchUps) return;

      const { entries, hasOlder } = catchUpStory(
        asked,
        { entries: this.state.narrativeHistory, hasOlder: this.state.hasOlderBeats },
        { entries: story.beats.map(toEntry), hasOlder: story.hasOlder }
      );
      this.updateState({
        session,
        narrativeHistory: entries,
        hasOlderBeats: hasOlder,
        ...(this.playbackVersion === playbackVersion ? { playbackMode } : {}),
        ...(this.pendingVersion === version ? this.replaceBeat(pending, editorState) : {}),
      });
    } catch (error) {
      // The stream is open, so the game goes on. The next opening tries again.
      console.error('[State] Failed to catch up with the game:', error);
    }
  }

  /**
   * Offer the beat that waits on the server, unless it is the one already offered
   */
  private replaceBeat(
    pending: GeneratedContent | null,
    { status }: DMEditorState
  ): Partial<ClientGameState> {
    const shown = this.state.pendingContent;
    if (shown?.id === pending?.id && shown?.content === pending?.content) return {};
    const offer = this.offer(pending);
    return !pending && status === 'generating'
      ? { ...offer, editorState: { pending: null, editedContent: null, status }, isLoading: true }
      : { ...offer, isLoading: false };
  }

  /**
   * Update state with partial changes
   */
  private updateState(partial: Partial<ClientGameState>): void {
    this.state = { ...this.state, ...partial };
    this.notifyListeners();
  }

  /**
   * Notify all listeners of state change
   */
  private notifyListeners(): void {
    const state = this.getState();
    this.listeners.forEach((listener) => {
      try {
        listener(state);
      } catch (error) {
        console.error('[State] Listener error:', error);
      }
    });
  }

  // ===========================================================================
  // Narrative History Management
  // ===========================================================================

  /**
   * Add a canonical event to the narrative history, unless it is already there
   */
  addToNarrativeHistory(event: CanonicalEvent): void {
    const { narrativeHistory } = this.state;
    if (narrativeHistory.some(({ id }) => id === event.id)) return;
    // The answer about a beat of this page can come before the stream tells of an earlier
    // one from another page.
    const entry = toEntry(event);
    let place = narrativeHistory.length;
    while (place > 0 && narrativeHistory[place - 1]!.timestamp > entry.timestamp) place--;
    this.updateState({
      narrativeHistory: [...narrativeHistory.slice(0, place), entry, ...narrativeHistory.slice(place)],
    });
  }

  /**
   * Mark a narrative entry's TTS playing status
   */
  private markTTSPlaying(eventId: string, isPlaying: boolean): void {
    const updatedHistory = this.state.narrativeHistory.map((entry) =>
      entry.id === eventId ? { ...entry, isTTSPlaying: isPlaying } : entry
    );

    this.updateState({ narrativeHistory: updatedHistory });
  }
}
