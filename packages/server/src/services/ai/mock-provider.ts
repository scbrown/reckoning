/**
 * Mock AI Provider for E2E Testing
 *
 * Returns deterministic responses without calling Claude CLI.
 * Use by setting USE_MOCK_AI=true environment variable. With MOCK_AI_DELAY_MS it takes
 * its time, as the real storyteller does.
 */

import { Ok } from '@reckoning/shared';
import type { Action, Result } from '@reckoning/shared';
import type { AIProvider, AIRequest, AIResponse, AIError } from './types.js';

/** A beat in which the player does something others can see. */
function deed(action: Action, content: string): string {
  return JSON.stringify({
    eventType: 'party_action',
    content,
    speaker: null,
    metadata: { action, actor: { type: 'player', id: 'player' } },
  });
}

const OPENING = JSON.stringify({
  eventType: 'narration',
  content: 'The road ends where strangers watch each other. You step into view, and someone looks up.',
  speaker: null,
  suggestedActions: ['Greet the stranger', 'Look around', 'Check your equipment'],
  metadata: { action: 'enter_location', actor: { type: 'player', id: 'player' } },
});

const DEEDS: ReadonlyArray<{ action: Action; content: string }> = [
  { action: 'help', content: 'A loaded cart has slipped into the ditch. You put your shoulder to the wheel until it rolls free.' },
  { action: 'show_mercy', content: 'A thin hand closes on your purse. You catch the thief by the wrist, look him over, and let him go.' },
  { action: 'break_promise', content: 'You gave your word to wait until dusk. At noon you shoulder your pack and leave.' },
  { action: 'tell_truth', content: 'The carter asks who sent you. You tell him the truth, and he stops smiling.' },
];

/** The deed the story has gone longest without. */
function nextDeed(prompt: string): string {
  const [next] = [...DEEDS].sort(
    (a, b) => prompt.lastIndexOf(a.content) - prompt.lastIndexOf(b.content));
  return deed(next!.action, next!.content);
}

/**
 * Mock AI provider that returns instant, deterministic responses.
 * Used for e2e testing where we don't want real AI calls.
 */
export class MockAIProvider implements AIProvider {
  readonly name = 'mock';

  async execute(request: AIRequest): Promise<Result<AIResponse, AIError>> {
    console.log('[MockAI] Executing mock prompt (bypassing Claude CLI)');
    const delay = Number(process.env.MOCK_AI_DELAY_MS) || 0;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));

    // Generate a deterministic response based on whether a schema is requested
    const content = this.generateMockContent(request);

    return Ok({
      content,
      durationMs: 50,
    });
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }

  /**
   * Generate mock content based on the request
   */
  private generateMockContent(request: AIRequest): string {
    // If a JSON schema is requested, return structured JSON
    if (request.outputSchema) {
      const schemaName = request.outputSchema.name;

      // Handle different schema types
      if (schemaName === 'game_content' || schemaName === 'GameContent') {
        if (request.prompt.includes('Describe the scene for the party entering')) return OPENING;
        if (request.prompt.includes('Generate the next party member action')) return nextDeed(request.prompt);
        return JSON.stringify({
          eventType: 'narration',
          content: 'The ancient stone walls of the tavern seem to breathe with stories untold. A warm fire crackles in the hearth as the adventurer surveys their surroundings.',
          speaker: null,
          suggestedActions: [
            'Approach the bartender',
            'Look around the room',
            'Check your equipment',
          ],
        });
      }

      if (schemaName === 'beat_sequence' || schemaName === 'BeatSequence') {
        return JSON.stringify({
          beats: [
            {
              type: 'narration',
              content: 'The tavern door creaks open.',
              emotion: 'neutral',
            },
            {
              type: 'description',
              content: 'Warm light spills across the worn wooden floor.',
              emotion: 'calm',
            },
          ],
        });
      }

      if (schemaName === 'world_generation' || schemaName === 'WorldGeneration') {
        return JSON.stringify({
          areas: [
            {
              name: 'Town Square',
              description: 'A bustling marketplace filled with vendors.',
              exits: [{ direction: 'north', destination: 'Castle Gates' }],
              npcs: [],
              objects: [],
            },
          ],
        });
      }

      // Default structured response
      return JSON.stringify({
        eventType: 'narration',
        content: 'A mysterious event unfolds before you.',
        speaker: null,
      });
    }

    // Plain text response for prompts without schema
    return 'The world around you pulses with adventure. What will you do next?';
  }
}

/**
 * Check if mock AI should be used based on environment
 */
export function shouldUseMockAI(): boolean {
  return process.env.USE_MOCK_AI === 'true' || process.env.NODE_ENV === 'test';
}
