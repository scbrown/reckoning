import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GameStateManager } from '../game-state.js';
import { createInitialState } from '../types.js';
import type { ClientGameState } from '../types.js';
import type { SSEService } from '../../services/sse/index.js';
import { GameServiceError, type GameService } from '../../services/game/index.js';
import type {
  GameSession,
  DMEditorState,
  CanonicalEvent,
  GeneratedContent,
} from '@reckoning/shared';

// =============================================================================
// Mock Factories
// =============================================================================

function createMockSession(): GameSession {
  return {
    state: {
      id: 'game-123',
      playerId: 'player-1',
      currentAreaId: 'area-1',
      turn: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    player: {
      id: 'char-1',
      name: 'Test Player',
      description: 'A test character',
      class: 'warrior',
      stats: { health: 100, maxHealth: 100 },
    },
    currentArea: {
      id: 'area-1',
      name: 'Test Area',
      description: 'A test area',
      exits: [],
      objects: [],
      npcs: [],
      tags: [],
    },
    recentEvents: [],
  };
}

function createMockEditorState(): DMEditorState {
  return {
    pending: null,
    editedContent: null,
    status: 'idle',
  };
}

function createMockEvent(): CanonicalEvent {
  return {
    id: 'event-1',
    gameId: 'game-123',
    turn: 1,
    timestamp: new Date().toISOString(),
    eventType: 'narration',
    content: 'Something happened.',
    locationId: 'area-1',
    witnesses: [],
  };
}

function beat(id: string, content: string): GeneratedContent {
  return { id, content, generationType: 'narration', eventType: 'narration', metadata: {} };
}

/** Saved beats number `from` to `to` */
function told(from: number, to: number): CanonicalEvent[] {
  return Array.from({ length: to - from + 1 }, (_, index) => ({
    ...createMockEvent(), id: `event-${from + index}`, content: `Beat ${from + index}`,
  }));
}

type SSEHandler = (event: unknown) => void;

function createMockSSEService(): SSEService {
  const handlers: Map<string, Set<SSEHandler>> = new Map();
  const openHandlers: Set<() => void> = new Set();

  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    isConnected: vi.fn().mockReturnValue(true),
    getGameId: vi.fn().mockReturnValue('game-123'),
    getConnectionState: vi.fn().mockReturnValue('connected'),
    on: vi.fn((eventType: string, handler: SSEHandler) => {
      if (!handlers.has(eventType)) {
        handlers.set(eventType, new Set());
      }
      handlers.get(eventType)!.add(handler);
      return () => {
        handlers.get(eventType)?.delete(handler);
      };
    }),
    off: vi.fn(),
    offAll: vi.fn(),
    onOpen: vi.fn((handler: () => void) => {
      openHandlers.add(handler);
      return () => openHandlers.delete(handler);
    }),
    _open: () => openHandlers.forEach((handler) => handler()),
    // Helper for tests to emit events
    _emit: (eventType: string, event: unknown) => {
      const eventHandlers = handlers.get(eventType);
      if (eventHandlers) {
        eventHandlers.forEach((handler) => handler(event));
      }
    },
  } as unknown as SSEService & { _emit: (type: string, event: unknown) => void; _open: () => void };
}

function createMockGameService(): GameService {
  return {
    getGameId: vi.fn().mockReturnValue('game-123'),
    newGame: vi.fn().mockResolvedValue(createMockSession()),
    getSession: vi.fn().mockResolvedValue({
      session: createMockSession(),
      editorState: createMockEditorState(),
      playbackMode: 'stepping',
    }),
    listSaves: vi.fn().mockResolvedValue([]),
    saveGame: vi.fn().mockResolvedValue({
      id: 'save-1',
      gameId: 'game-123',
      name: 'Save 1',
      createdAt: new Date().toISOString(),
      turn: 1,
      location: 'Test Area',
    }),
    loadGame: vi.fn().mockResolvedValue(createMockSession()),
    getStory: vi.fn().mockResolvedValue({ beats: [], hasOlder: false }),
    getPending: vi.fn().mockResolvedValue({
      pending: null,
      editorState: createMockEditorState(),
    }),
    updateEditor: vi.fn().mockResolvedValue(createMockEditorState()),
    submit: vi.fn().mockResolvedValue({
      event: createMockEvent(),
      session: createMockSession(),
    }),
    regenerate: vi.fn().mockResolvedValue(undefined),
    inject: vi.fn().mockResolvedValue({
      event: createMockEvent(),
      session: createMockSession(),
    }),
    next: vi.fn().mockResolvedValue(undefined),
    setPlaybackMode: vi.fn().mockResolvedValue('paused'),
    getStatus: vi.fn().mockResolvedValue({
      system: {
        ai: { status: 'ok' },
        tts: { status: 'ok', queueLength: 0 },
        db: { status: 'ok' },
      },
      observation: {
        turn: 1,
        totalEvents: 0,
        eventsThisTurn: 0,
        currentLocation: 'Test Area',
        partySize: 1,
        npcsPresent: 0,
        sessionDuration: 0,
      },
    }),
  } as unknown as GameService;
}

