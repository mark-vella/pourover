import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as String from "effect/String";

import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import {
  type Records,
  Residue,
  UserRecords,
  type WorldName,
  deliverToVersionZero,
  eraseVersionZero,
  freshRecords,
  recordsOf,
  residue,
  retry,
  world,
} from "@pourover/backend/test/scenarios/retention/RetentionWorld";
import { CaseErasureResult } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

import { aggregateStateRoute } from "../../local/onboardingState.ts";

const encodeRecords = HttpServerResponse.schemaJson(UserRecords);

const encodeResidue = HttpServerResponse.schemaJson(Residue);

const encodeErasure = HttpServerResponse.schemaJson(CaseErasureResult);

/**
 * The full driver's routes over one world's services: a route for each driver operation that the runtime, not the
 * client, answers, and the Api on every path they do not name. The fixture Worker serves them on local workerd, and
 * `apps/infra/test/node/scenario-drivers.test.ts` serves them in process to hold the full driver to them.
 */
export const scenarioRoutes = Effect.fnUntraced(function* (records: Records) {
  const api = yield* ClientOnboardingApi;
  const aggregateState = yield* aggregateStateRoute;

  const services = yield* Effect.context<
    | Effect.Services<ReturnType<typeof retry>>
    | Effect.Services<ReturnType<typeof residue>>
    | Effect.Services<ReturnType<typeof eraseVersionZero>>
  >();

  const fetch = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname } = new URL(request.url, "http://localhost");
    const served = yield* aggregateState(pathname);

    if (Option.isSome(served)) {
      return served.value;
    }

    const [, action, userId = "", through = "0"] = String.split("/")(pathname);

    switch (action) {
      case "records":
        return yield* encodeRecords(recordsOf(records, userId));

      case "release":
        records.released.add(userId);

        return yield* HttpServerResponse.json({ released: userId });

      case "retry": {
        const answer = yield* retry({ userId }).pipe(Effect.provideContext(services));

        return yield* HttpServerResponse.json({ answer });
      }

      case "residue": {
        const purged = yield* residue({ userId, through: Number(through) }).pipe(Effect.provideContext(services));

        return yield* encodeResidue(purged);
      }

      case "deliver-v0":
        yield* deliverToVersionZero(records, { userId });

        return yield* HttpServerResponse.json({ delivered: userId });

      case "erase-v0": {
        const result = yield* eraseVersionZero(records, { userId }).pipe(Effect.provideContext(services));

        return yield* encodeErasure(result);
      }

      default:
        return yield* api.fetch;
    }
  });

  return { fetch };
});

// workerd runs the Worker and its Durable Objects in one isolate locally (see local/redelivery/worker.ts), so one
// module-level record of the world serves every object and every route of one entry's bundle.
const records = freshRecords();

/** The full driver's fixture: the shared retention world on local workerd, behind {@link scenarioRoutes}. */
export const scenarioWorker = (name: WorldName) =>
  scenarioRoutes(records).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(world(records, name).pipe(Layer.provide(DomainCloudflare.layerDurableObjects()))),
  );
