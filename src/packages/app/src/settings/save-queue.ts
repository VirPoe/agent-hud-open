/* Settings saves go through the app one at a time. A change made while a save
 * is running waits its turn; a setting changed again while it waits keeps only
 * its latest value, so a fast series of clicks ends at the last choice rather
 * than rewriting every step. Nothing made during a save is dropped. */
export type SaveSetting = (key: string, value: unknown) => Promise<unknown>;
export interface SaveFailure {
  key: string;
  message: string;
}
export interface SaveQueue {
  /** Queues a setting's value, starting the queue if nothing is running. */
  push(key: string, value: unknown): void;
  /** Resolves once every save made so far has finished. */
  idle(): Promise<void>;
}
export function createSaveQueue(
  save: SaveSetting,
  onFailure: (failure: SaveFailure | null) => void,
): SaveQueue {
  // Insertion order is the order the person touched each setting.
  const waiting = new Map<string, unknown>();
  let running: Promise<void> | null = null;
  const drain = async () => {
    while (waiting.size) {
      const [key, value] = waiting.entries().next().value as [string, unknown];
      waiting.delete(key);
      // A failure stays until the next save, as one failure is shown at a time.
      onFailure(null);
      try {
        await save(key, value);
      } catch (error) {
        onFailure({
          key,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };
  return {
    push(key, value) {
      waiting.set(key, value);
      running ??= drain().finally(() => {
        running = null;
      });
    },
    async idle() {
      while (running) await running;
    },
  };
}
