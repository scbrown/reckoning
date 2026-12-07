import { describe, expect, it, vi } from 'vitest';
import { Ok } from '@reckoning/shared';
import { PixelsrcValidator } from '../pixelsrc/validator.js';
import { PixelsrcRepairer } from '../pixelsrc/repairer.js';
import type { AIProvider } from '../ai/types.js';

const invalidSource = '{"type":"sprite","name":"test","size":[1,1],"palette":{"r":"#ff0000"},"regions":{"x":{"rect":[0,0,1,1],"z":0}}}';
const fixedSource = invalidSource.replace('"x":', '"r":');

describe('structured WASM diagnostics in repairs', () => {
  it('repairs an undefined token in one round using its code, location and suggestion', async () => {
    const validator = new PixelsrcValidator();
    await validator.init();
    const initial = validator.validate(invalidSource);
    expect(initial.warnings).toContainEqual(expect.objectContaining({
      code: 'undefined_token', line: 1, context: 'sprite "test"', suggestion: 'did you mean r?',
    }));
    const execute = vi.fn<AIProvider['execute']>(async request => {
      const json = request.prompt.split('1-based):\n')[1]?.split('\n\n')[0];
      const diagnostics = JSON.parse(json ?? '{}');
      expect(diagnostics.warnings).toEqual(initial.warnings);
      return Ok({ content: fixedSource, durationMs: 1 });
    });
    const repairer = new PixelsrcRepairer({
      name: 'targeted-repair', execute, isAvailable: async () => true,
    });
    repairer.setValidator(validator);
    const result = await repairer.repair(invalidSource, initial);
    expect(result).toMatchObject({ ok: true, value: {
      success: true, attempts: 1, source: fixedSource, remainingErrors: [],
    } });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(validator.validate(fixedSource)).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it('returns structured parse errors for malformed JSON', async () => {
    const validator = new PixelsrcValidator();
    await validator.init();
    expect(validator.validate('{')).toMatchObject({
      valid: false, errors: [expect.objectContaining({ line: 1, code: expect.any(String) })],
    });
  });
});
