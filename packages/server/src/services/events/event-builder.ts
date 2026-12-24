/**
 * EventBuilder Service
 *
 * Constructs structured events from AI-generated content.
 * Extracts actors, targets, witnesses, and tags from AI metadata or infers them from content.
 */

import type {
  EventType,
  ActorType,
  TargetType,
  GenerationType,
} from '@reckoning/shared';
import {
  type Action,
  getActionCategory,
  isValidAction,
} from '@reckoning/shared';
import { ActionClassifier } from './action-classifier.js';

// =============================================================================
// Types
// =============================================================================

/**
 * Witness reference in structured event data
 */
export interface WitnessRef {
  type: ActorType;
  id: string;
}

/**
 * Target reference in structured event data
 */
export interface TargetRef {
  type: TargetType;
  id: string;
}

/**
 * Actor reference in structured event data
 */
export interface ActorRef {
  type: ActorType;
  id: string;
}

/**
 * AI-provided metadata for structured events
 */
export interface AIStructuredMetadata {
  action?: string;
  actor?: ActorRef;
  targets?: TargetRef[];
  witnesses?: WitnessRef[];
  tags?: string[];
}

/**
 * Parameters for building a structured event from AI generation
 */
export interface BuildFromGenerationParams {
  /** Type of generation (narration, npc_response, etc.) */
  generationType: GenerationType;
  /** Type of event (narration, party_action, etc.) */
  eventType: EventType;
  /** The narrative content generated */
  content: string;
  /** AI-provided structured metadata (if available) */
  metadata?: AIStructuredMetadata;
  /** Speaker for dialogue events */
  speaker?: string;
  /** ID the player's deeds are saved under. A party member with this ID is the player. */
  playerId?: string;
  /** NPCs present in the current area */
  npcsPresent?: Array<{ id: string; name: string }>;
  /** Characters in the party */
  partyMembers?: Array<{ id: string; name: string }>;
  /** Current location ID */
  locationId?: string;
}

/**
 * Structured event data extracted/inferred from AI generation
 */
export interface StructuredEventData {
  action?: Action | undefined;
  actorType?: ActorType | undefined;
  actorId?: string | undefined;
  targetType?: TargetType | undefined;
  targetId?: string | undefined;
  witnesses: string[];
  tags: string[];
}

// =============================================================================
// EventBuilder Class
// =============================================================================

/**
 * Service for constructing structured events from AI-generated content.
 *
 * Priority for fields:
 * 1. AI-provided metadata (if present)
 * 2. Inference from content (if metadata missing)
 * 3. Default/empty values
 */
export class EventBuilder {
  private classifier = new ActionClassifier({ enableAiFallback: false });

  /**
   * Build structured event data from AI generation output.
   *
   * @param params - Parameters including content, metadata, and context
   * @returns Structured event data ready to be merged into a CanonicalEvent
   */
  buildFromGeneration(params: BuildFromGenerationParams): StructuredEventData {
    const {
      generationType,
      eventType,
      content,
      metadata,
      speaker,
      npcsPresent = [],
      partyMembers = [],
      playerId = 'player',
    } = params;
    const resolve = <T extends ActorRef | TargetRef>(ref: T): T =>
      this.resolveRef(ref, playerId, npcsPresent, partyMembers);

    // Determine actor (priority: metadata > inference)
    const namedActor = metadata?.actor
      ?? (speaker ? undefined : this.whoActs(content, eventType, partyMembers))
      ?? this.determineActor(generationType, eventType, speaker, partyMembers);
    const actor = namedActor && resolve(namedActor);

    // Extract targets (priority: metadata > inference)
    const targets = (metadata?.targets?.length
      ? metadata.targets
      : this.extractTargets(content, eventType, npcsPresent, partyMembers)
    ).map(resolve).filter(target => target.id !== actor?.id);

    // Extract action (priority: metadata > inference)
    const action = metadata?.action && isValidAction(metadata.action)
      ? metadata.action as Action
      : this.inferAction(content);

    // Extract witnesses (priority: metadata > inference).
    // An empty list from the storyteller means nobody saw it, so it is kept.
    // Only the first target is saved as such. The other people it was done to know of it too.
    const [target, ...alsoDoneTo] = targets;
    const involved = new Set([actor?.id, target?.id]);
    const present = new Set([...npcsPresent, ...partyMembers].map(({ id }) => id));
    const saw = metadata?.witnesses
      ? metadata.witnesses.map(witness => resolve(witness).id)
      : this.extractWitnesses(content, actor, targets, npcsPresent, partyMembers);
    const witnesses = [...new Set([...saw, ...alsoDoneTo.map(({ id }) => id).filter(id => present.has(id))])]
      .filter(id => !involved.has(id));

    // Generate tags (combines metadata tags with auto-generated)
    const baseTags = metadata?.tags ?? [];
    const autoTags = action ? this.generateTags(action, content, eventType) : [];
    const tags = [...new Set([...baseTags, ...autoTags])];

    return {
      action,
      actorType: actor?.type,
      actorId: actor?.id,
      targetType: target?.type,
      targetId: target?.id,
      witnesses,
      tags,
    };
  }

