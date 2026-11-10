import { describe, expect, it } from 'vitest';
import { runBusinessExample } from './runExample';

describe('Milestone I independently callable business example', () => {
  it('runs the documented happy path, head conflict, restore plan and missing reference', async () => {
    const lines: string[] = [];
    await runBusinessExample(line => { lines.push(line); console.log(line); });
    expect(lines.some(line => line.includes('HEAD_CONFLICT'))).toBe(true);
    expect(lines.some(line => line.includes('missingReference'))).toBe(true);
    expect(lines.at(-1)).toContain('Milestone II');
  });
});
