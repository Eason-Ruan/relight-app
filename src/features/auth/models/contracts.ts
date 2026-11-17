export interface UserDTO { userId: string; displayName?: string }
/** Credentials stay in secure storage/transport adapters, outside view state. */
export type AuthSessionDTO =
  | { state: 'restoring'; workspaceId?: string }
  | { state: 'signedOut'; workspaceId: string }
  | { state: 'signedIn'; workspaceId: string; user: UserDTO; email?: string; deleteAfter?: string };
export interface AuthService {
  restoreSession(): Promise<AuthSessionDTO>;
  signIn(input: { provider: 'apple' }): Promise<AuthSessionDTO>;
  signOut(): Promise<void>;
  observeSession(listener: (session: AuthSessionDTO) => void): () => void;
}
