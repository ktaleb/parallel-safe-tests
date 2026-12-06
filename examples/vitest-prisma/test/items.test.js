import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, expect, test } from 'vitest';

const db = new PrismaClient();
beforeEach(() => db.$executeRaw`TRUNCATE "Item"`);
afterAll(() => db.$disconnect());

test('sees only its own rows', async () => {
  await db.item.createMany({ data: [{ name: 'a' }, { name: 'b' }] });
  expect(await db.item.count()).toBe(2);
});
