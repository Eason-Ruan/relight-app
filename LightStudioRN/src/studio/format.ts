/** 只用于界面展示的脱敏，不用于任何校验。 */
export function maskEmail(email: string | undefined | null): string {
  if (!email) return '';
  const at = email.indexOf('@');
  if (at <= 0) return email;
  const name = email.slice(0, at);
  const domain = email.slice(at);
  const visible = name.slice(0, Math.min(3, name.length));
  return `${visible}***${domain}`;
}
