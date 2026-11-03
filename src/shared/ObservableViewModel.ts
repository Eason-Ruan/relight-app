/** Stable snapshots for React.useSyncExternalStore; never mutate a published object. */
export abstract class ObservableViewModel<T> {
  private readonly listeners = new Set<() => void>();
  protected constructor(protected snapshot: T) {}
  readonly getSnapshot = (): T => this.snapshot;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  protected publish(snapshot: T): void {
    this.snapshot = snapshot;
    this.listeners.forEach((listener) => listener());
  }
}
