import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveLoadModal } from '../save-load-modal.js';

describe('SaveLoadModal new game wizard', () => {
  let modal: SaveLoadModal;
  const onNewGame = vi.fn();
  const fetchMock = vi.fn();

  function fill(selector: string, value: string): void {
    document.querySelector<HTMLInputElement>(selector)!.value = value;
  }

  function click(selector: string): void {
    document.querySelector<HTMLButtonElement>(selector)!.click();
  }

  function addMember(name: string): void {
    fill('#member-name-input', name);
    fill('#member-class-input', 'Healer');
    click('#add-member-btn');
  }

  beforeEach(() => {
    onNewGame.mockReset().mockResolvedValue(undefined);
    fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({ gameId: 'g', session: {} }) });
    vi.stubGlobal('fetch', fetchMock);
    modal = new SaveLoadModal({ onNewGame });
    modal.mount();
    modal.openNewGame();
    fill('#player-name-input', 'Aldric');
    click('#new-game-next-btn');
  });

  afterEach(() => {
    modal.unmount();
    vi.unstubAllGlobals();
  });

  it('creates one game, with the chosen party', async () => {
    addMember('Mira');
    click('#party-next-btn');
    click('#world-generate-btn');
    click('#review-begin-btn');

    await vi.waitFor(() => expect(onNewGame).toHaveBeenCalledTimes(1));
    expect(onNewGame).toHaveBeenCalledWith('Aldric', undefined, [
      { name: 'Mira', class: 'Healer', description: '' },
    ]);
    expect(fetchMock, 'the modal must not create a second game itself').not.toHaveBeenCalled();
  });

  it('stays open and says why when the game cannot be created', async () => {
    onNewGame.mockRejectedValue(new Error('No storyteller'));
    click('#party-next-btn');
    click('#world-generate-btn');
    click('#review-begin-btn');

    await vi.waitFor(() =>
      expect(document.querySelector('#dm-review-error')?.textContent).toBe('No storyteller'));
  });

  it('stops at four companions, the most a party can hold', () => {
    for (const name of ['One', 'Two', 'Three', 'Four']) addMember(name);
    expect(document.querySelector<HTMLButtonElement>('#add-member-btn')!.disabled).toBe(true);
  });
});
