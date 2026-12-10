import { describe, expect, it } from 'vitest';
import { assertTestDatabase, parseDatabaseName } from './db.js';

describe('test database safeguards', () => {
  it('parses the database name from DATABASE_URL path', () => {
    expect(
      parseDatabaseName(
        'postgresql://doculens:doculens@localhost:5432/doculens_test?schema=public',
      ),
    ).toBe('doculens_test');

    expect(
      parseDatabaseName('postgresql://doculens:doculens@localhost:5432/doculens?schema=public'),
    ).toBe('doculens');
  });

  it('does not treat a query-string mention of doculens_test as the database name', () => {
    expect(
      parseDatabaseName(
        'postgresql://doculens:doculens@localhost:5432/doculens?x=doculens_test',
      ),
    ).toBe('doculens');
  });

  it('allows the configured test database under NODE_ENV=test', () => {
    expect(() => assertTestDatabase()).not.toThrow();
  });
});
