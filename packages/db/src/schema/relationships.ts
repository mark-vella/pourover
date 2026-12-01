import { defineRelations } from "drizzle-orm/relations";

import { account, session, user, verification } from "./auth.ts";

export * from "./auth.ts";

export const relations = defineRelations({ user, session, account, verification }, (r) => ({
  user: {
    sessions: r.many.session({ from: r.user.id, to: r.session.userId }),
    accounts: r.many.account({ from: r.user.id, to: r.account.userId }),
  },
  session: {
    user: r.one.user({ from: r.session.userId, to: r.user.id, optional: false }),
  },
  account: {
    user: r.one.user({ from: r.account.userId, to: r.user.id, optional: false }),
  },
}));
