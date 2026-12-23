import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { ConfirmUploadDto } from './confirm-upload.dto';

const accepts = (key: string) =>
  validateSync(plainToInstance(ConfirmUploadDto, { key })).length === 0;

describe('keys that confirm accepts', () => {
  it('accepts a key that presign issues and refuses a name no driver can hold', () => {
    const issued =
      'uploads/019dd1a5-9235-70db-8d57-54ef901d8185/019dd1a5-9235-70db-8d57-540800000001/019dd1a5-9235-70db-8d57-540800000002.png';
    expect(accepts(issued)).toBe(true);
    expect(accepts('uploads/u1/o1/_x.png')).toBe(false);
  });
});
