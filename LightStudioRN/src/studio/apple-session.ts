export type AppleAccount = { user: { userId: string; displayName?: string }; workspaceId: string };
type Credential = AppleAccount & { token: string; expiresAt: string };
type Dependencies = {
  url: string; allowLocalHttp?: boolean; http?: typeof fetch;
  vault: { read(): Promise<string | null>; write(value: string): Promise<void>; clear(): Promise<void> };
  identity(nonce: string, state: string): Promise<{ identityToken: string | null; state: string | null }>;
};
export class AppleSessionError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
export function createAppleSession(deps: Dependencies) {
  const url = new URL(deps.url);
  const local = /^(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    !(url.protocol === 'https:' || (deps.allowLocalHttp && local && url.protocol === 'http:')))
    throw new AppleSessionError('CONFIG', 'API 地址必须是 HTTPS；开发时允许局域网 HTTP。');
  let credential: Credential | null = null;
  let epoch = 0;
  let busy = false;
  let writes: Promise<unknown> = Promise.resolve();
  const persist = (work: () => Promise<void>) => {
    const next = writes.then(work, work); writes = next.catch(() => {}); return next;
  };
  const account = (c: Credential): AppleAccount => ({ user: { ...c.user }, workspaceId: c.workspaceId });
  function validate(c: Credential) {
    if (!c || typeof c.user?.userId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(c.user.userId) ||
      c.workspaceId !== 'account-' + c.user.userId || !/^[A-Za-z0-9_-]{43}$/.test(c.token) ||
      !Number.isFinite(Date.parse(c.expiresAt)) || Date.parse(c.expiresAt) <= Date.now())
      throw new AppleSessionError('UNAUTHENTICATED', '登录信息无效或已过期，请重新登录。');
  }
  async function request(path: string, method = 'GET', body?: unknown, token?: string) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await (deps.http ?? fetch)(url.origin + path, {
        method, signal: controller.signal, redirect: 'error',
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) throw new AppleSessionError(response.status === 401 ? 'UNAUTHENTICATED' : 'HTTP_ERROR',
        response.status === 401 ? '登录验证失败或会话已失效，请重新登录。' : '登录服务请求失败，请稍后重试。');
      return await response.json();
    } catch (e) {
      if (e instanceof AppleSessionError) throw e;
      throw new AppleSessionError('NETWORK', '无法连接登录服务，请检查网络和服务器地址。');
    } finally { clearTimeout(timer); }
  }
  const revoke = (c: Credential) => request('/v1/session', 'DELETE', undefined, c.token).catch(() => {});
  function current(e: number) {
    if (e !== epoch) throw new AppleSessionError('CANCELLED', '登录已取消。');
  }
  return {
    async signIn(): Promise<AppleAccount> {
      if (busy) throw new AppleSessionError('BUSY', '登录正在进行。');
      busy = true; const e = ++epoch;
      let issued: Credential | null = null;
      try {
        const challenge = await request('/v1/auth/challenge', 'POST');
        current(e);
        if (typeof challenge.nonce !== 'string' || typeof challenge.challengeId !== 'string')
          throw new AppleSessionError('PROTOCOL', '登录服务响应不正确。');
        const identity = await deps.identity(challenge.nonce, challenge.challengeId);
        current(e);
        if (!identity.identityToken || identity.state !== challenge.challengeId)
          throw new AppleSessionError('PROTOCOL', 'Apple 登录返回信息不匹配。');
        issued = await request('/v1/auth/apple', 'POST', { challengeId: challenge.challengeId, identityToken: identity.identityToken });
        validate(issued!); current(e);
        await persist(async () => { current(e); await deps.vault.write(JSON.stringify(issued)); });
        current(e); credential = issued;
        return account(issued!);
      } catch (error) {
        if (issued) void revoke(issued);
        throw error;
      } finally { busy = false; }
    },
    async restore(): Promise<AppleAccount | null> {
      const e = ++epoch;
      const raw = await deps.vault.read(); current(e);
      if (!raw) return null;
      let saved: Credential;
      try { saved = JSON.parse(raw); validate(saved); }
      catch { await persist(() => deps.vault.clear()); return null; }
      try {
        const verified = await request('/v1/me', 'GET', undefined, saved.token); current(e);
        if (verified.user?.userId !== saved.user.userId || verified.workspaceId !== saved.workspaceId)
          throw new AppleSessionError('UNAUTHENTICATED', '账号信息不匹配，请重新登录。');
        credential = saved; return account(saved);
      } catch (error) {
        current(e);
        if (error instanceof AppleSessionError && error.code === 'UNAUTHENTICATED') {
          await persist(() => deps.vault.clear()); return null;
        }
        throw error; // Preserve secure credentials on a temporary network failure.
      }
    },
    async signOut() {
      ++epoch; const old = credential; credential = null;
      if (old) void revoke(old);
      await persist(() => deps.vault.clear());
    },
  };
}
