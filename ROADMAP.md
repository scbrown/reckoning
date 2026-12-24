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
  <img src="assets/roadmap/timeline.svg" width="440" alt="Animated timeline from December 2026 to May 2027. A small pixel portrait of the player walks down a thread past three stages. Now, December, both done: new games open on their first scene without a refresh, and deeds are recorded with their witnesses. Next, January and February: worlds you ask for in January; your own screen, joined by code from a phone, from January to February; challenges that fit your habits and the memory journal in February. Later, March to May: faces and places in March; an opening scene from March to April; the Chronicle in April; the full trial in May. At the end the portrait stands beside two other versions of itself, a dark one with red eyes from the bandit's memory and a bright one with blue eyes from the child's memory. Each witness remembers a different person.">
</p>

## Already here

This is an early game with rough edges. For this page we ran it on 24 December 2026. The
pictures show the built-in practice storyteller, which always answers with the same few lines.
We also played a short game with the real storyteller, which needs the Claude command line and
took 7 to 11 seconds for each beat. We did not try the spoken narration, which needs an
ElevenLabs key.

### You decide what happens

The storyteller offers a beat. You accept it, edit it, ask for another or write your own, and
only then does it join the story and the next one arrive. The party is the one you choose when
you start the game. Reload the page, or open a saved game, and the story, the party and the
waiting beat are still there. A long game opens on its newest beats and shows earlier ones when
you ask. You can pause the game, and it stays paused. With the game open on two computers, a beat
accepted on one shows on the other at once.

<img src="assets/roadmap/dungeon-master-view.png" width="720" alt="The Dungeon Master screen. On the left a party of three, in the middle the story so far and an editor holding the next suggested beat, on the right the buttons Auto, Pause, Step and Stop with Pause lit, buttons to accept, edit, regenerate or inject, and the current scene, The broken cart. A link at the top goes to the trial. A strip at the bottom previews what the players see.">

### A screen for the whole table

A second page is for everyone at the table: the newest part of the story, the place, the scene
you started, and the name, role and health of everybody in the party, in letters you can read
from across the room. It has no controls, and the server does not send it the waiting beat, your
notes or hidden traits. It follows along as you accept beats. Health does not change in play yet,
and there are no faces and no scenery.

<img src="assets/roadmap/party-view.png" width="720" alt="The shared party screen: the place name, The Crossroads, the scene, The broken cart, five accepted lines of story in large letters, and at the bottom Aldric, Mira and Bram, each with a role and a health bar.">

### A trial with witnesses from your game

The trial page reads the charges and hears everyone who saw your deeds, and the person each deed
was done to. A link on the Dungeon Master screen takes you there, and another brings you back to
the same place in the game. Before your first deed it says why there is nothing to judge yet.
Each witness tells in a sentence or two what they saw; the opening scene is not a charge.
This one comes from a game of five beats, played with the practice storyteller. The witnesses do
not disagree yet. Memories that bend come with the memory journal under
[Next](#next-january-and-february-2027). The page can also draw you the way each witness
remembers you, but play does not make a portrait yet.

<img src="assets/roadmap/trial.png" width="720" alt="The trial page of a played game, with a link back to the game. Charges: the player helped a loaded cart out of a ditch, confessed to taking the cart, and let a thief go. Three witnesses speak for the defense, each with one sentence for each deed. Mira and Bram, the companions, saw Aldric confess to Tamsin. Tamsin the Peddler says: Aldric confessed to me. The verdict says too little is known of this traveler to render judgment.">

## Now: December 2026

Both are done.

| Area | What you will notice | Where |
|---|---|---|
| First scene | Done: a new game opens on its first scene, and accepting a beat brings the next one, without a page refresh. | [game screen](packages/client/src/views/dm-view.ts), [game state](packages/client/src/state/game-state.ts) |
| Witnesses | Done: each beat you accept keeps who did what and who saw it. Habits, memories and the trial all depend on this. | [design](docs/plan/structured-events.md), [engine](packages/server/src/services/game-engine) |

## Next: January and February 2027

| Area | What you will notice | Where |
|---|---|---|
| Worlds you ask for | Describe a film, book or game you like and play in a world made from it. Your chosen theme and tone count too; today they are ignored. | [design](docs/plan/world-seeding.md) |
| Your own screen | Join from your phone with a short code and see the story as your character does. The page exists and shows your character, but there is no way to join from a phone yet. | [joining](docs/plan/party-join-system.md), [views](docs/plan/multi-view-ui.md) |
| Challenges that fit you | The story notices habits, such as always showing mercy, and tests them. The rules are written but not connected to play. | [vision](docs/VISION.md#pillar-3-the-pattern-engine-psychological-targeting), [code](packages/server/src/services/chronicle) |
| Memory journal | Your character writes down what they believe happened. The rules for bending a memory are written, but play does not fill the journal yet. | [vision](docs/VISION.md#pillar-1-the-unreliable-self), [code](packages/server/src/services/memory) |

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
