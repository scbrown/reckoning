/**
 * Party View Entry Point
 *
 * Display-only cinematic view for showing narration, avatars, and scene.
 * Designed for TV/projector display during tabletop sessions.
 *
 * URL: /game/:id/view/party
 */

import { CharacterCard } from './components/character-card.js';
import { NarrationDisplay, SpeechBubble } from './components/shared/index.js';
import { SSEService } from './services/sse/index.js';
import { TTSService } from './services/tts/index.js';
import type { PartyViewState } from './services/view/types.js';

// =============================================================================
// Types
// =============================================================================

interface NarrativeEntry {
  id: string;
  type: 'narration' | 'party_dialogue' | 'npc_dialogue' | 'party_action' | 'npc_action' | 'environment' | 'dm_injection';
  content: string;
  speaker?: string;
  timestamp: Date;
  isTTSPlaying?: boolean;
}

// =============================================================================
// DOM Elements
// =============================================================================

const loadingState = document.getElementById('loading-state');
const errorState = document.getElementById('error-state');
const errorMessage = document.getElementById('error-message');
const mainView = document.getElementById('main-view');
const areaNameEl = document.getElementById('area-name');
const sceneNameEl = document.getElementById('scene-name');
const sceneMoodEl = document.getElementById('scene-mood');
const avatarStageEl = document.getElementById('avatar-stage');
const narrationDisplayEl = document.getElementById('narration-display');
const connectionDot = document.getElementById('connection-dot');
const connectionText = document.getElementById('connection-text');

// =============================================================================
// Services
// =============================================================================

const sseService = new SSEService({ eventsUrl: (id) => `/api/view/${id}/party/events` });
const ttsService = new TTSService({ autoPlay: true });

// =============================================================================
// Components
// =============================================================================

let narrationDisplay: NarrationDisplay | null = null;
let speechBubble: SpeechBubble | null = null;

// =============================================================================
// State
// =============================================================================

let gameId: string | null = null;
let narrativeHistory: NarrativeEntry[] = [];
let spokenStory = '[]';
/** Counts the times the story was asked for: a late answer must not undo a newer one */
let refreshes = 0;

// =============================================================================
// UI Helpers
// =============================================================================

function showLoading(): void {
  loadingState?.classList.remove('hidden');
  errorState?.classList.add('hidden');
  mainView?.classList.add('hidden');
}

function showError(message: string): void {
  loadingState?.classList.add('hidden');
  errorState?.classList.remove('hidden');
  mainView?.classList.add('hidden');
  if (errorMessage) {
    errorMessage.textContent = message;
  }
}

function showMainView(): void {
  loadingState?.classList.add('hidden');
  errorState?.classList.add('hidden');
  mainView?.classList.remove('hidden');
}

function updateConnectionStatus(state: 'connected' | 'disconnected' | 'connecting'): void {
  if (connectionDot) {
    connectionDot.className = `connection-dot ${state}`;
  }
  if (connectionText) {
    connectionText.textContent = state.charAt(0).toUpperCase() + state.slice(1);
  }
}

// =============================================================================
// URL Parsing
// =============================================================================

function getGameIdFromUrl(): string | null {
  // Expected URL format: /game/:id/view/party or ?gameId=xxx
  const urlParams = new URLSearchParams(window.location.search);
  const queryGameId = urlParams.get('gameId');
  if (queryGameId) return queryGameId;

  // Try to parse from path
  const pathMatch = window.location.pathname.match(/\/game\/([^/]+)\/view\/party/);
  if (pathMatch) return pathMatch[1] ?? null;

  return null;
}

// =============================================================================
// API
// =============================================================================

async function fetchPartyViewState(gameId: string): Promise<PartyViewState> {
  const response = await fetch(`/api/view/${gameId}/party`);
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: { message: 'Unknown error' } }));
    throw new Error(error.error?.message || `HTTP ${response.status}`);
  }
  return response.json();
}

// =============================================================================
// Rendering
// =============================================================================

function updateAreaName(state: PartyViewState): void {
  if (areaNameEl && state.area) {
    areaNameEl.textContent = state.area.name;
  }
}

function updateSceneInfo(state: PartyViewState): void {
  for (const [element, text] of [[sceneNameEl, state.scene?.name], [sceneMoodEl, state.scene?.mood]] as const) {
    if (!element) continue;
    element.textContent = text ?? '';
    element.hidden = !text;
  }
}

/**
 * Read out a beat once it joins the story. An offered beat is the DM's secret
 * until then.
 */
function speakNewNarration(state: PartyViewState): void {
  const latest = state.narration[state.narration.length - 1];
  const story = JSON.stringify(state.narration);
  if (latest && story !== spokenStory) {
    ttsService.speak({ text: latest, role: 'narrator' }).catch(console.error);
  }
  spokenStory = story;
}

function updateNarration(state: PartyViewState): void {
  // Convert string narration to NarrativeEntry format
  const newEntries: NarrativeEntry[] = state.narration.map((text, index) => {
    // Check if text has speaker prefix (e.g., "Character: dialogue")
    const speakerMatch = text.match(/^([^:]+):\s*(.+)$/);
    const hasSpeaker = speakerMatch !== null && speakerMatch[1] !== undefined && speakerMatch[1].length < 30;

    const entry: NarrativeEntry = {
      id: `narr-${index}-${Date.now()}`,
      type: (hasSpeaker ? 'party_dialogue' : 'narration') as NarrativeEntry['type'],
      content: hasSpeaker ? speakerMatch[2]! : text,
      timestamp: new Date(),
      isTTSPlaying: false,
    };
    if (hasSpeaker) entry.speaker = speakerMatch[1]!;
    return entry;
  });

  narrativeHistory = newEntries;
  narrationDisplay?.update(narrativeHistory as unknown as import('./state/types.js').NarrativeEntry[]);
}

