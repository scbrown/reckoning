import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaybackControls } from '../playback-controls.js';

describe('PlaybackControls', () => {
  let container: HTMLElement;
  let controls: PlaybackControls;
  const onModeChange = vi.fn();
  const button = (mode: string): HTMLButtonElement => container.querySelector(`[data-mode="${mode}"]`)!;
  const active = (): Array<string | undefined> =>
    [...container.querySelectorAll<HTMLElement>('.active')].map(({ dataset }) => dataset.mode);

  beforeEach(() => {
    container = document.createElement('div');
    container.id = 'playback';
    document.body.appendChild(container);
    controls = new PlaybackControls({ containerId: 'playback' }, onModeChange);
    controls.render();
  });
  afterEach(() => {
    container.remove();
    vi.clearAllMocks();
  });

  it('claims no mode before the server has said which one it is', () => {
    expect(active()).toEqual([]);
  });

  it('shows the mode of the server', () => {
    controls.setMode('paused');
    expect(active()).toEqual(['paused']);
    expect(button('paused').getAttribute('aria-pressed')).toBe('true');
    expect(button('auto').getAttribute('aria-pressed')).toBe('false');
  });

  it('asks for another mode, but shows it only when the server has it', () => {
    controls.setMode('auto');
    button('stopped').click();
    expect(onModeChange).toHaveBeenCalledWith('stopped');
    expect(active()).toEqual(['auto']);
    button('auto').click();
    expect(onModeChange).toHaveBeenCalledTimes(1);
  });
});