  /**
   * Swap the names a storyteller uses ("player", "Maren") for the IDs the game
   * saves, so that habits, memories and the trial can find them again.
   */
  private resolveRef<T extends ActorRef | TargetRef>(
    ref: T,
    playerId: string,
    npcsPresent: Array<{ id: string; name: string }>,
    partyMembers: Array<{ id: string; name: string }>
  ): T {
    if (ref.type === 'player') return { ...ref, id: playerId };
    const known = ref.type === 'npc' ? npcsPresent : ref.type === 'character' ? partyMembers : [];
    const match = known.find(entity => entity.id === ref.id)
      ?? known.find(entity => this.normalizeId(entity.name) === this.normalizeId(ref.id));
    if (!match) return ref;
    return match.id === playerId
      ? { ...ref, type: 'player', id: playerId }
      : { ...ref, id: match.id };
  }

  /**
   * Who acts in a party event, going by whoever its words mention first:
   * "you" are the player, anyone else is called by name.
   */
  whoActs(
    content: string,
    eventType: EventType,
    partyMembers: Array<{ id: string; name: string }>
  ): ActorRef | undefined {
    if (eventType !== 'party_action' && eventType !== 'party_dialogue') return undefined;
    const words = ` ${content.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
    const mentioned = (name: string): number =>
      words.indexOf(` ${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `);
    const candidates: Array<{ actor: ActorRef; at: number }> = [
      { actor: { type: 'player', id: 'player' }, at: mentioned('you') },
      ...partyMembers.map(member => ({
        actor: { type: 'character' as const, id: member.id },
        at: mentioned(member.name),
      })),
    ];
    return candidates.filter(({ at }) => at >= 0).sort((x, y) => x.at - y.at)[0]?.actor;
  }

  /**
   * Whether the words tell what someone in the party does, rather than what is or
   * happens around them: a sentence starts with "you" or a name, and a deed is done.
   */
  tellsPartyDeed(content: string, partyMembers: Array<{ id: string; name: string }>): boolean {
    const starts = ['you', ...partyMembers.map(({ name }) => name.toLowerCase())];
    const sentences = content.toLowerCase().split(/[.!?\n]\s*/);
    return sentences.some(sentence => starts.some(who => sentence.startsWith(`${who} `)))
      && this.inferAction(content) !== undefined;
  }

  /**
   * Determine the actor based on generation type and available context.
   *
   * @param generationType - Type of content generation
   * @param eventType - Type of event
   * @param speaker - Speaker name (for dialogue events)
   * @param partyMembers - Party members for matching
   * @returns Actor reference or undefined
   */
  determineActor(
    generationType: GenerationType,
    eventType: EventType,
    speaker?: string,
    partyMembers: Array<{ id: string; name: string }> = []
  ): ActorRef | undefined {
    // For NPC responses, the actor is the NPC
    if (generationType === 'npc_response' || eventType === 'npc_dialogue' || eventType === 'npc_action') {
      if (speaker) {
        return { type: 'npc', id: this.normalizeId(speaker) };
      }
      return { type: 'npc', id: 'unknown' };
    }

    // For party actions/dialogue, the actor is the player or a party member
    if (eventType === 'party_action' || eventType === 'party_dialogue') {
      if (speaker) {
        // Check if speaker matches a party member
        const member = partyMembers.find(
          m => m.name.toLowerCase() === speaker.toLowerCase()
        );
        if (member) {
          return { type: 'character', id: member.id };
        }
      }
      // Default to player for party actions
      return { type: 'player', id: 'player' };
    }

    // For narration/environment, actor is system
    if (eventType === 'narration' || eventType === 'environment') {
      return { type: 'system', id: 'narrator' };
    }

    // For DM injection, actor is system (DM)
    if (eventType === 'dm_injection') {
      return { type: 'system', id: 'dm' };
    }

    return undefined;
  }

  /**
   * Extract targets from content or metadata.
   *
   * @param content - Narrative content to analyze
   * @param eventType - Type of event
   * @param npcsPresent - NPCs in the area
   * @param partyMembers - Party members
   * @returns Array of target references
   */
  extractTargets(
    content: string,
    eventType: EventType,
    npcsPresent: Array<{ id: string; name: string }> = [],
    partyMembers: Array<{ id: string; name: string }> = []
  ): TargetRef[] {
    const targets: TargetRef[] = [];
    const contentLower = content.toLowerCase();

    // For NPC actions/dialogue directed at party
    if (eventType === 'npc_action' || eventType === 'npc_dialogue') {
      // Check if any party member is mentioned
      for (const member of partyMembers) {
        if (contentLower.includes(member.name.toLowerCase())) {
          targets.push({ type: 'character', id: member.id });
        }
      }
      // If content mentions "you" or party-related terms, target the player
      if (this.mentionsPlayer(content)) {
        targets.push({ type: 'player', id: 'player' });
      }
    }

    // For party actions, check for NPC targets
    if (eventType === 'party_action' || eventType === 'party_dialogue') {
      for (const npc of npcsPresent) {
        if (contentLower.includes(npc.name.toLowerCase())) {
          targets.push({ type: 'npc', id: npc.id });
        }
      }
    }

    return targets;
  }

  /**
   * Everyone present sees what happens, except the actor and the targets.
   * Nobody does when the content says it went unseen.
   *
   * @param content - Narrative content
   * @param actor - The acting entity
   * @param targets - Target entities
   * @param npcsPresent - NPCs in the area
   * @param partyMembers - Party members
   * @returns Array of witness entity IDs
   */
  extractWitnesses(
    content: string,
    actor: ActorRef | undefined,
    targets: TargetRef[],
    npcsPresent: Array<{ id: string; name: string }> = [],
    partyMembers: Array<{ id: string; name: string }> = []
  ): string[] {
    if (this.isUnseen(content)) return [];

    const involved = new Set([actor?.id, ...targets.map(target => target.id)]);
    const present = [...npcsPresent, ...partyMembers].map(entity => entity.id);
    return [...new Set(present)].filter(id => !involved.has(id));
  }

  /**
   * Generate tags based on action and content.
   *
   * @param action - The action verb
   * @param content - Narrative content
   * @param eventType - Type of event
   * @returns Array of tags
   */
  generateTags(action: Action, content: string, eventType: EventType): string[] {
    const tags: string[] = [];

    // Add action category as tag
    const category = getActionCategory(action);
    if (category) {
      tags.push(category);
    }

    // Add specific action as tag
    tags.push(action);

    // Add event type as tag
    tags.push(eventType);

    // Add contextual tags based on content analysis
    const contentLower = content.toLowerCase();

    // Combat-related tags
    if (this.matchesPatterns(contentLower, ['battle', 'fight', 'combat', 'attack', 'defend', 'sword', 'weapon'])) {
      tags.push('combat');
    }

    // Social interaction tags
    if (this.matchesPatterns(contentLower, ['conversation', 'spoke', 'said', 'asked', 'replied', 'negotiate'])) {
      tags.push('dialogue');
    }

    // Discovery/exploration tags
    if (this.matchesPatterns(contentLower, ['found', 'discovered', 'explored', 'noticed', 'spotted', 'revealed'])) {
      tags.push('discovery');
    }

    // Emotional tags
    if (this.matchesPatterns(contentLower, ['angry', 'furious', 'rage'])) {
      tags.push('emotional:anger');
    }
    if (this.matchesPatterns(contentLower, ['sad', 'grief', 'mourning', 'tears'])) {
      tags.push('emotional:sadness');
    }
    if (this.matchesPatterns(contentLower, ['happy', 'joy', 'celebrate', 'pleased'])) {
      tags.push('emotional:joy');
    }
    if (this.matchesPatterns(contentLower, ['fear', 'afraid', 'terrified', 'scared'])) {
      tags.push('emotional:fear');
    }

    return [...new Set(tags)];
  }

  /**
   * Infer action from content when not provided by AI.
   * Uses pattern matching to identify the most likely action.
   */
  inferAction(content: string): Action | undefined {
    const contentLower = content.toLowerCase();

    // Violence patterns
    if (this.matchesPatterns(contentLower, ['killed', 'slew', 'slain', 'struck down', 'murdered'])) {
      return 'kill';
    }
    if (this.matchesPatterns(contentLower, ['executed', 'execution'])) {
      return 'execute';
    }
    if (this.matchesPatterns(contentLower, ['attacked first', 'initiated attack', 'struck first', 'lunged at'])) {
      return 'attack_first';
    }
    if (this.matchesPatterns(contentLower, ['threaten', 'threatens', 'threatened', 'menaced', 'intimidated'])) {
      return 'threaten';
    }
    if (this.matchesPatterns(contentLower, ['tortured', 'tormented'])) {
      return 'torture';
    }

    // Mercy patterns
    if (this.matchesPatterns(contentLower, ['spared', 'let.*go', 'released.*enemy', "didn't kill"])) {
      return 'spare_enemy';
    }
    if (this.matchesPatterns(contentLower, ['showed mercy', 'merciful', 'had mercy'])) {
      return 'show_mercy';
    }
    if (this.matchesPatterns(contentLower, ['forgave', 'forgiven', 'pardoned'])) {
      return 'forgive';
    }
    if (this.matchesPatterns(contentLower, ['healed.*enemy', 'tended.*wounds'])) {
      return 'heal_enemy';
    }
    if (this.matchesPatterns(contentLower, ['released.*prisoner', 'freed.*captive', 'unlocked.*cell'])) {
      return 'release_prisoner';
    }

    // Honesty patterns
    if (this.matchesPatterns(contentLower, ['told the truth', 'spoke honestly', 'truthfully'])) {
      return 'tell_truth';
    }
    if (this.matchesPatterns(contentLower, ['confessed', 'admitted'])) {
      return 'confess';
    }
    if (this.matchesPatterns(contentLower, ['revealed.*secret', 'disclosed'])) {
      return 'reveal_secret';
    }
    if (this.matchesPatterns(contentLower, ['kept.*promise', 'honored.*word'])) {
      return 'keep_promise';
    }
    if (this.matchesPatterns(contentLower, ['lied', 'lying', 'false claim'])) {
      return 'lie';
    }
    if (this.matchesPatterns(contentLower, ['deceived', 'tricked', 'fooled'])) {
      return 'deceive';
    }
    if (this.matchesPatterns(contentLower, ['broke.*promise', 'broken.*word'])) {
      return 'break_promise';
    }
    if (this.matchesPatterns(contentLower, ['withheld', 'kept secret', "didn't mention"])) {
      return 'withhold_info';
    }

    // Social patterns
    if (this.matchesPatterns(contentLower, ['helped', 'assisted', 'aided'])) {
      return 'help';
    }
    if (this.matchesPatterns(contentLower, ['betrayed', 'backstabbed', 'double-crossed'])) {
      return 'betray';
    }
    if (this.matchesPatterns(contentLower, ['befriended', 'made friends', 'bonded with'])) {
      return 'befriend';
    }
    if (this.matchesPatterns(contentLower, ['insulted', 'mocked', 'ridiculed'])) {
      return 'insult';
    }
    if (this.matchesPatterns(contentLower, ['intimidated', 'frightened', 'scared into'])) {
      return 'intimidate';
    }
    if (this.matchesPatterns(contentLower, ['persuaded', 'convinced', 'talked into'])) {
      return 'persuade';
    }
    if (this.matchesPatterns(contentLower, ['bribed', 'paid off', 'offered gold'])) {
      return 'bribe';
    }

    // Exploration patterns
    if (this.matchesPatterns(contentLower, ['entered', 'stepped into', 'walked into', 'arrived at'])) {
      return 'enter_location';
    }
    if (this.matchesPatterns(contentLower, ['examined', 'inspected', 'looked closely'])) {
      return 'examine';
    }
    if (this.matchesPatterns(contentLower, ['searched', 'looked for', 'rummaged'])) {
      return 'search';
    }
    if (this.matchesPatterns(contentLower, ['stole', 'pilfered', 'pickpocketed', 'snatched'])) {
      return 'steal';
    }
    if (this.matchesPatterns(contentLower, ['unlocked', 'picked.*lock', 'opened.*door'])) {
      return 'unlock';
    }
    if (this.matchesPatterns(contentLower, ['destroyed', 'smashed', 'broke'])) {
      return 'destroy';
    }

    // Character patterns
    if (this.matchesPatterns(contentLower, ['leveled up', 'gained.*level', 'grew stronger'])) {
      return 'level_up';
    }
    if (this.matchesPatterns(contentLower, ['acquired', 'obtained', 'picked up', 'received'])) {
      return 'acquire_item';
    }
    if (this.matchesPatterns(contentLower, ['used.*ability', 'cast.*spell', 'activated'])) {
      return 'use_ability';
    }
    if (this.matchesPatterns(contentLower, ['rested', 'slept', 'made camp'])) {
      return 'rest';
    }
    if (this.matchesPatterns(contentLower, ['prayed', 'knelt.*altar', 'offered.*prayer'])) {
      return 'pray';
    }
    if (this.matchesPatterns(contentLower, ['meditated', 'focused.*mind', 'centered'])) {
      return 'meditate';
    }

    // The patterns above only know the past tense. What someone merely says is not done.
    return this.classifier.classify(content.replace(/"[^"]*"|“[^”]*”/g, ' ')).action;
  }

  /**
   * Check if content matches any of the given patterns.
   */
  private matchesPatterns(content: string, patterns: string[]): boolean {
    for (const pattern of patterns) {
      const regex = new RegExp(pattern, 'i');
      if (regex.test(content)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Check if content mentions the player directly.
   */
  private mentionsPlayer(content: string): boolean {
    const playerPatterns = [
      '\\byou\\b',
      '\\byour\\b',
      '\\bparty\\b',
      '\\badventurers\\b',
      '\\bheroes\\b',
    ];
    return this.matchesPatterns(content.toLowerCase(), playerPatterns);
  }

  /**
   * Check if the content says that nobody saw the event.
   */
  private isUnseen(content: string): boolean {
    return this.matchesPatterns(content, [
      '\\bunseen\\b',
      '\\bunnoticed\\b',
      '\\bin secret\\b',
      '\\bsecretly\\b',
      '\\b(no one|nobody) (sees|saw|notices|noticed|is watching|was watching|is looking|was looking)\\b',
    ]);
  }

  /**
   * Normalize a name to an ID format.
   */
  private normalizeId(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  }
}
