/** Observer failures cannot change an already committed operation. */
export class LocalEvents {
  private listeners = new Set<() => void>();
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  emit(): void { for (const listener of [...this.listeners]) { try { listener(); } catch { /* isolate UI */ } } }
}
