export interface UserDTO { id: string; displayName: string; avatarAssetId?: string }
export interface AuthSessionDTO { user: UserDTO; expiresAt: string }
export interface AuthService {
  currentSession(): Promise<AuthSessionDTO | null>;
  signIn(provider: 'apple'): Promise<AuthSessionDTO>;
  signOut(): Promise<void>;
  subscribe(listener: (session: AuthSessionDTO | null) => void): () => void;
}
