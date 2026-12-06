import { readFileSync } from 'fs';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { PixelsrcRenderer, PixelsrcRenderError } from '../pixelsrc/renderer.js';

const source = readFileSync(
  new URL('./fixtures/named-sprites.pxl', import.meta.url),
  'utf8'
);

describe('PixelsrcRenderer with real WASM and regions', () => {
  const renderer = new PixelsrcRenderer();

  beforeAll(async () => {
    await renderer.init();
  });

  it('lists sprites and defaults to the first sprite', async () => {
    expect(renderer.listSprites(source)).toEqual(['hero', 'enemy']);
    const { data, info } = await sharp(renderer.renderToPng(source))
      .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1, 1]);
    expect([...data]).toEqual([255, 0, 0, 255]);
  });

  it('renders the second sprite by name with its palette', async () => {
    const { data, info } = await sharp(renderer.renderToPng(source, 'enemy'))
      .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([2, 1]);
    expect([...data]).toEqual([0, 0, 255, 255, 0, 0, 255, 255]);
  });

  it('rejects a missing name and retains error context', () => {
    try {
      renderer.renderToPng(source, 'missing');
      expect.unreachable('Missing sprite should fail');
    } catch (error) {
      expect(error).toBeInstanceOf(PixelsrcRenderError);
      expect(error).toMatchObject({ source, spriteName: 'missing' });
    }
  });
});
