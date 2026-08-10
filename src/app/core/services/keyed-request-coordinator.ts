export class KeyedSerialTaskQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) || Promise.resolve();
    const result = previous
      .catch(() => undefined)
      .then(task);
    const tail = result.then(
      () => undefined,
      () => undefined
    );

    this.tails.set(key, tail);
    tail.then(() => {
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    });
    return result;
  }

  wait(key: string): Promise<void> {
    return (this.tails.get(key) || Promise.resolve()).then(
      () => undefined,
      () => undefined
    );
  }

  hasPending(key: string): boolean {
    return this.tails.has(key);
  }
}

export class LatestRequestGuard {
  private readonly generations = new Map<string, number>();

  begin(key: string): number {
    const generation = this.current(key) + 1;
    this.generations.set(key, generation);
    return generation;
  }

  invalidate(key: string): number {
    return this.begin(key);
  }

  current(key: string): number {
    return this.generations.get(key) || 0;
  }

  isCurrent(key: string, generation: number): boolean {
    return this.current(key) === generation;
  }
}
