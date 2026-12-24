import { test, expect } from '@playwright/test';

test('trial renders two witness memories of one base portrait with different pixels', async ({ page, request }) => {
  const fixture = await (await request.get('http://127.0.0.1:3187/fixture')).json();
  const correction = await request.post(`http://127.0.0.1:3187/api/memory/${fixture.memoryId}/override`, {
    data: { content: 'The traveler showed mercy.' },
  });
  expect(correction.ok()).toBeTruthy();
  const response = await request.get(`http://127.0.0.1:3187/api/chronicle/trial/${fixture.gameId}/hero`);
  expect(response.ok()).toBeTruthy();
  const trial = await response.json();
  expect(trial.portrait.source).toBe(fixture.source);
  expect(trial.portrait.source.split('\n').filter((line: string) => JSON.parse(line).type === 'sprite')).toHaveLength(1);
  expect(trial.testimony.map((witness: { side: string }) => witness.side)).toEqual(['prosecution', 'defense']);
  await page.goto(`/trial.html?gameId=${fixture.gameId}&playerId=hero`);
  const portraits = page.locator('#testimony img');
  await expect(portraits, await page.locator('#trial').innerText()).toHaveCount(2);
  const pixels = await portraits.evaluateAll(async elements => Promise.all(elements.map(async element => {
    const image = element as HTMLImageElement;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return { character: image.dataset.characterId, width: canvas.width, height: canvas.height,
      pixels: Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data) };
  })));
  expect(pixels.map(portrait => portrait.character)).toEqual(['hero', 'hero']);
  expect(pixels.map(portrait => [portrait.width, portrait.height])).toEqual([[3, 2], [3, 2]]);
  expect(pixels[0]!.pixels.slice(4, 8)).toEqual([188, 113, 128, 255]);
  expect(pixels[1]!.pixels.slice(4, 8)).toEqual([246, 215, 170, 255]);
  expect(pixels[0]!.pixels).not.toEqual(pixels[1]!.pixels);
  await expect(page.getByText('The traveler spared a prisoner.', { exact: true })).toHaveCount(1);
  await expect(page.getByText('I saw how the traveler spared a prisoner.', { exact: true })).toBeVisible();
  await expect(page.getByText('The traveler showed mercy.', { exact: true })).toBeVisible();
  await expect(page.getByText('The traveler threatened the prisoner.', { exact: true })).toHaveCount(0);
});


test('trial keeps charges, testimony and verdict when WASM cannot load', async ({ page, request }) => {
  const fixture = await (await request.get('http://127.0.0.1:3187/fixture')).json();
  const trial = await (await request.get(`http://127.0.0.1:3187/api/chronicle/trial/${fixture.gameId}/hero`)).json();
  let wasmRequests = 0;
  await page.route('**/*.wasm*', route => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    wasmRequests += 1;
    return route.abort();
  });
  await page.goto(`/trial.html?gameId=${fixture.gameId}&playerId=hero`);
  await expect(page.getByText(trial.verdict.narrative, { exact: true })).toBeVisible();
  expect(wasmRequests).toBeGreaterThan(0);
  await expect(page.getByRole('heading', { name: 'Charges' })).toBeVisible();
  await expect(page.locator('#testimony article')).toHaveCount(2);
  await expect(page.getByText('Portrait unavailable', { exact: true })).toHaveCount(2);
  for (const witness of trial.testimony) {
    await expect(page.locator(`[data-witness-id="${witness.npcId}"]`)).toContainText(witness.content);
  }
  for (const charge of trial.charges) {
    await expect(page.locator('#trial > section').first()).toContainText(charge.chronicleExcerpt);
  }
});
