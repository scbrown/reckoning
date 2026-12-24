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

/** Someone the words can name: an NPC who is present, or a member of the party */
interface Person {
  id: string;
  name: string;
}

/** Someone who can act and be acted on */
interface PersonRef {
  type: 'player' | 'character' | 'npc';
  id: string;
}

/** A place in the words where someone is named */
interface Mention {
  who: PersonRef;
  at: number;
}

const PARTY_EVENTS: readonly EventType[] = ['party_action', 'party_dialogue'];
const NPC_EVENTS: readonly EventType[] = ['npc_action', 'npc_dialogue'];

/** Words before a name that make it a bystander: "while Tamsin watches" */
const MEANWHILE = /(?<!\p{L})(?:as|while|when|whenever|if|after|before|until|because|though|although|since)\s+$/iu;
/** Words before a name that make it anything but the one who acts: "from Tamsin" */
const BESIDE = /(?<!\p{L})(?:for|with|without|to|at|from|of|by|near|behind|beside|beneath|under|over|on|in|into|onto|around|against|towards?|past)\s+$/iu;
const SPEECH = /"[^"]*"|“[^”]*”/g;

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
      ?? (speaker ? undefined : this.whoActs(content, eventType, partyMembers, npcsPresent))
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
      ?? this.personCalled(ref.id, known, [...npcsPresent, ...partyMembers]);
    if (!match) return ref;
    return match.id === playerId
      ? { ...ref, type: 'player', id: playerId }
      : { ...ref, id: match.id };
  }

  /**
   * Who acts, going by the words: whoever is named where the deed is told. "You" are the
   * player, anyone else is called by name. When no deed is told, it is whoever is named
   * first of those the event is about.
   */
  whoActs(
    content: string,
    eventType: EventType,
    partyMembers: Person[],
    npcsPresent: Person[] = []
  ): ActorRef | undefined {
    const byParty = PARTY_EVENTS.includes(eventType);
    if (!byParty && !NPC_EVENTS.includes(eventType)) return undefined;
    const told = this.withoutSpeech(content);
    const named = this.actorsNamed(told, partyMembers, npcsPresent);
    return this.whoDoesTheDeed(told, named)
      ?? named.find(({ who }) => (who.type !== 'npc') === byParty)?.who;
  }

  /**
   * What kind of event the words tell of, when they tell what someone does rather than what
   * is or happens around them: a sentence starts with "you" or a name, and a deed is done.
   */
  typeOfDeed(
    content: string,
    partyMembers: Person[],
    npcsPresent: Person[]
  ): 'party_action' | 'npc_action' | undefined {
    const told = this.withoutSpeech(content);
    const named = this.actorsNamed(told, partyMembers, npcsPresent);
    if (!named.some(({ at }) => /(^|[.!?\n])\s*$/.test(told.slice(0, at)))) return undefined;
    const doer = this.whoDoesTheDeed(told, named);
    return doer && (doer.type === 'npc' ? 'npc_action' : 'party_action');
  }

  /**
   * Whoever is named in front of the verb of the deed, in the same sentence. A sentence that
   * starts with "he" or "she" goes on about someone named earlier.
   */
  private whoDoesTheDeed(told: string, named: Mention[]): ActorRef | undefined {
    const action = this.inferAction(told);
    const telling = action && [...told.matchAll(/[^.!?\n]+[.!?\n]*/g)]
      .find(([sentence]) => this.inferAction(sentence) === action);
    if (!telling) return undefined;
    const [sentence] = telling;
    const start = telling.index;
    // The verb is where the sentence, read word by word, first tells of this deed.
    const verb = start + ([...sentence.matchAll(/\S+/g)]
      .map(word => word.index + word[0].length)
      .find(end => this.inferAction(sentence.slice(0, end)) === action) ?? sentence.length);
    const goesOn = /^\s*(he|she|they)\b/i.test(sentence);
    const before = named.filter(({ at }) => at < verb && (goesOn || at >= start));
    const acts = before.find(({ at }) => !MEANWHILE.test(told.slice(0, at)) && !BESIDE.test(told.slice(0, at)));
    return (acts ?? before[0])?.who;
  }

  /**
   * Everyone the words name who could be acting. "Tamsin's mule" is not Tamsin.
   */
  private actorsNamed(told: string, partyMembers: Person[], npcsPresent: Person[]): Mention[] {
    const you = [...told.matchAll(/(?<!\p{L})you(?!\p{L})/giu)]
      .map(({ index }): Mention => ({ who: { type: 'player', id: 'player' }, at: index }));
    const others = this.peopleNamed(told, partyMembers, npcsPresent, "(?!['’]s?(?!\\p{L}))");
    return [...you, ...others].sort((x, y) => x.at - y.at);
  }

  /**
   * Find people by their full name, or by a part of it ("Tamsin" for Tamsin the Peddler) that
   * nobody else present has. A part must be written with its capital, so that a smith called
   * Will is not found in "he will".
   */
  private peopleNamed(
    content: string,
    partyMembers: Person[],
    npcsPresent: Person[],
    notFollowedBy = ''
  ): Mention[] {
    const everyone = [...npcsPresent, ...partyMembers];
    const names = new Set(everyone.flatMap(({ name }) => [name, ...this.partsOf(name)]));
    if (!names.size) return [];
    const anyName = [...names].sort((x, y) => y.length - x.length)
      .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${anyName})(?![\\p{L}\\p{N}])${notFollowedBy}`, 'giu');
    return [...content.matchAll(pattern)].flatMap(({ 0: name, index }): Mention[] => {
      const isFull = everyone.some(person => person.name.toLowerCase() === name.toLowerCase());
      const person = isFull || names.has(name) ? this.personCalled(name, everyone, everyone) : undefined;
      if (!person) return [];
      return [{ who: { type: npcsPresent.includes(person) ? 'npc' : 'character', id: person.id }, at: index }];
    });
  }

  /**
   * The one of these people who has this name, or this part of a name if nobody else has it
   */
  private personCalled<T extends Person>(name: string, people: T[], everyone: Person[]): T | undefined {
    const called = this.normalizeId(name);
    const full = people.filter(person => this.normalizeId(person.name) === called);
    if (full.length) return full.length === 1 ? full[0] : undefined;
    const has = (person: Person): boolean =>
      this.partsOf(person.name).some(part => this.normalizeId(part) === called);
    return everyone.filter(has).length === 1 ? people.find(has) : undefined;
  }

  /**
   * The parts of a name someone may be called by: "Tamsin" and "Peddler" of Tamsin the Peddler
   */
  private partsOf(name: string): string[] {
    return name.split(/[^\p{L}\p{N}'’-]+/u).filter(part => /^\p{Lu}/u.test(part) && !/^(The|An?|Of)$/.test(part));
  }

  /**
   * Blank out what people say, and leave everything else where it is
   */
  private withoutSpeech(content: string): string {
    return content.replace(SPEECH, speech => ' '.repeat(speech.length));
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
        const member = this.personCalled(speaker, partyMembers, partyMembers);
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
    const named = this.whoItIsDoneTo(content, eventType, npcsPresent, partyMembers);

    // For NPC actions/dialogue directed at party
    if (NPC_EVENTS.includes(eventType)) {
      targets.push(...named.filter(({ type }) => type === 'character'));
      // If content mentions "you" or party-related terms, target the player
      if (this.mentionsPlayer(content)) {
        targets.push({ type: 'player', id: 'player' });
      }
    }

    // For party actions, check for NPC targets
    if (PARTY_EVENTS.includes(eventType)) {
      targets.push(...named.filter(({ type }) => type === 'npc'));
    }

    return targets;
  }

  /**
   * Everyone named besides the one who acts. Someone who is only spoken to, or is there
   * meanwhile, counts when nobody else is named.
   */
  private whoItIsDoneTo(
    content: string,
    eventType: EventType,
    npcsPresent: Person[],
    partyMembers: Person[]
  ): PersonRef[] {
    const told = this.withoutSpeech(content);
    const doer = this.whoActs(content, eventType, partyMembers, npcsPresent);
    const others = this.peopleNamed(content, partyMembers, npcsPresent).filter(({ who }) => who.id !== doer?.id);
    const directly = others.filter(({ at }) => told[at] !== ' ' && !MEANWHILE.test(told.slice(0, at)));
    const people = (directly.length ? directly : others).map(({ who }) => who);
    return people.filter(({ id }, index) => people.findIndex(person => person.id === id) === index);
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
    return this.classifier.classify(content.replace(SPEECH, ' ')).action;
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
  isUnseen(content: string): boolean {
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
