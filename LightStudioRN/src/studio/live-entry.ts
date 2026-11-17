/** One route focus owns one attempt; a later focus cannot reactivate old async work. */
export function createLiveEntryFocus() {
  let active = true;
  return {
    running: false,
    isActive: () => active,
    cancel: () => { active = false; },
  };
}

export type LiveEntryFocus = ReturnType<typeof createLiveEntryFocus>;

/** Create only after consent, and roll back if the entry screen was left while creating. */
export async function createAuthorizedLiveProject(options: {
  granted: boolean;
  isActive(): boolean;
  create(): Promise<string | null>;
  remove(id: string): Promise<void>;
}): Promise<string | null> {
  if (!options.granted || !options.isActive()) return null;
  const id = await options.create();
  if (id && !options.isActive()) {
    await options.remove(id);
    return null;
  }
  return id;
}
