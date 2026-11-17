export type LiveEditorIntent = {kind:'back'} | {kind:'history'; revisionId:string};
export type LiveEditorChoice = 'save' | 'discard' | 'continue';
export type LiveEditorTransitionResult = 'confirm' | 'complete' | 'continue' | 'blocked';

/** The dirty check must run after native gestures and final slider drafts settle. */
export async function runLiveEditorTransition({intent, choice, prepare, hasChanges, save, execute}: {
  intent:LiveEditorIntent;
  choice?:LiveEditorChoice;
  prepare():Promise<void>;
  hasChanges():boolean;
  save():Promise<string | null>;
  execute(intent:LiveEditorIntent):Promise<void>;
}):Promise<LiveEditorTransitionResult> {
  if (choice === 'continue') return 'continue';
  if (choice !== 'discard') {
    try {
      await prepare();
    } catch (error) {
      // A failed camera session must still offer an explicit way to leave it.
      if (!choice) return 'confirm';
      throw error;
    }
  }
  if (!choice && hasChanges()) return 'confirm';
  if (choice === 'save' && !(await save())) return 'blocked';
  await execute(intent);
  return 'complete';
}

/** Only the explicitly fresh camera entry can remove an abandoned, never-saved project. */
export async function removeFreshLiveDraft(options: {
  fresh:boolean;
  read():Promise<{headRevisionId?:string; sourceAssetId?:string}>;
  hasRevisions():Promise<boolean>;
  remove():Promise<void>;
}):Promise<void> {
  if (!options.fresh) return;
  const project = await options.read();
  if (project.headRevisionId || project.sourceAssetId || await options.hasRevisions()) return;
  await options.remove();
}

/** Every save entry point uses the same persisted name before a transition or export. */
export async function persistLiveEditorDraft(options: {
  name:string;
  projectName:string;
  capture():Promise<string | null>;
  rename(name:string):Promise<void>;
}):Promise<string | null> {
  const name = options.name.trim();
  if (!name) throw new Error('请输入项目名称');
  const revision = await options.capture();
  if (!revision) return null;
  if (name !== options.projectName) await options.rename(name);
  return revision;
}
