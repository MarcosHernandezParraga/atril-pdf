// Copyright (c) 2026 Marcos Hernández Párraga. Licensed under the MIT License.
import { CancelledError, RenderQueue } from '../renderQueue';

/** A drawing that finishes when the test says so. */
function drawer(log: string[]) {
  const pending = new Map<string, () => void>();
  return {
    draw: (name: string) => () =>
      new Promise<string>((resolve) => {
        log.push(name);
        pending.set(name, () => resolve(name));
      }),
    finish: async (name: string) => {
      pending.get(name)?.();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
  };
}

const tick = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const places = (n: number) => Array.from({ length: n }, (_, i) => `doc:${i}`);

describe('RenderQueue', () => {
  it('draws the page on screen before the others asked at the same moment', async () => {
    const log: string[] = [];
    const d = drawer(log);
    const q = new RenderQueue<string>();
    q.setFocus(places(10), 5);
    for (const i of [3, 4, 5, 6, 7]) void q.request(`p${i}`, `doc:${i}`, 'screen', d.draw(`p${i}`));
    await tick();
    expect(log).toEqual(['p5']);
    await d.finish('p5');
    expect(log).toEqual(['p5', 'p6']);
  });

  it('skips the pages left behind while sliding quickly', async () => {
    const log: string[] = [];
    const d = drawer(log);
    const q = new RenderQueue<string>();
    q.setFocus(places(20), 0);
    const asked = [0, 1, 2, 3].map((i) => q.request(`p${i}`, `doc:${i}`, 'screen', d.draw(`p${i}`)));
    await tick();
    expect(log).toEqual(['p0']);
    // The musician slides on: pages 1 to 3 leave the screen before being drawn.
    for (const i of [1, 2, 3]) q.release(`p${i}`);
    q.setFocus(places(20), 12);
    void q.request('p12', 'doc:12', 'screen', d.draw('p12'));
    await d.finish('p0');
    expect(log).toEqual(['p0', 'p12']);
    await expect(asked[1]).rejects.toBeInstanceOf(CancelledError);
    await d.finish('p12');
    expect(q.size).toBe(0);
  });

  it('keeps the pages prepared in advance near the reader and drops the far ones', async () => {
    const log: string[] = [];
    const d = drawer(log);
    const q = new RenderQueue<string>();
    q.setFocus(places(20), 0);
    void q.request('busy', 'doc:0', 'screen', d.draw('busy'));
    await tick();
    const far = q.request('p2', 'doc:2', 'ahead', d.draw('p2'));
    const near = q.request('p9', 'doc:9', 'ahead', d.draw('p9'));
    q.setFocus(places(20), 8);
    await d.finish('busy');
    expect(log).toEqual(['busy', 'p9']);
    await expect(far).rejects.toBeInstanceOf(CancelledError);
    await d.finish('p9');
    await expect(near).resolves.toBe('p9');
  });

  it('prepares next pages first, then the previous one, as before', async () => {
    const log: string[] = [];
    const d = drawer(log);
    const q = new RenderQueue<string>();
    q.setFocus(places(10), 4);
    void q.request('busy', 'other:0', 'always', d.draw('busy'));
    await tick();
    for (const i of [5, 6, 3, 7]) void q.request(`p${i}`, `doc:${i}`, 'ahead', d.draw(`p${i}`));
    for (const name of ['busy', 'p5', 'p6', 'p3']) await d.finish(name);
    expect(log).toEqual(['busy', 'p5', 'p6', 'p3', 'p7']);
  });

  it('never drops what must always be drawn, and draws the same page once', async () => {
    const log: string[] = [];
    const d = drawer(log);
    const q = new RenderQueue<string>();
    const a = q.request('cover', 'other:0', 'always', d.draw('cover'));
    const b = q.request('cover', 'other:0', 'screen', d.draw('cover-again'));
    q.release('cover');
    await tick();
    await d.finish('cover');
    await expect(a).resolves.toBe('cover');
    await expect(b).resolves.toBe('cover');
    expect(log).toEqual(['cover']);
  });

  it('goes on after a drawing that fails', async () => {
    const q = new RenderQueue<string>();
    const bad = q.request('bad', 'doc:0', 'always', () => Promise.reject(new Error('broken')));
    const good = q.request('good', 'doc:1', 'always', () => Promise.resolve('ok'));
    await expect(bad).rejects.toThrow('broken');
    await expect(good).resolves.toBe('ok');
  });
});
