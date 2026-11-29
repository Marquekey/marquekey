const MAX_TIMER_MS = 2_147_483_647;

type Timer = ReturnType<typeof setTimeout>;

function unref(timer: Timer): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    timer.unref();
    return;
  }
  (globalThis as { Deno?: { unrefTimer(id: number): void } }).Deno?.unrefTimer(timer as unknown as number);
}

export class Scheduler {
  readonly #clock: () => number;
  readonly #run: () => void;
  #timer: Timer | undefined;

  constructor(clock: () => number, run: () => void) {
    this.#clock = clock;
    this.#run = run;
  }

  at(seconds: number): void {
    this.stop();
    const delay = Math.min(Math.max(0, seconds * 1000 - this.#clock()), MAX_TIMER_MS);
    const timer = setTimeout(() => {
      this.#timer = undefined;
      this.#run();
    }, delay);
    unref(timer);
    this.#timer = timer;
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
