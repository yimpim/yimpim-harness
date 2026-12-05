/**
 * How the build allowance is handed out when more than one idea is built.
 *
 * - With `parallel` builds at once, the allowance is shared between the builds in flight.
 * - With `fill` (continue within the budget), the first build may use what it needs of the whole allowance and the next idea in line is
 *   started only while what is left is at least `minNext`, so a larger budget builds the first idea and then as many more as it can pay for.
 * - Without `fill`, every idea asked for gets an equal share of what is left, and money one build did not use flows on to the next.
 *
 * What a running build is allowed is held back until it finishes, then replaced by what it really spent.
 */
export interface PoolOptions {
  /** The whole build allowance, in dollars. */
  limit: number;
  /** Builds that may run at once (at least 1). */
  parallel: number;
  /** Start further ideas while the allowance left is at least `minNext`. */
  fill: boolean;
  /** The least a build may be given. */
  minNext: number;
}

export class BuildPool {
  private spent = 0;
  private held = 0;
  /** Money put in after the start. */
  private extra = 0;
  private running = 0;

  constructor(private readonly o: PoolOptions) {}

  get free(): number {
    return Math.max(0, this.o.limit + this.extra - this.spent - this.held);
  }

  get inFlight(): number {
    return this.running;
  }

  /**
   * The allowance for the next build, or 0 when there is too little left to start one. `waiting` counts the ideas still to be built,
   * this one included. Call `finish` with the same allowance when the build ends.
   */
  start(waiting: number, minNext = this.o.minNext): number {
    const slots = Math.max(1, Math.min(this.o.parallel - this.running, waiting));
    const share = this.o.fill ? this.free / slots : this.free / Math.max(1, waiting);
    if (share < minNext || this.free < minNext) return 0;
    const cap = Math.min(share, this.free);
    this.held += cap;
    this.running++;
    return cap;
  }

  /** Adds money a person chose to put in, so a further idea can be started. */
  invest(amount: number): void {
    if (Number.isFinite(amount) && amount > 0) this.extra += amount;
  }

  /** Money put in for a build that is already running: it is added to the run's allowance and held by that build. Give `finish` the allowance plus this. */
  grow(amount: number): void {
    if (!(Number.isFinite(amount) && amount > 0)) return;
    this.extra += amount;
    this.held += amount;
  }

  finish(cap: number, spent: number): void {
    this.held = Math.max(0, this.held - cap);
    this.spent += Math.max(0, spent);
    this.running = Math.max(0, this.running - 1);
  }
}

/** What a further build needs left in the allowance before it is worth starting. */
export const MIN_FURTHER_BUILD = 2;
