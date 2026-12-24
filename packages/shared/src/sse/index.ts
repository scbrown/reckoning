/**
 * SSE (Server-Sent Events) Types
 *
 * Shared interfaces for real-time event streaming between server and client.
 */

// =============================================================================
// Base Event Interface
// =============================================================================

interface BaseSSEEvent {
  /** Timestamp when the event was created */
  timestamp: string;
}

// =============================================================================
// Generation Events
// =============================================================================

export interface GenerationStartedEvent extends BaseSSEEvent {
  type: 'generation_started';
  /** Unique ID for this generation request */
  generationId: string;
}

export interface GenerationCompleteEvent extends BaseSSEEvent {
  type: 'generation_complete';
  /** Unique ID for this generation request */
  generationId: string;
  /** Generated content */
  content: string;
  /** Event type classification */
  eventType: string;
  /** Additional metadata (speaker, suggested actions, etc.) */
  metadata?: import('../game/generation.js').GenerationMetadata;
}

export interface GenerationErrorEvent extends BaseSSEEvent {
  type: 'generation_error';
  /** Unique ID for this generation request */
  generationId: string;
  /** Error message */
  error: string;
  /** Whether the error is retryable */
  retryable: boolean;
}

// =============================================================================
// State Events
// =============================================================================

export interface StateChangedEvent extends BaseSSEEvent {
  type: 'state_changed';
  /** Previous state */
  previousState: string;
  /** New state */
  newState: string;
}

/** The players' screen shows something else now, and asks for it anew */
export interface ViewChangedEvent extends BaseSSEEvent {
  type: 'view_changed';
}

export interface BeatAddedEvent extends BaseSSEEvent {
  type: 'beat_added';
  /** The beat as it was saved */
  beat: import('../game/events.js').CanonicalEvent;
}

export interface PlaybackChangedEvent extends BaseSSEEvent {
  type: 'playback_changed';
  mode: import('../game/dm.js').PlaybackMode;
}

// =============================================================================
// TTS Events
// =============================================================================

export interface TTSStartedEvent extends BaseSSEEvent {
  type: 'tts_started';
  /** TTS request ID */
  requestId: string;
}

export interface TTSCompleteEvent extends BaseSSEEvent {
  type: 'tts_complete';
  /** TTS request ID */
  requestId: string;
  /** Duration in milliseconds */
  durationMs?: number;
}

// =============================================================================
// Editor Events
// =============================================================================

export interface EditorStateEvent extends BaseSSEEvent {
  type: 'editor_state';
  /** The editor as the server has it. Also sent on every (re)connection. */
  editorState: {
    /** Whether a beat is waiting for the DM */
    pending: boolean;
    editedContent: string | null;
    status: 'idle' | 'editing' | 'generating' | 'regenerating';
  };
}

// =============================================================================
// Party Events
// =============================================================================

export interface PartyChangedEvent extends BaseSSEEvent {
  type: 'party_changed';
  /** The updated party */
  party: import('../game/types.js').Party;
}

// =============================================================================
// System Events
// =============================================================================

export interface HeartbeatEvent extends BaseSSEEvent {
  type: 'heartbeat';
}

// =============================================================================
// Emergence Events
// =============================================================================

export interface EmergenceDetectedEvent extends BaseSSEEvent {
  type: 'emergence_detected';
  /** The emergence opportunity detected */
  opportunity: import('../emergence/index.js').EmergenceOpportunity;
  /** Unique notification ID for tracking acknowledgment */
  notificationId: string;
}

// =============================================================================
// Union Type
// =============================================================================

/**
 * All possible SSE event types
 */
export type SSEEvent =
  | GenerationStartedEvent
  | GenerationCompleteEvent
  | GenerationErrorEvent
  | StateChangedEvent
  | ViewChangedEvent
  | BeatAddedEvent
  | PlaybackChangedEvent
  | TTSStartedEvent
  | TTSCompleteEvent
  | EditorStateEvent
  | PartyChangedEvent
  | HeartbeatEvent
  | EmergenceDetectedEvent;

/**
 * Extract event type string from SSEEvent union
 */
export type SSEEventType = SSEEvent['type'];

/**
 * Get specific event type by its type field
 */
export type SSEEventByType<T extends SSEEventType> = Extract<
  SSEEvent,
  { type: T }
>;
