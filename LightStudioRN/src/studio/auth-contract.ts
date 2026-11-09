/** The UI uses previewEmailAuth now. Implement AuthBackendGateway when the team API is ready. */
export type EmailCredentials = { email: string; password: string };
export type RegistrationInput = EmailCredentials & { displayName: string };

export type AccountIdentity = {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  providers: ('email' | 'google')[];
};

export type AccountSession = {
  user: AccountIdentity;
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
};

export type RegistrationResult =
  | { status: 'verificationRequired'; email: string }
  | { status: 'signedIn'; session: AccountSession };

export type AuthFailureCode =
  | 'INVALID_CREDENTIALS' | 'EMAIL_IN_USE' | 'EMAIL_UNVERIFIED'
  | 'WEAK_PASSWORD' | 'RATE_LIMITED' | 'NETWORK_ERROR'
  | 'SESSION_EXPIRED' | 'PROVIDER_ALREADY_LINKED' | 'UNKNOWN';

export class AuthGatewayError extends Error {
  constructor(public readonly code: AuthFailureCode) { super(code); }
}

const errorCopy: Record<AuthFailureCode, string> = {
  INVALID_CREDENTIALS: '邮箱或密码不正确',
  EMAIL_IN_USE: '这个邮箱已注册，请直接登录',
  EMAIL_UNVERIFIED: '请先完成邮箱验证',
  WEAK_PASSWORD: '密码不符合要求，请换一个更安全的密码',
  RATE_LIMITED: '尝试次数过多，请稍后再试',
  NETWORK_ERROR: '网络连接失败，请检查网络后重试',
  SESSION_EXPIRED: '登录已过期，请重新登录',
  PROVIDER_ALREADY_LINKED: '这个 Google 账号已关联其他账号',
  UNKNOWN: '操作失败，请稍后重试',
};

export function authErrorMessage(error: unknown): string {
  return error instanceof AuthGatewayError ? errorCopy[error.code] : errorCopy.UNKNOWN;
}

export interface AuthBackendGateway {
  signInEmail(input: EmailCredentials): Promise<AccountSession>;
  registerEmail(input: RegistrationInput): Promise<RegistrationResult>;
  verifyEmail(code: string): Promise<AccountSession>;
  resendVerification(email: string): Promise<void>;
  requestPasswordReset(email: string): Promise<void>;
  resetPassword(code: string, newPassword: string): Promise<void>;
  exchangeGoogleIdToken(idToken: string): Promise<AccountSession>;
  linkGoogleIdToken(idToken: string, accessToken: string): Promise<AccountSession>;
  refreshSession(refreshToken: string): Promise<AccountSession>;
  signOut(refreshToken: string): Promise<void>;
  deleteAccount(accessToken: string): Promise<void>;
}

// This adapter is only for demonstrating the form. It never verifies credentials or stores a password.
export const previewEmailAuth = {
  async signIn(input: EmailCredentials): Promise<string> {
    return input.email.trim().toLowerCase().split('@')[0];
  },
  async register(input: RegistrationInput): Promise<string> {
    return input.displayName.trim();
  },
};
