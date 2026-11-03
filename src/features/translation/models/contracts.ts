export type Locale = 'zh-CN' | 'en';
export interface TranslationCatalogDTO { locale: Locale; revision: string; messages: Readonly<Record<string, string>> }
export interface TranslationService {
  load(locale: Locale): Promise<TranslationCatalogDTO>;
  translate(key: string, arguments_?: Readonly<Record<string, string | number>>): string;
}
