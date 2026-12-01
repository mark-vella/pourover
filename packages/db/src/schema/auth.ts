import { inArray } from "drizzle-orm";
import { createInsertSchema, createSelectSchema, createUpdateSchema } from "drizzle-orm/effect-schema";
import { boolean, check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { AccountStatus } from "@pourover/auth/Identity";

const now = () => DateTime.toDateUtc(DateTime.nowUnsafe());

export const user = pgTable(
  "user",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    role: text(),
    banned: boolean().default(false),
    banReason: text(),
    banExpires: timestamp(),
    status: text({ enum: AccountStatus.literals }).notNull().default("created"),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp().notNull().defaultNow().$onUpdate(now),
  },
  (table) => [check("user_status_check", inArray(table.status, AccountStatus.literals))],
);

export const session = pgTable(
  "session",
  {
    id: text().primaryKey(),
    expiresAt: timestamp().notNull(),
    token: text().notNull().unique(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp().notNull().defaultNow().$onUpdate(now),
    ipAddress: text(),
    userAgent: text(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    impersonatedBy: text(),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text().primaryKey(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp(),
    refreshTokenExpiresAt: timestamp(),
    scope: text(),
    password: text(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp().notNull().defaultNow().$onUpdate(now),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp().notNull().defaultNow().$onUpdate(now),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

const utc = () => Schema.DateTimeUtcFromDate;

const optionalUtc = Schema.DateTimeUtcFromDate.pipe(Schema.UndefinedOr, Schema.optional);

const optionalNullableUtc = Schema.DateTimeUtcFromDate.pipe(Schema.NullOr, Schema.UndefinedOr, Schema.optional);

const userTimestamps = { banExpires: utc, createdAt: utc, updatedAt: utc };

// @public -- part of `@pourover/db/schema`.
export const UserSelectSchema = createSelectSchema(user, userTimestamps);

// @public -- part of `@pourover/db/schema`.
export const UserInsertSchema = createInsertSchema(user, {
  banExpires: optionalNullableUtc,
  createdAt: optionalUtc,
  updatedAt: optionalUtc,
});

// @public -- part of `@pourover/db/schema`.
export const UserUpdateSchema = createUpdateSchema(user, userTimestamps);

const sessionTimestamps = { expiresAt: utc, createdAt: utc, updatedAt: utc };

// @public -- part of `@pourover/db/schema`.
export const SessionSelectSchema = createSelectSchema(session, sessionTimestamps);

// @public -- part of `@pourover/db/schema`.
export const SessionInsertSchema = createInsertSchema(session, {
  expiresAt: utc,
  createdAt: optionalUtc,
  updatedAt: optionalUtc,
});

// @public -- part of `@pourover/db/schema`.
export const SessionUpdateSchema = createUpdateSchema(session, sessionTimestamps);

const accountTimestamps = {
  accessTokenExpiresAt: utc,
  refreshTokenExpiresAt: utc,
  createdAt: utc,
  updatedAt: utc,
};

// @public -- part of `@pourover/db/schema`.
export const AccountSelectSchema = createSelectSchema(account, accountTimestamps);

// @public -- part of `@pourover/db/schema`.
export const AccountInsertSchema = createInsertSchema(account, {
  accessTokenExpiresAt: optionalNullableUtc,
  refreshTokenExpiresAt: optionalNullableUtc,
  createdAt: optionalUtc,
  updatedAt: optionalUtc,
});

// @public -- part of `@pourover/db/schema`.
export const AccountUpdateSchema = createUpdateSchema(account, accountTimestamps);

const verificationTimestamps = { expiresAt: utc, createdAt: utc, updatedAt: utc };

// @public -- part of `@pourover/db/schema`.
export const VerificationSelectSchema = createSelectSchema(verification, verificationTimestamps);

// @public -- part of `@pourover/db/schema`.
export const VerificationInsertSchema = createInsertSchema(verification, {
  expiresAt: utc,
  createdAt: optionalUtc,
  updatedAt: optionalUtc,
});

// @public -- part of `@pourover/db/schema`.
export const VerificationUpdateSchema = createUpdateSchema(verification, verificationTimestamps);
