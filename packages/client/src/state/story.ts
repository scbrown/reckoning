/**
 * Putting the saved story together with what is already on the screen
 */

import type { CanonicalEvent } from '@reckoning/shared';
import type { NarrativeEntry } from './types.js';

/** The end of the story, or all of it when there is nothing older */
export interface StoryPart {
  entries: NarrativeEntry[];
  hasOlder: boolean;
}

export function toEntry(event: CanonicalEvent): NarrativeEntry {
  return {
    id: event.id,
    type: event.eventType,
    content: event.content,
    timestamp: new Date(event.timestamp),
    ...(event.speaker ? { speaker: event.speaker } : {}),
  };
}

/**
 * Bring the story up to date with the newest saved beats
 *
 * @param asked - What was shown when the newest beats were asked for
 * @param shown - What is shown now
 * @param newest - The newest saved beats
 */
export function catchUpStory(asked: NarrativeEntry[], shown: StoryPart, newest: StoryPart): StoryPart {
  // Beats that were accepted since may be too new for the answer. They stay at the end.
  const last = asked[asked.length - 1];
  const known = last ? shown.entries.findIndex(({ id }) => id === last.id) + 1 : 0;
  const added = shown.entries.slice(known).filter(({ id }) => !newest.entries.some((entry) => entry.id === id));

  // Older beats stay only when no gap is left between them and the newest.
  const joint = shown.entries.findIndex(({ id }) => id === newest.entries[0]?.id);
  return joint > 0
    ? { entries: [...shown.entries.slice(0, joint), ...newest.entries, ...added], hasOlder: shown.hasOlder }
    : { entries: [...newest.entries, ...added], hasOlder: newest.hasOlder };
}
