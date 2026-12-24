-- Reckoning SQLite Schema

-- Games table
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  current_area_id TEXT NOT NULL,
  current_scene_id TEXT,  -- FK to scenes(id), nullable (NARR-004)
  turn INTEGER DEFAULT 0,
  playback_mode TEXT DEFAULT 'auto',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Players table
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  name TEXT NOT NULL,
  description TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Party members table (legacy)
CREATE TABLE IF NOT EXISTS party_members (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  name TEXT NOT NULL,
  description TEXT,
  class TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Parties table
CREATE TABLE IF NOT EXISTS parties (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  name TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_parties_game ON parties(game_id);

-- Characters table
CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL REFERENCES parties(id),
  name TEXT NOT NULL,
  description TEXT,
  class TEXT,
  role TEXT NOT NULL CHECK (role IN ('player', 'member', 'companion')),
  stats TEXT,  -- JSON blob
  voice_id TEXT,  -- ElevenLabs voice ID for TTS
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_characters_party ON characters(party_id);
CREATE INDEX IF NOT EXISTS idx_characters_role ON characters(party_id, role);

-- Areas table
CREATE TABLE IF NOT EXISTS areas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  tags TEXT,  -- JSON array
  created_at TEXT DEFAULT (datetime('now'))
);

-- Area exits table
CREATE TABLE IF NOT EXISTS area_exits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  area_id TEXT NOT NULL REFERENCES areas(id),
  direction TEXT NOT NULL,
  target_area_id TEXT NOT NULL,
  description TEXT,
  locked INTEGER DEFAULT 0
);

-- Area objects table
CREATE TABLE IF NOT EXISTS area_objects (
  id TEXT PRIMARY KEY,
  area_id TEXT NOT NULL REFERENCES areas(id),
  name TEXT NOT NULL,
  description TEXT,
  interactable INTEGER DEFAULT 1,
  tags TEXT  -- JSON array
);

-- NPCs table
CREATE TABLE IF NOT EXISTS npcs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  current_area_id TEXT REFERENCES areas(id),
  disposition TEXT DEFAULT 'neutral',
  tags TEXT,  -- JSON array
  created_at TEXT DEFAULT (datetime('now'))
);

-- Events table
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  turn INTEGER NOT NULL,
  timestamp TEXT DEFAULT (datetime('now')),
  event_type TEXT NOT NULL,
  content TEXT NOT NULL,
  original_generated TEXT,
  speaker TEXT,
  location_id TEXT NOT NULL,
  witnesses TEXT,  -- JSON array of entity IDs who witnessed this event
  -- Structured event fields (SEVT-001)
  action TEXT,      -- Action verb (e.g., 'attack', 'speak', 'move')
  actor_type TEXT,  -- Type of actor: 'player', 'character', 'npc', 'system'
  actor_id TEXT,    -- ID of the acting entity
  target_type TEXT, -- Type of target: 'player', 'character', 'npc', 'area', 'object'
  target_id TEXT,   -- ID of the target entity
  tags TEXT         -- JSON array of tags for categorization
);
CREATE INDEX IF NOT EXISTS idx_events_game ON events(game_id);
CREATE INDEX IF NOT EXISTS idx_events_turn ON events(game_id, turn);
CREATE INDEX IF NOT EXISTS idx_events_action ON events(action);
CREATE INDEX IF NOT EXISTS idx_events_actor ON events(actor_type, actor_id);
CREATE INDEX IF NOT EXISTS idx_events_target ON events(target_type, target_id);

-- Saves table
CREATE TABLE IF NOT EXISTS saves (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  name TEXT NOT NULL,
  turn INTEGER NOT NULL,
  session_duration_ms INTEGER,
  snapshot TEXT NOT NULL,  -- JSON blob of full state
  created_at TEXT DEFAULT (datetime('now'))
);

