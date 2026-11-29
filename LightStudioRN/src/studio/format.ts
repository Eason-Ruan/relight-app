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

const localeTags = { en: 'en-US', 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW' } as const;

/** 项目卡片上显示的精确保存时间，例如 2026/11/18 21:03。 */
export function formatDateTime(iso: string, locale: 'en' | 'zh-Hans' | 'zh-Hant'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(localeTags[locale], {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(date);
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}
