// Copyright (c) 2026 Marcos Hernández Párraga. Licensed under the MIT License.
//
// Order in which pages are drawn. The PDF engines draw one page at a time, so
// when many pages are asked for at once (sliding quickly through a heavy
// conductor's score) the page in front of the musician goes first, and pages
// that were left behind on the way are skipped instead of making it wait.

/**
 * Who asks for a page:
 * - `screen`: a page on screen; it is withdrawn with `release` when it leaves.
 * - `ahead`: prepared in advance; skipped when the reader has gone far from it.
 * - `always`: always drawn (sharing a score, library covers…).
 */
export type Want = 'screen' | 'ahead' | 'always';

export class CancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelledError';
  }
}

interface Job<T> {
  key: string;
  place: string;
  run: () => Promise<T>;
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
  screen: number;
  ahead: boolean;
  always: boolean;
  seq: number;
  started: boolean;
}

/** Pages prepared in advance are kept this many pages forward and back. */
const AHEAD_FORWARD = 4;
const AHEAD_BACK = 2;

export class RenderQueue<T> {
  private jobs = new Map<string, Job<T>>();
  private running = 0;
  private seq = 0;
  private places: string[] = [];
  private positions = new Map<string, number>();
  private focus = -1;
  private pumping = false;

  constructor(private maxRunning = 1) {}

  /**
   * The pages of the score being read (one `place` per page, in order) and
   * the one on screen; `null` when no score is open.
   */
  setFocus(places: string[] | null, index = -1): void {
    this.places = places ?? [];
    this.focus = places ? index : -1;
    this.positions.clear();
    // A page that appears twice counts where it is nearest to the one on screen.
    this.places.forEach((p, i) => {
      const prev = this.positions.get(p);
      if (prev === undefined || Math.abs(i - this.focus) < Math.abs(prev - this.focus)) {
        this.positions.set(p, i);
      }
    });
  }

  /** Draws `run` in turn; the same `key` asked twice is drawn once. */
  request(key: string, place: string, want: Want, run: () => Promise<T>): Promise<T> {
    let job = this.jobs.get(key);
    if (!job) {
      let resolve!: (v: T) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      // A page skipped because nobody waits for it any more is not an error.
      promise.catch(() => undefined);
      job = {
        key,
        place,
        run,
        promise,
        resolve,
        reject,
        screen: 0,
        ahead: false,
        always: false,
        seq: 0,
        started: false,
      };
      this.jobs.set(key, job);
    }
    job.seq = ++this.seq;
    if (want === 'screen') job.screen += 1;
    else if (want === 'ahead') job.ahead = true;
    else job.always = true;
    this.schedule();
    return job.promise;
  }

  /** A page that asked with `screen` has left the screen. */
  release(key: string): void {
    const job = this.jobs.get(key);
    if (job && job.screen > 0) job.screen -= 1;
  }

  /** Jobs waiting or being drawn (for tests). */
  get size(): number {
    return this.jobs.size;
  }

  private distance(job: Job<T>): number | undefined {
    const pos = this.positions.get(job.place);
    return pos === undefined || this.focus < 0 ? undefined : pos - this.focus;
  }

  private unwanted(job: Job<T>): boolean {
    if (job.screen > 0 || job.always) return false;
    if (!job.ahead) return true;
    const d = this.distance(job);
    return d !== undefined && (d > AHEAD_FORWARD || d < -AHEAD_BACK);
  }

  /** Lower goes first. */
  private rank(job: Job<T>): [number, number] {
    const d = this.distance(job);
    // Pages of another score (the next piece of a concert, a cover…): in order of arrival.
    if (d === undefined) return [1000, job.seq];
    // Forward pages before the ones behind (the previous page after the next two),
    // pages on screen before those prepared in advance, and the newest request
    // first (a sharper page asked for while zooming).
    const near = d >= 0 ? d : -d * 2.5;
    return [near + (job.screen > 0 || job.always ? 0 : 0.1), -job.seq];
  }

  /** Waits for every request made in the same moment, then picks the best one. */
  private schedule() {
    if (this.pumping) return;
    this.pumping = true;
    void Promise.resolve().then(() => {
      this.pumping = false;
      this.pump();
    });
  }

  private pump() {
    while (this.running < this.maxRunning) {
      let best: Job<T> | undefined;
      let bestRank: [number, number] = [Infinity, Infinity];
      for (const [key, job] of this.jobs) {
        if (job.started) continue;
        if (this.unwanted(job)) {
          this.jobs.delete(key);
          job.reject(new CancelledError());
          continue;
        }
        const r = this.rank(job);
        if (r[0] < bestRank[0] || (r[0] === bestRank[0] && r[1] < bestRank[1])) {
          best = job;
          bestRank = r;
        }
      }
      if (!best) return;
      const job = best;
      job.started = true;
      this.running += 1;
      let done: Promise<T>;
      try {
        done = job.run();
      } catch (e) {
        done = Promise.reject(e);
      }
      void done.then(job.resolve, job.reject).finally(() => {
        this.running -= 1;
        if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
        this.pump();
      });
    }
  }
}