-- Editor state table
CREATE TABLE IF NOT EXISTS editor_state (
  game_id TEXT PRIMARY KEY REFERENCES games(id),
  pending_content TEXT,  -- the words of the waiting beat
  pending_beat TEXT,  -- JSON GeneratedContent: the waiting beat with who did what and who saw it
  edited_content TEXT,
  status TEXT DEFAULT 'empty',
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Entity traits table (Entity Evolution system)
CREATE TABLE IF NOT EXISTS entity_traits (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,  -- 'player', 'character', 'npc', 'location'
  entity_id TEXT NOT NULL,
  trait TEXT NOT NULL,
  acquired_turn INTEGER NOT NULL,
  source_event_id TEXT REFERENCES events(id),
  status TEXT NOT NULL DEFAULT 'active',  -- 'active', 'faded', 'removed'
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(game_id, entity_type, entity_id, trait)
);
CREATE INDEX IF NOT EXISTS idx_entity_traits_entity ON entity_traits(game_id, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_entity_traits_trait ON entity_traits(game_id, trait);

-- Relationships table (Entity Evolution system)
-- Tracks multi-dimensional relationships between entities
CREATE TABLE IF NOT EXISTS relationships (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  from_type TEXT NOT NULL,  -- 'player', 'character', 'npc', 'location'
  from_id TEXT NOT NULL,
  to_type TEXT NOT NULL,
  to_id TEXT NOT NULL,

  -- Dimensions (0.0 to 1.0)
  trust REAL NOT NULL DEFAULT 0.5 CHECK (trust >= 0.0 AND trust <= 1.0),
  respect REAL NOT NULL DEFAULT 0.5 CHECK (respect >= 0.0 AND respect <= 1.0),
  affection REAL NOT NULL DEFAULT 0.5 CHECK (affection >= 0.0 AND affection <= 1.0),
  fear REAL NOT NULL DEFAULT 0.0 CHECK (fear >= 0.0 AND fear <= 1.0),
  resentment REAL NOT NULL DEFAULT 0.0 CHECK (resentment >= 0.0 AND resentment <= 1.0),
  debt REAL NOT NULL DEFAULT 0.0 CHECK (debt >= 0.0 AND debt <= 1.0),

  updated_turn INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),

  UNIQUE(game_id, from_type, from_id, to_type, to_id)
);
CREATE INDEX IF NOT EXISTS idx_relationships_from ON relationships(game_id, from_type, from_id);
CREATE INDEX IF NOT EXISTS idx_relationships_to ON relationships(game_id, to_type, to_id);

-- Pending evolutions table (Entity Evolution system)
-- Queues evolution suggestions for DM review before application
CREATE TABLE IF NOT EXISTS pending_evolutions (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  turn INTEGER NOT NULL,
  evolution_type TEXT NOT NULL,  -- 'trait_add', 'trait_remove', 'relationship_change'
  entity_type TEXT NOT NULL,     -- 'player', 'character', 'npc', 'location'
  entity_id TEXT NOT NULL,

  -- For trait evolutions
  trait TEXT,

  -- For relationship evolutions
  target_type TEXT,
  target_id TEXT,
  dimension TEXT,  -- 'trust', 'respect', 'affection', 'fear', 'resentment', 'debt'
  old_value REAL,
  new_value REAL,

  reason TEXT NOT NULL,  -- AI-generated explanation for the suggestion
  source_event_id TEXT REFERENCES events(id),
  status TEXT NOT NULL DEFAULT 'pending',  -- 'pending', 'approved', 'edited', 'refused'
  dm_notes TEXT,

  created_at TEXT DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pending_evolutions_game ON pending_evolutions(game_id, status);

-- Trait catalog table (Entity Evolution system)
-- Predefined vocabulary of traits that entities can acquire
CREATE TABLE IF NOT EXISTS trait_catalog (
  trait TEXT PRIMARY KEY,  -- Unique trait identifier (used as FK in entity_traits)
  category TEXT NOT NULL CHECK (category IN ('moral', 'emotional', 'capability', 'reputation')),
  description TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_trait_catalog_category ON trait_catalog(category);

-- Seed trait catalog with predefined vocabulary (24 traits: 6 per category)
-- Moral traits: govern ethical choices and alignment
INSERT OR IGNORE INTO trait_catalog (trait, category, description) VALUES
  ('merciful', 'moral', 'Shows compassion to enemies and the defeated'),
  ('ruthless', 'moral', 'Shows no mercy, eliminates threats without hesitation'),
  ('honest', 'moral', 'Speaks truth even when it costs them'),
  ('deceptive', 'moral', 'Lies and manipulates to achieve goals'),
  ('honorable', 'moral', 'Keeps promises and fights fair'),
  ('treacherous', 'moral', 'Breaks promises and betrays when advantageous');

-- Emotional traits: govern reactions and temperament
INSERT OR IGNORE INTO trait_catalog (trait, category, description) VALUES
  ('brave', 'emotional', 'Faces danger without hesitation'),
  ('fearful', 'emotional', 'Avoids danger and is easily intimidated'),
  ('calm', 'emotional', 'Maintains composure under pressure'),
  ('volatile', 'emotional', 'Quick to anger or panic when stressed'),
  ('optimistic', 'emotional', 'Expects favorable outcomes in difficult situations'),
  ('pessimistic', 'emotional', 'Expects the worst and prepares for failure');

-- Capability traits: govern skills and competencies
INSERT OR IGNORE INTO trait_catalog (trait, category, description) VALUES
  ('cunning', 'capability', 'Clever strategist who outthinks opponents'),
  ('naive', 'capability', 'Easily fooled and misses hidden meanings'),
  ('charismatic', 'capability', 'Naturally persuasive and likeable'),
  ('awkward', 'capability', 'Socially inept and struggles with interaction'),
  ('resourceful', 'capability', 'Makes do with little and improvises solutions'),
  ('dependent', 'capability', 'Relies heavily on others for support');

-- Reputation traits: govern how others perceive the entity
INSERT OR IGNORE INTO trait_catalog (trait, category, description) VALUES
  ('renowned', 'reputation', 'Famous and respected across the land'),
  ('infamous', 'reputation', 'Famous but feared or hated by many'),
  ('mysterious', 'reputation', 'Unknown and secretive, hard to read'),
  ('transparent', 'reputation', 'An open book whose motives are clear'),
  ('trusted', 'reputation', 'People believe their word without question'),
  ('distrusted', 'reputation', 'People doubt their motives and honesty');

-- Emergence notifications table (SEVT-011)
-- Tracks emergence opportunities for DM notification
CREATE TABLE IF NOT EXISTS emergence_notifications (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  emergence_type TEXT NOT NULL,  -- 'villain', 'ally'
  entity_type TEXT NOT NULL,     -- 'player', 'npc', 'location', 'item'
  entity_id TEXT NOT NULL,
  confidence REAL NOT NULL,      -- 0.0 to 1.0
  reason TEXT NOT NULL,          -- Human-readable explanation
  triggering_event_id TEXT NOT NULL REFERENCES events(id),
  contributing_factors TEXT NOT NULL,  -- JSON array of {dimension, value, threshold}
  status TEXT NOT NULL DEFAULT 'pending',  -- 'pending', 'acknowledged', 'dismissed'
  dm_notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_emergence_notifications_game ON emergence_notifications(game_id, status);
CREATE INDEX IF NOT EXISTS idx_emergence_notifications_entity ON emergence_notifications(entity_id, emergence_type);

-- Scenes table (NARR-001)
-- Groups turns into narrative units for chronicle generation
CREATE TABLE IF NOT EXISTS scenes (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  name TEXT,
  description TEXT,
  scene_type TEXT,  -- 'exploration', 'combat', 'dialogue', 'puzzle', 'transition', etc.
  location_id TEXT REFERENCES areas(id),
  started_turn INTEGER NOT NULL,
  completed_turn INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'abandoned')),
  mood TEXT,   -- 'tense', 'peaceful', 'ominous', 'celebratory', etc.
  stakes TEXT,  -- JSON or prose describing what's at risk
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_scenes_game ON scenes(game_id);
CREATE INDEX IF NOT EXISTS idx_scenes_status ON scenes(game_id, status);
CREATE INDEX IF NOT EXISTS idx_scenes_turns ON scenes(game_id, started_turn, completed_turn);
CREATE INDEX IF NOT EXISTS idx_scenes_location ON scenes(location_id);

-- Scene connections table (NARR-002)
-- Defines possible paths/transitions between scenes
CREATE TABLE IF NOT EXISTS scene_connections (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  from_scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  to_scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  requirements TEXT,  -- JSON object describing conditions to traverse (items, flags, stats, etc.)
  connection_type TEXT NOT NULL DEFAULT 'path',  -- 'path', 'conditional', 'hidden', 'one-way', 'teleport'
  description TEXT,   -- Human-readable description of this connection
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_scene_connections_game ON scene_connections(game_id);
CREATE INDEX IF NOT EXISTS idx_scene_connections_from ON scene_connections(from_scene_id);
CREATE INDEX IF NOT EXISTS idx_scene_connections_to ON scene_connections(to_scene_id);
CREATE INDEX IF NOT EXISTS idx_scene_connections_type ON scene_connections(connection_type);

-- Scene availability table (NARR-003)
-- Tracks which scenes are unlocked for each game
CREATE TABLE IF NOT EXISTS scene_availability (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  unlocked_turn INTEGER NOT NULL,
  unlocked_by TEXT,  -- Entity ID or event ID that triggered the unlock
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (game_id, scene_id)
);
CREATE INDEX IF NOT EXISTS idx_scene_availability_game ON scene_availability(game_id);
CREATE INDEX IF NOT EXISTS idx_scene_availability_scene ON scene_availability(scene_id);

-- Scene flags table (NARR-004)
-- Scene-specific flags that are separate from game-wide flags
CREATE TABLE IF NOT EXISTS scene_flags (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  flag_name TEXT NOT NULL,
  flag_value TEXT NOT NULL DEFAULT 'true',
  set_turn INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(game_id, scene_id, flag_name)
);
CREATE INDEX IF NOT EXISTS idx_scene_flags_game_scene ON scene_flags(game_id, scene_id);
CREATE INDEX IF NOT EXISTS idx_scene_flags_name ON scene_flags(game_id, flag_name);

-- World seeds table (World Seeding system)
-- Stores completed world seed configurations for games
CREATE TABLE IF NOT EXISTS world_seeds (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  dm_prompt TEXT NOT NULL,
  seed_data TEXT NOT NULL,  -- JSON WorldSeed
  research_log TEXT,        -- Optional full console output
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_world_seeds_game ON world_seeds(game_id);

-- View sessions table (Multi-View system)
-- Tracks active view sessions for party, DM, and player views
CREATE TABLE IF NOT EXISTS view_sessions (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  view_type TEXT NOT NULL CHECK (view_type IN ('party', 'dm', 'player')),
  character_id TEXT REFERENCES characters(id) ON DELETE CASCADE,  -- Required for 'player' view_type
  token_hash TEXT NOT NULL,  -- Hashed session token for validation
  display_name TEXT,  -- Player's chosen display name
  last_active TEXT DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_view_sessions_game ON view_sessions(game_id);
CREATE INDEX IF NOT EXISTS idx_view_sessions_token ON view_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_view_sessions_type ON view_sessions(game_id, view_type);

-- Join codes table (Multi-View system)
-- Short-lived codes for players to join game views
CREATE TABLE IF NOT EXISTS join_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,  -- Short alphanumeric code (e.g., 'ABC123')
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  view_type TEXT NOT NULL CHECK (view_type IN ('party', 'player')),  -- DM doesn't use join codes
  character_id TEXT REFERENCES characters(id) ON DELETE CASCADE,  -- Required for 'player' view_type
  expires_at TEXT NOT NULL,
  max_uses INTEGER DEFAULT 1,
  current_uses INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_join_codes_code ON join_codes(code);
CREATE INDEX IF NOT EXISTS idx_join_codes_game ON join_codes(game_id);

-- Perceived relationships table (Multi-View UI system)
-- Stores subjective relationship perceptions for player views
-- Player characters may perceive relationships differently than the truth
CREATE TABLE IF NOT EXISTS perceived_relationships (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  perceiver_id TEXT NOT NULL,    -- Character doing the perceiving
  target_id TEXT NOT NULL,       -- Who they're perceiving
  -- Perceived values (what the perceiver thinks the relationship is)
  perceived_trust REAL CHECK (perceived_trust IS NULL OR (perceived_trust >= 0.0 AND perceived_trust <= 1.0)),
  perceived_respect REAL CHECK (perceived_respect IS NULL OR (perceived_respect >= 0.0 AND perceived_respect <= 1.0)),
  perceived_affection REAL CHECK (perceived_affection IS NULL OR (perceived_affection >= 0.0 AND perceived_affection <= 1.0)),
  -- Note: fear/resentment are intentionally NOT included - these are hidden from perceiver
  last_updated_turn INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(game_id, perceiver_id, target_id)
);
CREATE INDEX IF NOT EXISTS idx_perceived_relationships_game ON perceived_relationships(game_id);
CREATE INDEX IF NOT EXISTS idx_perceived_relationships_perceiver ON perceived_relationships(game_id, perceiver_id);

-- Memory Journal table (Unreliable Self — Pillar 1)
-- Stores character-biased interpretations of events
-- The character's subjective memory may differ from canonical events
CREATE TABLE IF NOT EXISTS memory_journal (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL,           -- Character whose memory this is
  source_event_id TEXT NOT NULL REFERENCES events(id),
  turn INTEGER NOT NULL,                -- Turn when the memory was formed
  -- The biased journal entry (character's perspective)
  content TEXT NOT NULL,
  -- What distortion was applied
  distortion_type TEXT NOT NULL,        -- self_aggrandizing, guilt_suppression, etc.
  -- How strongly distorted (0 = faithful, 1 = heavily distorted)
  distortion_strength REAL NOT NULL DEFAULT 0.5 CHECK (distortion_strength >= 0.0 AND distortion_strength <= 1.0),
  -- Which traits influenced the distortion
  influencing_traits TEXT,              -- JSON array of trait names
  -- DM override
  dm_override TEXT,                     -- DM can replace the biased text
  dm_approved INTEGER DEFAULT 0,        -- 1 if DM has reviewed
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_memory_journal_game ON memory_journal(game_id);
CREATE INDEX IF NOT EXISTS idx_memory_journal_character ON memory_journal(game_id, character_id);
CREATE INDEX IF NOT EXISTS idx_memory_journal_turn ON memory_journal(game_id, turn);
CREATE INDEX IF NOT EXISTS idx_memory_journal_event ON memory_journal(source_event_id);

-- Chronicle entries table (Living Chronicle — Pillar 4)
-- Stores the biased historian's account of events
CREATE TABLE IF NOT EXISTS chronicle_entries (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  turn_start INTEGER NOT NULL,
  turn_end INTEGER NOT NULL,
  content TEXT NOT NULL,
  bias TEXT NOT NULL,                   -- sympathetic, hostile, detached, mocking, tragic
  source_event_ids TEXT NOT NULL,       -- JSON array of event IDs
  reputation_impact REAL NOT NULL DEFAULT 0.0 CHECK (reputation_impact >= -1.0 AND reputation_impact <= 1.0),
  dm_override TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chronicle_entries_game ON chronicle_entries(game_id);
CREATE INDEX IF NOT EXISTS idx_chronicle_entries_turns ON chronicle_entries(game_id, turn_start, turn_end);

-- Seed default starting area (only if not exists)
INSERT OR IGNORE INTO areas (id, name, description, tags)
VALUES (
  'default-area',
  'The Crossroads',
  'A weathered stone marker stands at the intersection of two ancient roads. To the north, dark pines crowd the horizon. Eastward, the land slopes toward distant farmsteads. The western road vanishes into rolling hills, while southward lies the village you left behind. The wind carries whispers of journeys begun and fates yet unwritten.',
  '["starting", "outdoor", "crossroads"]'
);

-- Someone is always at the crossroads, so the first deeds have a witness
INSERT OR IGNORE INTO npcs (id, name, description, current_area_id, disposition, tags)
VALUES (
  'crossroads-peddler',
  'Tamsin the Peddler',
  'A peddler resting against the stone marker, pack at her feet. She watches everyone who passes and forgets very little.',
  'default-area',
  'neutral',
  '["peddler", "witness"]'
);
