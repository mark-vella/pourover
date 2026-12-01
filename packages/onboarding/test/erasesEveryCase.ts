import * as Effect from "effect/Effect";

import { CaseErasureResult, CaseStore } from "../src/Client/CaseStore.external.ts";

const counts = { events: 0, receipts: 0, outbox: 0, scheduled: 0, inbox: 0 };

const erased = () => Effect.succeed(CaseErasureResult.cases.Erased.make({ counts }));

export const erasesEveryCase = CaseStore.toLayer(
  Effect.succeed({ erase: erased, eraseDeletion: erased, eraseChurn: erased }),
);
