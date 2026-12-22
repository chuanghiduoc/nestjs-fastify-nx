import { describe, it, expect } from 'vitest';
import { encodeCursor, decodeCursor } from './cursor-pagination';

describe('cursor-pagination helpers', () => {
  const fixedDate = new Date('2026-05-18T09:54:28.000Z');
  const fixedId = '019dd1a5-9235-70db-8d57-54ef901d8185';

  describe('encodeCursor / decodeCursor round-trip', () => {
    it('encodes and decodes back to original values', () => {
      const cursor = encodeCursor(fixedDate, fixedId);
      const decoded = decodeCursor(cursor);

      if (!decoded) throw new Error('expected cursor to decode');
      expect(decoded.createdAt.toISOString()).toBe(fixedDate.toISOString());
      expect(decoded.id).toBe(fixedId);
    });

    it.each(['0001-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z'])(
      'decodes %s, a limit of the range that PostgreSQL stores',
      (time) => {
        const decoded = decodeCursor(encodeCursor(new Date(time), fixedId));
        expect(decoded?.createdAt).toEqual(new Date(time));
      },
    );

    it('produces a base64url string (no +, /, or = characters)', () => {
      const cursor = encodeCursor(fixedDate, fixedId);
      expect(cursor).not.toMatch(/[+/=]/);
    });
  });

  describe('decodeCursor — invalid inputs return null', () => {
    it('returns null for an empty string', () => {
      expect(decodeCursor('')).toBeNull();
    });

    it('returns null for a string that lacks the Z: separator', () => {
      const nosep = Buffer.from('nodot').toString('base64url');
      expect(decodeCursor(nosep)).toBeNull();
    });

    it('returns null when the date portion is invalid', () => {
      const bad = Buffer.from('not-a-date:' + fixedId).toString('base64url');
      expect(decodeCursor(bad)).toBeNull();
    });

    it.each([
      '0000-12-31T23:59:59.999Z',
      '-000001-01-01T00:00:00.000Z',
      '+010000-01-01T00:00:00.000Z',
    ])('returns null for %s, a time that PostgreSQL cannot store', (time) => {
      expect(decodeCursor(encodeCursor(new Date(time), fixedId))).toBeNull();
    });

    it('returns null when the id portion is empty after Z: separator', () => {
      const bad = Buffer.from(fixedDate.toISOString() + ':').toString('base64url');
      expect(decodeCursor(bad)).toBeNull();
    });

    it('returns null when the id is not a UUID', () => {
      const bad = Buffer.from(`${fixedDate.toISOString()}:not-a-uuid`).toString('base64url');
      expect(decodeCursor(bad)).toBeNull();
    });

    it('returns null for permissively-decodable but non-canonical base64url', () => {
      expect(decodeCursor(`${encodeCursor(fixedDate, fixedId)}=`)).toBeNull();
    });

    it('returns null for completely garbage input', () => {
      expect(decodeCursor('!!!garbage!!!')).toBeNull();
    });
  });
});
