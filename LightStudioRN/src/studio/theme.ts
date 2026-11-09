export const colors = {
  paper: '#F4F5EF',
  white: '#FFFFFF',
  ink: '#202A24',
  gold: '#DDFB73',
  muted: '#8B958D',
  line: '#E3E8DE',
  editor: '#171C1A',
  editorCard: '#26302B',
  success: '#42745A',
  danger: '#B54B46',
} as const;

export const scenePalettes: Record<string, [string, string]> = {
  soft: ['#D9C6A8', '#7E8279'],
  warm: ['#D3A06A', '#4D4945'],
  night: ['#574C53', '#18232B'],
  cool: ['#83AEB1', '#263D47'],
  green: ['#A1B796', '#355348'],
  coral: ['#C47A71', '#4D454C'],
};
