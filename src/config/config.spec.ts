import { describe, expect, it } from 'vitest';

import { parseAllowedCors } from './app.config.js';

describe('config helpers', () => {
  it('normalizes trailing slashes and whitespace in ALLOWED_CORS', () => {
    expect(parseAllowedCors(' https://app.example.com/ , http://localhost:3000/// , ')).toEqual([
      'https://app.example.com',
      'http://localhost:3000',
    ]);
  });
});
