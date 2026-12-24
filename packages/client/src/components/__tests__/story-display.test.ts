import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NarratorOutput } from '../narrator-output.js';
import { NarrationDisplay } from '../shared/index.js';
import { PartyViewPreview } from '../../views/party-view-preview.js';
import type { GameStateManager } from '../../state/index.js';
import { createInitialState, type ClientGameState, type NarrativeEntry } from '../../state/types.js';

/** Beats number `from` to `to` */
function told(from: number, to: number): NarrativeEntry[] {
  return Array.from({ length: to - from + 1 }, (_, index) => ({
    id: `event-${from + index}`, type: 'narration', content: `Beat ${from + index}`, timestamp: new Date(0),
  }));
}

describe('the story on the screen', () => {
  let container: HTMLElement;
  let state: ClientGameState;
  let listener: (state: ClientGameState) => void;
  const loadOlderBeats = vi.fn(async () => {});
  const manager = {
    getState: () => state,
    subscribe: (update: typeof listener) => { listener = update; return () => {}; },
    loadOlderBeats,
  } as unknown as GameStateManager;

  const show = (change: Partial<ClientGameState>): void => { state = { ...state, ...change }; listener(state); };
  const lines = (): string[] =>
    [...container.querySelectorAll('.entry-content')].map(({ textContent }) => textContent!);
  const beats = (from: number, to: number): string[] => told(from, to).map(({ content }) => content);

  beforeEach(() => {
    state = createInitialState();
    container = document.createElement('div');
    container.id = 'story';
    document.body.appendChild(container);
  });
  afterEach(() => {
    container.remove();
    vi.clearAllMocks();
  });

  describe('for the DM', () => {
    const older = (): HTMLButtonElement | null => container.querySelector('.narrator-older');

    beforeEach(() => new NarratorOutput({ containerId: 'story' }, manager).render());

    it('shows other beats, also when there are as many as before', () => {
      show({ narrativeHistory: told(1, 3) });
      show({ narrativeHistory: told(4, 6) });
      expect(lines()).toEqual(beats(4, 6));
    });

    it('offers earlier beats only when there are any', () => {
      show({ narrativeHistory: told(4, 6), hasOlderBeats: true });
      older()!.click();
      expect(loadOlderBeats).toHaveBeenCalledTimes(1);
      show({ narrativeHistory: told(1, 6), hasOlderBeats: false });
      expect(lines()).toEqual(beats(1, 6));
      expect(older()).toBeNull();
    });

    it('stays at the same line when earlier beats appear above it', () => {
      const scroller = container.querySelector<HTMLElement>('.narrator-entries')!;
      // jsdom has no layout: let every beat be 100 high.
      Object.defineProperty(scroller, 'scrollHeight', { get: () => lines().length * 100 });
      show({ narrativeHistory: told(11, 20), hasOlderBeats: true });
      scroller.scrollTop = 50;
      show({ narrativeHistory: told(1, 20), hasOlderBeats: false });
      expect(scroller.scrollTop).toBe(1050);
      show({ narrativeHistory: told(1, 21) });
      expect(scroller.scrollTop).toBe(2100);
    });
  });

  it('is in the preview of the party view as soon as that opens', () => {
    state = { ...state, narrativeHistory: told(1, 3) };
    new PartyViewPreview({ containerId: 'story' }, manager).render();
    expect(lines()).toEqual(beats(1, 3));
  });

  it('leaves out of the preview what the players do not get', () => {
    const [first, note, last] = told(1, 3);
    state = { ...state, narrativeHistory: [first!, { ...note!, type: 'dm_injection' }, last!] };
    new PartyViewPreview({ containerId: 'story' }, manager).render();
    expect(lines()).toEqual(['Beat 1', 'Beat 3']);
  });

  it('goes on for the table when the oldest line makes room for the newest', () => {
    const display = new NarrationDisplay(container);
    display.render();
    display.update(told(1, 20));
    display.update(told(2, 21));
    expect(lines()).toEqual(beats(2, 21));
  });
});
