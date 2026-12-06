const { pgTable, serial, text } = require('drizzle-orm/pg-core');

exports.items = pgTable('items', { id: serial('id').primaryKey(), name: text('name').notNull() });
