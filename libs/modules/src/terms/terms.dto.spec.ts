import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateTermDto } from './terms.dto';

const input = (content: string) => ({
  type: 'terms_of_service',
  version: 'v'.repeat(50),
  publish: false,
  content,
});
const invalidFields = (content: string) =>
  validateSync(plainToInstance(CreateTermDto, input(content))).map((error) => error.property);

describe('CreateTermDto blank content', () => {
  it.each(['', '   ', '\n\t'])('rejects %j', (content) => {
    expect(invalidFields(content)).toEqual(['content']);
  });
});

describe('CreateTermDto content byte limit', () => {
  it.each([
    { kind: 'ASCII', content: 'x'.repeat(1_000_000) },
    { kind: 'multibyte', content: '\u1ec7'.repeat(333_333) + 'x' },
    { kind: 'escaped', content: 'xx' + '\n'.repeat(499_999) },
  ])(
    'accepts $kind content at the encoded byte limit and fits the default HTTP limit',
    ({ content }) => {
      expect(Buffer.byteLength(JSON.stringify(content), 'utf8') - 2).toBe(1_000_000);
      expect(Buffer.byteLength(JSON.stringify(input(content)), 'utf8')).toBeLessThan(1_048_576);
      expect(invalidFields(content)).toEqual([]);
      expect(invalidFields(`${content}x`)).toEqual(['content']);
    },
  );
});
