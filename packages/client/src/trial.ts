import wasmUrl from '@stiwi/pixelsrc-wasm/pkg/pixelsrc_bg.wasm?url';
import type { TrialPresentation } from '@reckoning/shared/game';
import { PixelsrcRenderer } from './services/pixelsrc/index.js';

const root = document.getElementById('trial')!;
const params = new URLSearchParams(location.search);
const renderer = new PixelsrcRenderer();

async function loadTrial(): Promise<void> {
  const gameId = params.get('gameId');
  const playerId = params.get('playerId');
  if (!gameId || !playerId) throw new Error('Choose a game and character to view their trial.');
  const response = await fetch(`/api/chronicle/trial/${encodeURIComponent(gameId)}/${encodeURIComponent(playerId)}`);
  if (!response.ok) throw new Error('Unable to load this trial.');
  const trial: TrialPresentation = await response.json();
  root.replaceChildren();
  const charges = document.createElement('section');
  const heading = document.createElement('h2');
  heading.textContent = 'Charges';
  charges.append(heading);
  for (const charge of trial.charges) {
    const text = document.createElement('p');
    text.textContent = charge.chronicleExcerpt;
    charges.append(text);
  }
  root.append(charges);
  const testimony = document.createElement('section');
  testimony.id = 'testimony';
  root.append(testimony);
  if (trial.portrait) await renderer.init(wasmUrl);
  for (const witness of trial.testimony) {
    const card = document.createElement('article');
    card.dataset.witnessId = witness.npcId;
    const title = document.createElement('h2');
    title.textContent = `${witness.npcName} — ${witness.side}`;
    card.append(title);
    if (trial.portrait && witness.portraitVariant) {
      const { source, spriteName, characterName, characterId } = trial.portrait;
      const variant = { type: 'variant', base: spriteName, ...witness.portraitVariant };
      try {
        const result = renderer.render(`${source}\n${JSON.stringify(variant)}`, variant.name);
        const image = document.createElement('img');
        image.alt = `${characterName} as remembered by ${witness.npcName}`;
        image.dataset.characterId = characterId;
        image.dataset.variant = variant.name;
        image.src = `data:image/png;base64,${btoa(String.fromCharCode(...result.data))}`;
        card.append(image);
      } catch {
        const fallback = document.createElement('p');
        fallback.textContent = 'Portrait unavailable';
        card.append(fallback);
      }
    }
    const account = document.createElement('p');
    account.textContent = witness.content;
    card.append(account);
    testimony.append(card);
  }
  if (!trial.testimony.length) testimony.textContent = 'No witnesses have testified.';
  const verdict = document.createElement('p');
  verdict.textContent = trial.verdict.narrative;
  root.append(verdict);
}

loadTrial().catch(error => { root.textContent = error instanceof Error ? error.message : 'Unable to load trial.'; });
