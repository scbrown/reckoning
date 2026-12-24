---
title: Reckoning Roadmap
type: plan
status: active
created: 2026-12-24
updated: 2026-12-24
authors:
  - human
  - agent
related:
  - ./docs/VISION.md
  - ./docs/plan/README.md
tags:
  - roadmap
  - planning
---

# Reckoning roadmap

Last updated 2026-12-24. Dates are targets and will move.

## Where this is going

*"You are not who you think you are, and you will be judged by who you actually became."*

Reckoning is a tabletop role-playing game in which you are the Dungeon Master: a language
model suggests what happens, and nothing enters the story until you say so. Everyone who saw
a deed remembers it differently, your own character included. In the end those memories are
heard at a trial, and the verdict is not guilty or innocent but "Who are you, really?" The
whole idea is in the [vision](docs/VISION.md).

## Timeline

<p align="center">
  <img src="assets/roadmap/timeline.svg" width="440" alt="Animated timeline from December 2026 to May 2027. A small pixel portrait of the player walks down a thread past three stages. Now, December: new games open on their first scene without a refresh, and deeds are recorded with their witnesses. Next, January and February: worlds you ask for in January; your own screen, joined by code from a phone, from January to February; challenges that fit your habits and the memory journal in February. Later, March to May: faces and places in March; an opening scene from March to April; the Chronicle in April; the full trial in May. At the end the portrait stands beside two other versions of itself, a dark one with red eyes from the bandit's memory and a bright one with blue eyes from the child's memory. Each witness remembers a different person.">
</p>

## Already here

This is an early game with rough edges. For this page we ran it on 24 December 2026 with the
built-in practice storyteller, which always answers with the same few lines. We did not try
the real storyteller, which needs the Claude command line, or the spoken narration, which
needs an ElevenLabs key.

### You decide what happens

The storyteller offers a beat. You accept it, edit it, ask for another or write your own, and
only then does it join the story. The other three party members and the inn in this picture
are sample data that every new game shows for now.

<img src="assets/roadmap/dungeon-master-view.png" width="720" alt="The Dungeon Master screen. On the left a party of four, in the middle the story so far and an editor holding the next suggested beat, on the right buttons to accept, edit, regenerate or inject. A strip at the bottom previews what the players see.">

### A screen for the whole table

A second page shows only the story, with no controls and no secrets, and follows along as you
accept beats. It is still plain: no faces and no scenery yet.

<img src="assets/roadmap/party-view.png" width="720" alt="The shared party screen: the place name, The Crossroads, a green Connected light, and the accepted line of story.">

### A trial where witnesses disagree

The trial page reads the charges, lets each witness speak and draws your portrait the way that
witness remembers you. We filled this one by hand with the example from the vision. A game you
play today does not reach it yet, because it does not record who was watching. That is the
second row under [Now](#now-december-2026).

<img src="assets/roadmap/trial.png" width="720" alt="The trial page. Charge: the player threw gold at bandits and fled, and a child was left behind. The bandit, for the prosecution, remembers a coward and a dark face with red eyes. The child, for the defense, remembers someone scared whose gold bought medicine, and a bright face with blue eyes. The verdict says too little is known of this traveler to render judgment.">

## Now: December 2026

| Area | What you will notice | Where |
|---|---|---|
| First scene | A new game opens on its first scene, and accepting a beat brings the next one. Today both can need a page refresh. | [game screen](packages/client/src/views/dm-view.ts), [game state](packages/client/src/state/game-state.ts) |
| Witnesses | Each beat you accept keeps who did what and who saw it. Habits, memories and the trial all depend on this. | [design](docs/plan/structured-events.md), [engine](packages/server/src/services/game-engine) |

## Next: January and February 2027

| Area | What you will notice | Where |
|---|---|---|
| Worlds you ask for | "Something like a heist film, but in a dwarven stronghold" becomes the world you play in. The theme, tone and party you pick for a new game count too; today they are ignored. | [design](docs/plan/world-seeding.md) |
| Your own screen | Players join from their phone with a short code and see the story as their character does. The page exists but does not load a character yet. | [joining](docs/plan/party-join-system.md), [views](docs/plan/multi-view-ui.md) |
| Challenges that fit you | The story notices habits, such as always showing mercy, and tests them. Sometimes your instinct will be right. The rules are written but not connected to play. | [vision](docs/VISION.md#pillar-3-the-pattern-engine-psychological-targeting), [code](packages/server/src/services/chronicle) |
| Memory journal | Your character writes down what they believe happened, which may flatter them. The ways a memory can bend are written; nothing fills the journal during play. | [vision](docs/VISION.md#pillar-1-the-unreliable-self), [code](packages/server/src/services/memory) |

## Later: March to May 2027

| Area | What you will notice | Where |
|---|---|---|
| Faces and places | Pixel portraits and scenes on the game screens, with ready-made art when none can be drawn. | [pixel art](docs/plan/pixelsrc-integration.md), [ready-made art](docs/plan/asset-fallback.md) |
| Opening scene | A skippable introduction, under a minute, that presents the world and its people. | [design](docs/plan/intro-scene.md) |
| The Chronicle | A historian with opinions writes up your adventure, and strangers know you by that version. | [vision](docs/VISION.md#pillar-4-the-living-chronicle--the-trial), [code](packages/server/src/services/chronicle/narrator.ts) |
| The full trial | You present your side, question hostile witnesses and hear a verdict drawn from the whole game. | [vision](docs/VISION.md#pillar-4-the-living-chronicle--the-trial), [code](packages/server/src/services/chronicle/trial.ts) |

## Open questions

These come from the [vision](docs/VISION.md#open-questions) and have no answer yet.

- How do we keep challenges aimed at your habits from feeling unfair?
- How much of a long game can the storyteller remember, and what gets summarized?
- How dark may consequences get, and should players set the limit?
- What happens when a party splits up?

## How this page is kept

By hand. A pull request that finishes something listed here updates this page and
[the timeline](assets/roadmap/timeline.svg) too. The [plan pages](docs/plan/README.md) go into
more detail, but some call a part complete when its code exists and play does not use it yet.
Where they differ, this page describes what we saw running.
