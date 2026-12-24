import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DMEditor } from '../dm-editor.js';
import type { GameStateManager } from '../../state/game-state.js';
import { createInitialState, type ClientGameState } from '../../state/types.js';

function offered(id: string, content: string): Partial<ClientGameState> {
  return {
    pendingContent: { id, content, generationType: 'dm_continuation', eventType: 'narration', metadata: {} },
    editorState: { pending: content, editedContent: content, status: 'editing' },
  };
}

describe('DMEditor', () => {
  let container: HTMLElement;
  let editor: DMEditor;
  let textarea: HTMLTextAreaElement;

  const show = (state: Partial<ClientGameState>): void => editor.update({ ...createInitialState(), ...state });
  const type = (words: string): void => {
    textarea.value = words;
    textarea.dispatchEvent(new Event('input'));
  };

  beforeEach(() => {
    container = document.createElement('div');
    container.id = 'editor';
    document.body.appendChild(container);
    editor = new DMEditor({ containerId: 'editor' }, {
      getState: () => createInitialState(),
      subscribe: () => () => {},
    } as unknown as GameStateManager);
    editor.render();
    textarea = container.querySelector('textarea')!;
  });

  afterEach(() => {
    editor.destroy();
    container.remove();
  });

  it('shows a new beat even when the DM had typed something', () => {
    show(offered('1', 'Rain falls.'));
    type('Snow');
    show(offered('2', 'The sun comes out.'));
    expect(textarea.value).toBe('The sun comes out.');
  });

  it('keeps what the DM types while the same beat is offered, or none', () => {
    show(offered('1', 'Rain falls.'));
    type('Snow falls.');
    show(offered('1', 'Rain falls.'));
    expect(textarea.value).toBe('Snow falls.');
    show({ error: 'It took too long.' });
    expect(textarea.value).toBe('Snow falls.');
  });

  it('goes on saying what went wrong while there is no beat', () => {
    show({ error: 'It took too long. Use Regenerate to ask again.' });
    expect(textarea.placeholder).toBe('It took too long. Use Regenerate to ask again.');
    show(offered('1', 'Rain falls.'));
    show({});
    expect(textarea.placeholder).toContain('AI will generate content here');
  });

  it('says that the next beat is being written', () => {
    show({ isLoading: true, editorState: { pending: null, editedContent: null, status: 'generating' } });
    const notice = container.querySelector<HTMLElement>('.dm-editor-loading')!;
    expect(notice.style.display).toBe('flex');
    expect(notice.textContent).toContain('The next beat is being written');
    show(offered('1', 'Rain falls.'));
    expect(notice.style.display).toBe('none');
  });

  describe('when the page is opened again', () => {
    const openAgain = (state: Partial<ClientGameState>): void => {
      editor.destroy();
      editor = new DMEditor({ containerId: 'editor' }, {
        getState: () => ({ ...createInitialState(), gameId: 'game-1', ...state }),
        subscribe: () => () => {},
      } as unknown as GameStateManager);
      editor.render();
      textarea = container.querySelector('textarea')!;
    };

    beforeEach(() => sessionStorage.clear());

    it('still holds what the DM typed about the waiting beat', () => {
      openAgain(offered('1', 'Rain falls.'));
      type('Snow falls.');
      openAgain(offered('1', 'Rain falls.'));
      expect(textarea.value).toBe('Snow falls.');
    });

    it('forgets it once it was sent, or for another beat or game', () => {
      openAgain(offered('1', 'Rain falls.'));
      type('Snow falls.');
      openAgain({ ...offered('1', 'Rain falls.'), gameId: 'game-2' });
      expect(textarea.value).toBe('Rain falls.');
      openAgain(offered('2', 'The sun comes out.'));
      expect(textarea.value).toBe('The sun comes out.');
      type('Clouds gather.');
      editor.resetEditingState();
      openAgain(offered('2', 'The sun comes out.'));
      expect(textarea.value).toBe('The sun comes out.');
    });
  });
});
