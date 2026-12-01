import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";

import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { UserId } from "@pourover/onboarding/UserId";

const aggregateStatePath = /^\/aggregate-state\/(.+)$/u;

const encodeState = HttpServerResponse.schemaJson(ClientOnboardingState);

export const aggregateStateRoute = Effect.gen(function* () {
  const onboardings = yield* ClientOnboarding;

  return (pathname: string) =>
    Option.match(Option.fromNullishOr(aggregateStatePath.exec(pathname)?.[1]), {
      onNone: () => Effect.succeedNone,
      onSome: (userId) => onboardings.get(UserId.make(userId)).pipe(Effect.flatMap(encodeState), Effect.asSome),
    });
});

export const aggregateStateOf = (url: string, userId: string) =>
  HttpClient.get(`${url}/aggregate-state/${userId}`).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(ClientOnboardingState)),
  );
