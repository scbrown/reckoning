/**
 * Party Action/Dialogue Prompts
 *
 * Prompts for generating party member actions and dialogue.
 */

import type { Area, Character, CanonicalEvent, NPC } from '@reckoning/shared';
import { formatRecentEvents } from './utils.js';

/**
 * Context for party action/dialogue generation
 */
export interface PartyContext {
  /** Party members. The one with the role "player" is the player's character. */
  party: Array<Character & { role?: string }>;
  /** Current location */
  currentArea: Area;
  /** Recent events for context */
  recentEvents: CanonicalEvent[];
  /** The story so far, oldest first, when only its text is known */
  recentHistory?: string[];
  /** Others who are present and see what the party does */
  npcs?: NPC[];
  /** Optional DM guidance or constraints */
  dmGuidance?: string;
}

/**
 * Build a prompt for generating party member actions or dialogue.
 *
 * Used to suggest what party members might do or say next, and how the others
 * who are present answer them.
 * The AI should pick a specific character and generate appropriate content.
 *
 * @param context - The party context including members, location, and recent events
 * @returns The formatted prompt string
 */
export function buildPartyPrompt(context: PartyContext): string {
  const partyText = context.party
    .map((c) => `- ${c.name}: ${c.description} (Class: ${c.class}${c.role === 'player' ? ", the player's character" : ''})`)
    .join('\n');
  const presentText =
    context.npcs?.map((n) => `- ${n.name} (${n.disposition}, id: ${n.id})`).join('\n') || '- Nobody else';
  const historyText = context.recentHistory?.length
    ? context.recentHistory.slice(-10).map((text) => `- ${text}`).join('\n')
    : formatRecentEvents(context.recentEvents);

  return `
Generate the next party member action or dialogue, or the answer of someone else who is present.

Party Members:
${partyText}

Current Location: ${context.currentArea.name}

Also Present:
${presentText}

Recent Events:
${historyText}

${context.dmGuidance ? `DM Guidance: ${context.dmGuidance}` : ''}

Generate what happens next. Be specific about which character does or says it.
When the last event asks or demands something of someone, let that person react first.
Only the player answers for the player's character: when it was asked something or just spoke, let someone else act.
Use eventType: "party_action" or "party_dialogue" for party members, "npc_action" or "npc_dialogue" for others.
In metadata, name who did it, what they did and who saw it. Leave witnesses empty only if nobody saw it.
`.trim();
}
