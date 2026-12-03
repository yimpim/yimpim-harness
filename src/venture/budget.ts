/**
 * The dollar cap of a venture run. Every model call is checked BEFORE it is made: a call that could take the run past the cap
 * is not made. Spending is recorded from the real per-call prices the client already reports; a call with no reported price
 * is counted at a pessimistic flat rate per token, so a missing price never looks like free.
 */
export class BudgetExceeded extends Error {
  constructor(readonly scope: string, readonly spent: number, readonly limit: number) {
    super(`The ${scope} budget of $${limit.toFixed(2)} would be exceeded ($${spent.toFixed(2)} spent). Stopping before the next call.`);
    this.name = "BudgetExceeded";
  }
}

/** Dollars per token for a call that reported no price: $1 per million tokens, above what the cheap models cost. */
export const UNPRICED_RATE = 1 / 1_000_000;

export interface SpendRecord {
  cost?: number;
  tokens?: number;
}

export const costOf = (r: SpendRecord): number => (typeof r.cost === "number" && Number.isFinite(r.cost) && r.cost >= 0 ? r.cost : (r.tokens ?? 0) * UNPRICED_RATE);

export class Budget {
  private total = 0;
  /** Calls started and not yet priced: each is assumed to cost `reserve`, so calls made at the same time cannot all slip under the cap. */
  inflight = 0;
  private readonly parts = new Map<string, number>();

  private limit: number;

  /** `reserve` is what one more call is assumed to cost at most; a call is refused when spent + reserve would pass a limit. */
  constructor(cap: number, readonly reserve = 0.05) {
    if (!(cap > 0)) throw new Error("The budget must be more than zero dollars.");
    this.limit = cap;
  }

  /** The most the run may spend: what it started with, plus anything a person has put in since. */
  get cap(): number {
    return this.limit;
  }

  /** Adds money a person chose to put in. Only ever called with an amount they gave. */
  raiseCap(by: number): void {
    if (Number.isFinite(by) && by > 0) this.limit += by;
  }

  get spent(): number {
    return this.total;
  }

  get remaining(): number {
    return Math.max(0, this.cap - this.total);
  }

  spentOn(name: string): number {
    return this.parts.get(name) ?? 0;
  }

  add(cost: number, name?: string): void {
    if (!(cost > 0)) return;
    this.total += cost;
    if (name) this.parts.set(name, (this.parts.get(name) ?? 0) + cost);
  }

  /** Throws when one more call could pass the cap. Called before every model call. */
  guard(limits: { name: string; limit: number; spent: number; inflight?: number }[] = []): void {
    if (this.total + (this.inflight + 1) * this.reserve > this.cap) throw new BudgetExceeded("run", this.total, this.cap);
    for (const l of limits) if (l.spent + ((l.inflight ?? 0) + 1) * this.reserve > l.limit) throw new BudgetExceeded(l.name, l.spent, l.limit);
  }

  /** A part of the run with its own limit, inside the whole run's cap. */
  scope(name: string, limit: number): Scope {
    return new Scope(this, name, Math.min(limit, this.cap));
  }
}

export class Scope {
  inflight = 0;

  constructor(private readonly budget: Budget, readonly name: string, readonly limit: number) {}

  get spent(): number {
    return this.budget.spentOn(this.name);
  }

  get remaining(): number {
    return Math.max(0, Math.min(this.limit - this.spent, this.budget.remaining));
  }

  add(cost: number): void {
    this.budget.add(cost, this.name);
  }

  /** Whether a call that could cost up to `usd` fits in what is left of this part and of the whole run, counting calls already under way. */
  canAfford(usd: number): boolean {
    const held = (this.budget.inflight + 1) * this.budget.reserve;
    return this.limit - this.spent - this.inflight * this.budget.reserve >= usd && this.budget.cap - this.budget.spent - held >= usd;
  }

  guard(): void {
    this.budget.guard([{ name: this.name, limit: this.limit, spent: this.spent, inflight: this.inflight }]);
  }

  /** Checks the budget and, in the same step, counts the call as started. Pair with `leave`. */
  enter(): void {
    this.guard();
    this.inflight++;
    this.budget.inflight++;
  }

  leave(): void {
    this.inflight--;
    this.budget.inflight--;
  }
}