function updateParty(state: PartyViewState): void {
  avatarStageEl?.replaceChildren(...state.avatars.map(({ id, name, role, health, maxHealth }) => {
    const percent = CharacterCard.calculateHealthPercent({ health, maxHealth });
    const element = (tag: string, className: string, ...content: (string | Node)[]): HTMLElement => {
      const made = document.createElement(tag);
      made.className = className;
      made.append(...content);
      return made;
    };
    const fill = element('span', CharacterCard.getHealthClass(percent));
    fill.style.width = `${percent}%`;

    const portrait = element('div', 'party-member-portrait', name.charAt(0).toUpperCase());
    portrait.setAttribute('aria-hidden', 'true');
    const member = element('li', 'party-member',
      portrait,
      element('div', 'party-member-text',
        element('div', 'party-member-name', name),
        element('div', 'party-member-role', role),
        element('div', 'party-member-health',
          element('div', 'party-member-bar', fill),
          element('span', '', `${health} / ${maxHealth}`),
        ),
      ),
    );
    member.setAttribute('data-character-id', id);
    return member;
  }));
}

/**
 * Show as many of the newest beats as fit, each from its first line. Nobody scrolls on this
 * screen, so a newest beat that is longer than the screen gets smaller letters.
 */
function fitStory(): void {
  const box = narrationDisplayEl?.querySelector<HTMLElement>('.narration-entries');
  const beats = Array.from(box?.querySelectorAll<HTMLElement>('.narrative-entry') ?? []);
  const newest = beats[beats.length - 1];
  if (!box || !newest) return;

  box.style.paddingBottom = '0';
  for (let size = 100; size >= 40; size -= 5) {
    box.style.fontSize = `${size}%`;
    if (newest.offsetHeight <= box.clientHeight) break;
  }
  const end = newest.offsetTop + newest.offsetHeight;
  const first = beats.find(({ offsetTop }) => end - offsetTop <= box.clientHeight) ?? newest;
  box.style.paddingBottom = `${Math.max(0, box.clientHeight - (end - first.offsetTop))}px`;
  box.scrollTop = first.offsetTop;
}

function show(state: PartyViewState): void {
  updateAreaName(state);
  updateSceneInfo(state);
  updateParty(state);
  updateNarration(state);
  fitStory();
}

// =============================================================================
// SSE Event Handlers
// =============================================================================

function setupSSEHandlers(): void {
  // This stream says only that there is something new
  sseService.on('view_changed', () => {
    if (gameId) {
      const refresh = ++refreshes;
      fetchPartyViewState(gameId)
        .then(state => {
          if (refresh !== refreshes) return;
          show(state);
          speakNewNarration(state);
        })
        .catch(err => console.error('[PartyView] Failed to refresh state:', err));
    }
  });

  // Connection state changes
  setInterval(() => {
    const state = sseService.getConnectionState();
    updateConnectionStatus(state === 'connected' ? 'connected' : state === 'connecting' ? 'connecting' : 'disconnected');
  }, 1000);
}

// =============================================================================
// TTS Integration
// =============================================================================

function setupTTSHandlers(): void {
  ttsService.setCallbacks({
    onStart: (item) => {
      console.log('[PartyView] TTS started:', item.id);
      const speaker = item.request.speaker;
      if (speaker) {
        speechBubble?.show(speaker, item.request.text);
      }
    },
    onEnd: (item) => {
      console.log('[PartyView] TTS ended:', item.id);
      const speaker = item.request.speaker;
      if (speaker) {
        speechBubble?.scheduleFade(speaker);
      }
    },
    onError: (item, error) => {
      console.error('[PartyView] TTS error:', item.id, error);
      const speaker = item.request.speaker;
      if (speaker) {
        speechBubble?.hide(speaker);
      }
    },
  });
}

// =============================================================================
// Initialization
// =============================================================================

async function initialize(): Promise<void> {
  console.log('[PartyView] Initializing...');

  showLoading();

  // Get game ID from URL
  gameId = getGameIdFromUrl();
  if (!gameId) {
    showError('No game ID provided. Use ?gameId=xxx or /game/:id/view/party');
    return;
  }

  console.log('[PartyView] Game ID:', gameId);

  try {
    // Fetch initial state
    const state = await fetchPartyViewState(gameId);
    spokenStory = JSON.stringify(state.narration);
    console.log('[PartyView] Got initial state:', state);

    // Initialize components
    if (narrationDisplayEl) {
      narrationDisplay = new NarrationDisplay(narrationDisplayEl, {
        title: '',
        showAutoScrollToggle: false,
      });
      narrationDisplay.render();
    }

    speechBubble = new SpeechBubble();

    // Set up SSE connection
    setupSSEHandlers();
    sseService.connect(gameId);

    // Set up TTS handlers
    setupTTSHandlers();

    // Render initial state
    showMainView();
    show(state);
    window.addEventListener('resize', fitStory);

    console.log('[PartyView] Initialization complete');
  } catch (error) {
    console.error('[PartyView] Initialization failed:', error);
    showError(error instanceof Error ? error.message : 'Failed to load game state');
  }
}

// Start the application
initialize().catch(console.error);