// =============================================================================
// Tests
// =============================================================================

describe('GameStateManager', () => {
  let sseService: SSEService & { _emit: (type: string, event: unknown) => void; _open: () => void };
  let gameService: GameService;
  let manager: GameStateManager;

  beforeEach(() => {
    sseService = createMockSSEService() as SSEService & {
      _emit: (type: string, event: unknown) => void;
      _open: () => void;
    };
    gameService = createMockGameService();
    manager = new GameStateManager(sseService, gameService);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('initial state', () => {
    it('should start with initial state', () => {
      const state = manager.getState();
      expect(state.connected).toBe(false);
      expect(state.gameId).toBeNull();
      expect(state.session).toBeNull();
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
      expect(state.narrativeHistory).toEqual([]);
    });
  });

  describe('subscribe', () => {
    it('should notify listeners on state change', async () => {
      const listener = vi.fn();
      manager.subscribe(listener);

      await manager.startNewGame('Test Player');

      expect(listener).toHaveBeenCalled();
      const lastCall = listener.mock.calls[listener.mock.calls.length - 1][0];
      expect(lastCall.gameId).toBe('game-123');
    });

    it('should return unsubscribe function', async () => {
      const listener = vi.fn();
      const unsubscribe = manager.subscribe(listener);

      unsubscribe();
      await manager.startNewGame('Test Player');

      // Listener should not be called after unsubscribe
      // (it may have been called before unsubscribe during setup)
      const callsAfterUnsubscribe = listener.mock.calls.filter(
        (call: [ClientGameState]) => call[0].gameId === 'game-123'
      );
      expect(callsAfterUnsubscribe.length).toBe(0);
    });

    it('should handle listener errors gracefully', async () => {
      const errorListener = vi.fn().mockImplementation(() => {
        throw new Error('Listener error');
      });
      const normalListener = vi.fn();

      manager.subscribe(errorListener);
      manager.subscribe(normalListener);

      // Should not throw
      await expect(manager.startNewGame('Test Player')).resolves.not.toThrow();

      // Normal listener should still be called
      expect(normalListener).toHaveBeenCalled();
    });
  });

  describe('startNewGame', () => {
    it('should create a new game and update state', async () => {
      await manager.startNewGame('Test Player', 'A brave hero');

      expect(gameService.newGame).toHaveBeenCalledWith(
        'Test Player',
        'A brave hero', undefined);

      const state = manager.getState();
      expect(state.gameId).toBe('game-123');
      expect(state.session).not.toBeNull();
      expect(state.connected).toBe(true);
      expect(state.isLoading).toBe(false);
    });

    it('should connect to SSE stream', async () => {
      await manager.startNewGame('Test Player');

      expect(sseService.connect).toHaveBeenCalledWith('game-123');
    });

    it('should set loading state during operation', async () => {
      const states: boolean[] = [];
      manager.subscribe((state) => states.push(state.isLoading));

      await manager.startNewGame('Test Player');

      // Should have been true at some point
      expect(states).toContain(true);
      // Should end with false
      expect(states[states.length - 1]).toBe(false);
    });

    it('should handle errors', async () => {
      vi.mocked(gameService.newGame).mockRejectedValueOnce(
        new Error('Network error')
      );

      await expect(manager.startNewGame('Test Player')).rejects.toThrow(
        'Network error'
      );

      const state = manager.getState();
      expect(state.error).toBe('Network error');
      expect(state.isLoading).toBe(false);
    });
  });

  describe('initGame', () => {
    it('should load existing game and update state', async () => {
      await manager.initGame('game-123');

      expect(gameService.getSession).toHaveBeenCalledWith('game-123');
      expect(gameService.getPending).toHaveBeenCalledWith('game-123');
      expect(gameService.getStatus).toHaveBeenCalledWith('game-123');

      const state = manager.getState();
      expect(state.gameId).toBe('game-123');
      expect(state.session).not.toBeNull();
      expect(state.connected).toBe(true);
    });

    it('should connect to SSE stream', async () => {
      await manager.initGame('game-123');

      expect(sseService.connect).toHaveBeenCalledWith('game-123');
    });
  });

  describe('clearGame', () => {
    it('should reset state and disconnect', async () => {
      await manager.startNewGame('Test Player');

      manager.clearGame();

      expect(sseService.disconnect).toHaveBeenCalled();

      const state = manager.getState();
      expect(state.connected).toBe(false);
      expect(state.gameId).toBeNull();
      expect(state.session).toBeNull();
    });
  });

  describe('submitContent', () => {
    it('should submit action and update state', async () => {
      await manager.startNewGame('Test Player');
      await manager.submitContent({ type: 'ACCEPT' });

      expect(gameService.submit).toHaveBeenCalledWith('game-123', { type: 'ACCEPT' }, undefined);

      const state = manager.getState();
      expect(state.pendingContent).toBeNull();
      expect(state.narrativeHistory).toHaveLength(1);
    });

    it('should throw if no game ID is set', async () => {
      await expect(manager.submitContent({ type: 'ACCEPT' })).rejects.toThrow(
        'No game ID available'
      );
    });
  });

  describe('regenerateContent', () => {
    it('should request regeneration', async () => {
      await manager.startNewGame('Test Player');
      await manager.regenerateContent('Make it more dramatic');

      expect(gameService.regenerate).toHaveBeenCalledWith(
        'game-123',
        'Make it more dramatic'
      );
    });

    it('should set editor status to generating', async () => {
      await manager.startNewGame('Test Player');

      const states: string[] = [];
      manager.subscribe((state) => {
        if (state.editorState?.status) {
          states.push(state.editorState.status);
        }
      });

      await manager.regenerateContent();

      expect(states).toContain('generating');
    });
  });

  describe('injectContent', () => {
    it('should inject content and add to narrative history', async () => {
      await manager.startNewGame('Test Player');
      await manager.injectContent('A dragon appears!', 'narration');

      expect(gameService.inject).toHaveBeenCalledWith(
        'game-123',
        'A dragon appears!',
        'narration',
        undefined
      );

      const state = manager.getState();
      expect(state.narrativeHistory).toHaveLength(1);
    });

    it('should pass speaker for dialogue', async () => {
      await manager.startNewGame('Test Player');
      await manager.injectContent('Hello!', 'npc_dialogue', 'Guard');

      expect(gameService.inject).toHaveBeenCalledWith(
        'game-123',
        'Hello!',
        'npc_dialogue',
        'Guard'
      );
    });
  });

  describe('triggerNext', () => {
    it('should trigger next generation', async () => {
      await manager.startNewGame('Test Player');
      await manager.triggerNext({ type: 'narration' });

      expect(gameService.next).toHaveBeenCalledWith('game-123', {
        type: 'narration',
      });
    });
  });

  describe('setPlaybackMode', () => {
    it('should set playback mode', async () => {
      await manager.startNewGame('Test Player');
      await manager.setPlaybackMode('paused');

      expect(gameService.setPlaybackMode).toHaveBeenCalledWith(
        'game-123',
        'paused'
      );
      expect(manager.getState().playbackMode).toBe('paused');
    });

    it('should keep the mode of the server when it refuses the change', async () => {
      await manager.initGame('game-123');
      vi.mocked(gameService.setPlaybackMode).mockRejectedValue(new Error('No'));
      await expect(manager.setPlaybackMode('auto')).rejects.toThrow('No');
      expect(manager.getState().playbackMode).toBe('stepping');
    });

    it('should show the mode of the server when a game is opened or the stream comes back', async () => {
      await manager.initGame('game-123');
      expect(manager.getState().playbackMode).toBe('stepping');
      vi.mocked(gameService.getSession).mockResolvedValue({
        session: createMockSession(), editorState: createMockEditorState(), playbackMode: 'stopped',
      });
      sseService._open();
      await vi.waitFor(() => expect(manager.getState().playbackMode).toBe('stopped'));
    });

    it('should follow a change on another page, also while an older answer is on its way', async () => {
      await manager.initGame('game-123');
      sseService._open();
      sseService._emit('playback_changed', { type: 'playback_changed', mode: 'paused' });
      expect(manager.getState().playbackMode).toBe('paused');
      await new Promise((resolve) => setTimeout(resolve));
      expect(manager.getState().playbackMode).toBe('paused');
    });
  });

  describe('two Dungeon Master pages on one game', () => {
    const contents = (): string[] => manager.getState().narrativeHistory.map(({ content }) => content);
    const beatAt = (second: number): CanonicalEvent => ({
      ...createMockEvent(), id: `event-${second}`, content: `Beat ${second}`,
      timestamp: new Date(Date.UTC(2026, 11, 24, 12, 0, second)).toISOString(),
    });
    const hear = (second: number): void =>
      sseService._emit('beat_added', { type: 'beat_added', beat: beatAt(second) });

    beforeEach(async () => {
      vi.mocked(gameService.getPending).mockResolvedValue({
        pending: beat('gen-1', 'Offered beat'), editorState: createMockEditorState(),
      });
      await manager.initGame('game-123');
    });

    it('should show a beat that was accepted on the other page, once', () => {
      hear(1);
      hear(1);
      expect(contents()).toEqual(['Beat 1']);
    });

    it('should show its own beat once, whether the stream or the answer is faster', async () => {
      vi.mocked(gameService.submit).mockImplementation(async () => {
        hear(1);
        return { event: beatAt(1), session: createMockSession() };
      });
      await manager.submitContent({ type: 'ACCEPT' });
      hear(1);
      expect(contents()).toEqual(['Beat 1']);
    });

    it('should keep the order of the story when its own answer overtakes the stream', async () => {
      vi.mocked(gameService.submit).mockResolvedValue({ event: beatAt(2), session: createMockSession() });
      await manager.submitContent({ type: 'ACCEPT' });
      hear(1);
      hear(3);
      expect(contents()).toEqual(['Beat 1', 'Beat 2', 'Beat 3']);
    });

    it('should no longer offer a beat that was answered on the other page', () => {
      expect(manager.getState().pendingContent?.id).toBe('gen-1');
      sseService._emit('editor_state', {
        type: 'editor_state', editorState: { pending: false, editedContent: null, status: 'idle' },
      });
      expect(manager.getState().pendingContent).toBeNull();
    });

    it('should catch up when it answers a beat that is gone', async () => {
      vi.mocked(gameService.submit).mockRejectedValue(new GameServiceError('BEAT_GONE', 'Already answered', 409));
      vi.mocked(gameService.getStory).mockResolvedValue({ beats: [beatAt(1)], hasOlder: false });
      vi.mocked(gameService.getPending).mockResolvedValue({ pending: null, editorState: createMockEditorState() });
      await expect(manager.submitContent({ type: 'ACCEPT' })).rejects.toThrow('Already answered');
      expect(gameService.submit).toHaveBeenCalledWith('game-123', { type: 'ACCEPT' }, 'gen-1');
      await vi.waitFor(() => expect(contents()).toEqual(['Beat 1']));
      expect(manager.getState().pendingContent).toBeNull();
    });
  });

  describe('saveGame', () => {
    it('should save the game', async () => {
      await manager.startNewGame('Test Player');
      await manager.saveGame('My Save');

      expect(gameService.saveGame).toHaveBeenCalledWith('game-123', 'My Save');
    });
  });

  describe('updateEditorContent', () => {
    it('should update editor content locally and on server', async () => {
      await manager.startNewGame('Test Player');
      await manager.updateEditorContent('New content');

      expect(gameService.updateEditor).toHaveBeenCalledWith('game-123', {
        editedContent: 'New content',
        status: 'editing',
      });
    });

    it('should update local state immediately', async () => {
      await manager.startNewGame('Test Player');

      // Make updateEditor hang to check local state is updated first
      let resolveUpdate: () => void;
      vi.mocked(gameService.updateEditor).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveUpdate = () => resolve(createMockEditorState());
          })
      );

      const updatePromise = manager.updateEditorContent('New content');

      // Check state before server responds
      const state = manager.getState();
      expect(state.editorState?.editedContent).toBe('New content');

      // Resolve the server call
      resolveUpdate!();
      await updatePromise;
    });
  });

  describe('playing without a refresh', () => {
    it('should open a new game on the scene written while it was created', async () => {
      const opening = beat('gen-opening', 'You arrive at the crossroads.');
      vi.mocked(gameService.getPending).mockResolvedValue({
        pending: opening,
        editorState: createMockEditorState(),
      });

      await manager.startNewGame('Test Player');

      const state = manager.getState();
      expect(state.pendingContent).toEqual(opening);
      expect(state.editorState?.pending).toBe(opening.content);
      expect(state.isLoading).toBe(false);
    });

    it('should keep the next beat when it arrives before the answer to Accept', async () => {
      await manager.startNewGame('Test Player');
      sseService._emit('generation_complete', {
        type: 'generation_complete', generationId: 'gen-1', content: 'First beat',
      });
      vi.mocked(gameService.submit).mockImplementation(async () => {
        // In auto mode the server writes the next beat before it answers.
        sseService._emit('generation_complete', {
          type: 'generation_complete', generationId: 'gen-2', content: 'Second beat',
        });
        return { event: createMockEvent(), session: createMockSession() };
      });

      await manager.submitContent({ type: 'ACCEPT' });

      const state = manager.getState();
      expect(state.pendingContent?.content).toBe('Second beat');
      expect(state.editorState?.pending).toBe('Second beat');
      expect(state.narrativeHistory).toHaveLength(1);
    });

    it('should show an accepted beat while the next one is still being written', async () => {
      await manager.startNewGame('Test Player');
      sseService._emit('generation_complete', {
        type: 'generation_complete', generationId: 'gen-1', content: 'First beat', eventType: 'narration',
      });
      const submit = vi.mocked(gameService.submit).getMockImplementation()!;
      vi.mocked(gameService.submit).mockImplementation(async (...args) => {
        sseService._emit('editor_state', {
          type: 'editor_state', editorState: { pending: false, editedContent: null, status: 'idle' },
        });
        sseService._emit('generation_started', { type: 'generation_started', contentType: 'dm_continuation' });
        return submit(...args);
      });
      await manager.submitContent({ type: 'ACCEPT' });

      expect(manager.getState()).toMatchObject({
        isLoading: true, pendingContent: null, editorState: { pending: null, status: 'generating' },
      });
      expect(manager.getState().narrativeHistory).toHaveLength(1);

      sseService._emit('generation_complete', {
        type: 'generation_complete', generationId: 'gen-2', content: 'Second beat', eventType: 'narration',
      });
      expect(manager.getState()).toMatchObject({ isLoading: false, editorState: { status: 'editing' } });
    });

    it('should go on waiting when a beat the DM wrote is saved before the next one is ready', async () => {
      await manager.startNewGame('Test Player');
      const inject = vi.mocked(gameService.inject).getMockImplementation()!;
      vi.mocked(gameService.inject).mockImplementation(async (...args) => {
        sseService._emit('generation_started', { type: 'generation_started', contentType: 'dm_continuation' });
        return inject(...args);
      });
      await manager.injectContent('Rain falls.', 'narration');
      expect(manager.getState()).toMatchObject({ isLoading: true, editorState: { status: 'generating' } });
      expect(manager.getState().narrativeHistory).toHaveLength(1);
    });

    it('should stop waiting when the stream comes back after the storyteller failed', async () => {
      await manager.startNewGame('Test Player');
      sseService._emit('generation_started', { type: 'generation_started', contentType: 'dm_continuation' });
      sseService._emit('editor_state', {
        type: 'editor_state', editorState: { pending: false, editedContent: null, status: 'idle' },
      });
      expect(manager.getState()).toMatchObject({ isLoading: false, editorState: { status: 'idle' } });
    });

    it('should wait for the beat that is being written when the page is opened', async () => {
      const getSession = vi.mocked(gameService.getSession).getMockImplementation()!;
      vi.mocked(gameService.getSession).mockImplementation(async (...args) => ({
        ...await getSession(...args),
        editorState: { pending: null, editedContent: null, status: 'generating' },
      }));
      await manager.initGame('game-123');
      expect(manager.getState().isLoading).toBe(true);
    });

    it('should show what kind of beat was offered and who acts in it', async () => {
      await manager.startNewGame('Test Player');
      sseService._emit('generation_complete', {
        type: 'generation_complete',
        generationId: 'gen-1',
        content: 'I will not leave him.',
        eventType: 'party_dialogue',
        metadata: { speaker: 'Mira' },
      });

      expect(manager.getState().pendingContent).toMatchObject({
        eventType: 'party_dialogue',
        metadata: { speaker: 'Mira' },
      });
    });
  });

  describe('coming back to a game', () => {
    const contents = (): string[] => manager.getState().narrativeHistory.map(({ content }) => content);
    const beats = (from: number, to: number): string[] => told(from, to).map(({ content }) => content);
    const saved = (from: number, to: number, hasOlder = false): void => {
      vi.mocked(gameService.getStory).mockResolvedValue({ beats: told(from, to), hasOlder });
    };
    const waiting = (pending: GeneratedContent | null, status: DMEditorState['status'] = 'editing'): void => {
      const editorState: DMEditorState = {
        pending: pending?.content ?? null, editedContent: null, status: pending ? 'editing' : status,
      };
      vi.mocked(gameService.getPending).mockResolvedValue({ pending, editorState });
      vi.mocked(gameService.getSession).mockResolvedValue({ session: createMockSession(), editorState, playbackMode: 'auto' });
    };
    const streamComesBack = async (): Promise<void> => {
      sseService._open();
      await vi.waitFor(() => expect(gameService.getStory).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve));
    };

    it('should show the saved story after a reload', async () => {
      saved(1, 3);
      await manager.initGame('game-123');
      expect(contents()).toEqual(beats(1, 3));
      expect(manager.getState().hasOlderBeats).toBe(false);
    });

    it('should show what was missed while the stream was cut, and nothing twice', async () => {
      saved(1, 3);
      await manager.initGame('game-123');
      saved(1, 5);
      await streamComesBack();
      expect(contents()).toEqual(beats(1, 5));
      await streamComesBack();
      expect(contents()).toEqual(beats(1, 5));
    });

    it('should not show a beat twice when its answer comes after the stream is back', async () => {
      saved(1, 1);
      await manager.initGame('game-123');
      saved(1, 2);
      vi.mocked(gameService.submit).mockImplementation(async () => {
        await streamComesBack();
        return { event: told(2, 2)[0]!, session: createMockSession() };
      });
      await manager.submitContent({ type: 'ACCEPT' });
      expect(contents()).toEqual(beats(1, 2));
    });

    it('should keep a beat that is accepted while the story is on its way', async () => {
      saved(1, 1);
      await manager.initGame('game-123');
      let answer!: (page: { beats: CanonicalEvent[]; hasOlder: boolean }) => void;
      vi.mocked(gameService.getStory).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      sseService._open();
      manager.addToNarrativeHistory(told(2, 2)[0]!);
      answer({ beats: told(1, 1), hasOlder: false });
      await new Promise((resolve) => setTimeout(resolve));
      expect(contents()).toEqual(beats(1, 2));
    });

    it('should replace a beat that was accepted elsewhere while the stream was cut', async () => {
      waiting(beat('old', 'Rain falls.'));
      await manager.initGame('game-123');
      waiting(beat('new', 'The sun comes out.'));
      await streamComesBack();
      expect(manager.getState().pendingContent?.id).toBe('new');
      expect(manager.getState().editorState?.pending).toBe('The sun comes out.');
    });

    it('should leave the waiting beat alone when it is still the same', async () => {
      waiting(beat('old', 'Rain falls.'));
      await manager.initGame('game-123');
      const before = manager.getState().editorState;
      waiting(beat('old', 'Rain falls.'));
      await streamComesBack();
      expect(manager.getState().editorState).toEqual(before);
    });

    it('should wait for the next beat when the old one was accepted elsewhere', async () => {
      waiting(beat('old', 'Rain falls.'));
      await manager.initGame('game-123');
      waiting(null, 'generating');
      await streamComesBack();
      expect(manager.getState().pendingContent).toBeNull();
      expect(manager.getState().editorState?.status).toBe('generating');
      expect(manager.getState().isLoading).toBe(true);
    });

    it('should not let a slow answer undo a beat that arrived meanwhile', async () => {
      await manager.initGame('game-123');
      waiting(beat('old', 'Rain falls.'));
      sseService._open();
      sseService._emit('generation_complete', { generationId: 'new', content: 'The sun comes out.' });
      await new Promise((resolve) => setTimeout(resolve));
      expect(manager.getState().pendingContent?.id).toBe('new');
    });

    it('should put older beats before the newest ones, on demand and once', async () => {
      saved(51, 100, true);
      await manager.initGame('game-123');
      expect(manager.getState().hasOlderBeats).toBe(true);
      saved(1, 50);
      await Promise.all([manager.loadOlderBeats(), manager.loadOlderBeats()]);
      expect(gameService.getStory).toHaveBeenLastCalledWith('game-123', 'event-51');
      expect(contents()).toEqual(beats(1, 100));
      expect(manager.getState().hasOlderBeats).toBe(false);
    });

    it('should keep the older beats that are shown when the stream comes back', async () => {
      saved(51, 100, true);
      await manager.initGame('game-123');
      saved(1, 50);
      await manager.loadOlderBeats();
      saved(52, 101, true);
      await streamComesBack();
      expect(contents()).toEqual(beats(1, 101));
      expect(manager.getState().hasOlderBeats).toBe(false);
    });

    it('should leave no gap when more was missed than is sent at once', async () => {
      saved(1, 3);
      await manager.initGame('game-123');
      saved(51, 100, true);
      await streamComesBack();
      expect(contents()).toEqual(beats(51, 100));
      expect(manager.getState().hasOlderBeats).toBe(true);
    });
  });

  describe('SSE event handling', () => {
    beforeEach(async () => {
      await manager.startNewGame('Test Player');
    });

    describe('generation_started', () => {
      it('should set loading state', () => {
        sseService._emit('generation_started', {
          type: 'generation_started',
          generationId: 'gen-1',
          timestamp: new Date().toISOString(),
        });

        const state = manager.getState();
        expect(state.isLoading).toBe(true);
      });
    });

    describe('generation_complete', () => {
      it('should update pending content and editor state', () => {
        sseService._emit('generation_complete', {
          type: 'generation_complete',
          generationId: 'gen-1',
          content: 'Generated content',
          timestamp: new Date().toISOString(),
        });

        const state = manager.getState();
        expect(state.isLoading).toBe(false);
        expect(state.pendingContent).not.toBeNull();
        expect(state.pendingContent?.content).toBe('Generated content');
        expect(state.editorState?.status).toBe('editing');
        expect(state.editorState?.pending).toBe('Generated content');
      });
    });

    describe('generation_error', () => {
      it('should set error state', () => {
        sseService._emit('generation_error', {
          type: 'generation_error',
          generationId: 'gen-1',
          error: 'Generation failed',
          retryable: true,
          timestamp: new Date().toISOString(),
        });

        const state = manager.getState();
        expect(state.isLoading).toBe(false);
        expect(state.error).toBe('Generation failed');
      });

      it('should take back the beat that was replaced, so that it cannot be accepted', () => {
        sseService._emit('generation_complete', {
          type: 'generation_complete', generationId: 'gen-1', content: 'An older beat.',
        });
        sseService._emit('generation_error', { type: 'generation_error', error: 'It took too long.' });

        expect(manager.getState().pendingContent).toBeNull();
        expect(manager.getState().editorState?.status).toBe('idle');
      });

      it('should update AI status to error', () => {
        // First set up system status
        manager['updateState']({
          systemStatus: {
            ai: { status: 'ok' },
            tts: { status: 'ok', queueLength: 0 },
            db: { status: 'ok' },
          },
        });

        sseService._emit('generation_error', {
          type: 'generation_error',
          generationId: 'gen-1',
          error: 'Generation failed',
          retryable: true,
          timestamp: new Date().toISOString(),
        });

        const state = manager.getState();
        expect(state.systemStatus?.ai.status).toBe('error');
        expect(state.systemStatus?.ai.errorMessage).toBe('Generation failed');
      });
    });

    describe('state_changed', () => {
      it('should update session state', () => {
        sseService._emit('state_changed', {
          type: 'state_changed',
          previousState: 'idle',
          newState: 'generating',
          timestamp: new Date().toISOString(),
        });

        // Session should still exist after state change
        const state = manager.getState();
        expect(state.session).not.toBeNull();
      });
    });

    describe('editor_state', () => {
      it('should take the edited text and status from the server', () => {
        sseService._emit('generation_complete', {
          type: 'generation_complete',
          generationId: 'gen-1',
          content: 'Offered beat',
        });
        sseService._emit('editor_state', {
          type: 'editor_state',
          editorState: { pending: true, editedContent: 'Edited beat', status: 'editing' },
        });

        const state = manager.getState();
        expect(state.editorState).toEqual({
          pending: 'Offered beat',
          editedContent: 'Edited beat',
          status: 'editing',
        });
      });

      it('should fetch a beat that finished while the stream was not connected', async () => {
        vi.mocked(gameService.getPending).mockResolvedValue({
          pending: beat('gen-missed', 'The beat nobody announced'),
          editorState: createMockEditorState(),
        });

        // The server sends this snapshot on every connection and reconnection.
        sseService._emit('editor_state', {
          type: 'editor_state',
          editorState: { pending: true, editedContent: null, status: 'editing' },
        });

        await vi.waitFor(() =>
          expect(manager.getState().pendingContent?.id).toBe('gen-missed'));
        expect(manager.getState().isLoading).toBe(false);
      });

      it('should not bring back an older beat when a newer one arrives first', async () => {
        let answer: (value: Awaited<ReturnType<GameService['getPending']>>) => void = () => {};
        vi.mocked(gameService.getPending).mockReturnValue(
          new Promise(resolve => { answer = resolve; }));
        sseService._emit('editor_state', {
          type: 'editor_state',
          editorState: { pending: true, editedContent: null, status: 'editing' },
        });
        sseService._emit('generation_complete', {
          type: 'generation_complete',
          generationId: 'gen-new',
          content: 'Newer beat',
        });
        answer({ pending: beat('gen-old', 'Older beat'), editorState: createMockEditorState() });
        await Promise.resolve();
        await Promise.resolve();

        expect(manager.getState().pendingContent?.id).toBe('gen-new');
      });
    });

    describe('tts_started', () => {
      it('should mark narrative entry as playing', () => {
        // Add a narrative entry first
        const event = createMockEvent();
        manager.addToNarrativeHistory(event);

        sseService._emit('tts_started', {
          type: 'tts_started',
          requestId: event.id,
          timestamp: new Date().toISOString(),
        });

        const state = manager.getState();
        const entry = state.narrativeHistory.find((e) => e.id === event.id);
        expect(entry?.isTTSPlaying).toBe(true);
      });
    });

    describe('tts_complete', () => {
      it('should mark narrative entry as not playing', () => {
        // Add a narrative entry and start TTS
        const event = createMockEvent();
        manager.addToNarrativeHistory(event);

        sseService._emit('tts_started', {
          type: 'tts_started',
          requestId: event.id,
          timestamp: new Date().toISOString(),
        });

        sseService._emit('tts_complete', {
          type: 'tts_complete',
          requestId: event.id,
          durationMs: 1000,
          timestamp: new Date().toISOString(),
        });

        const state = manager.getState();
        const entry = state.narrativeHistory.find((e) => e.id === event.id);
        expect(entry?.isTTSPlaying).toBe(false);
      });
    });
  });

  describe('addToNarrativeHistory', () => {
    it('should add event to narrative history', async () => {
      await manager.startNewGame('Test Player');

      const event = createMockEvent();
      manager.addToNarrativeHistory(event);

      const state = manager.getState();
      expect(state.narrativeHistory).toHaveLength(1);
      const entry = state.narrativeHistory[0]!;
      expect(entry.id).toBe(event.id);
      expect(entry.content).toBe(event.content);
      expect(entry.type).toBe(event.eventType);
    });

    it('should preserve speaker for dialogue events', async () => {
      await manager.startNewGame('Test Player');

      const event: CanonicalEvent = {
        ...createMockEvent(),
        eventType: 'npc_dialogue',
        speaker: 'Guard',
      };
      manager.addToNarrativeHistory(event);

      const state = manager.getState();
      const entry = state.narrativeHistory[0]!;
      expect(entry.speaker).toBe('Guard');
    });

    it('should convert timestamp to Date', async () => {
      await manager.startNewGame('Test Player');

      const event = createMockEvent();
      manager.addToNarrativeHistory(event);

      const state = manager.getState();
      const entry = state.narrativeHistory[0]!;
      expect(entry.timestamp).toBeInstanceOf(Date);
    });
  });
});

describe('createInitialState', () => {
  it('should return initial state object', () => {
    const state = createInitialState();

    expect(state.connected).toBe(false);
    expect(state.gameId).toBeNull();
    expect(state.session).toBeNull();
    expect(state.editorState).toBeNull();
    expect(state.pendingContent).toBeNull();
    expect(state.systemStatus).toBeNull();
    expect(state.observation).toBeNull();
    expect(state.isLoading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.narrativeHistory).toEqual([]);
  });
});
