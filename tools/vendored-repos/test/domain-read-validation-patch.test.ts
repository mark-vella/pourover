import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";
import * as InMemory from "@alchemy.run/domain/InMemory";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { ambiguity, ambiguousAnchors } from "./support/ambiguousAnchors.ts";

const review =
  "The vendored Domain Api or Watch module no longer reads a view or stream key the way the read-validation hunks " +
  "in patches/@alchemy.run__domain@2.0.0-beta.86.patch assume, so upstream may now judge a key before an `events` " +
  "read's history, as `list` does. Read the vendored `events` handlers in Api.ts and `markCaughtUp` in Watch.ts. If " +
  "upstream judges the key itself, remove those hunks and run `pnpm --filter @pourover/vendored-repos test`, " +
  "`pnpm --filter @pourover/onboarding exec vitest run test/ClientProgress.test.ts` and " +
  '`pnpm --filter @pourover/infra exec vitest run test/local/case-erasure-ledger.test.ts -t "live events"`. ' +
  "Remove them only if each foreign `events` read still fails with its rejection. Otherwise re-derive the hunks " +
  "from the new source.";

const unjudgedApiHistory = [
  "            latest(id).pipe(\n              Effect.map((last) =>\n                withCaughtUp(",
  "            viewStore.read(id).pipe(\n              Effect.map((snapshot) =>\n                withCaughtUp(",
  'const caughtUpAt = (seq: number): Read.CaughtUp => ({ _tag: "CaughtUp", cursor: seq });',
];

const unjudgedLiveHistory = [
  "const markCaughtUp = (subscription: Subscription, items: ReadonlyArray<Item>, cursor: number) =>",
  "      const marked = markCaughtUp(subscription, items, cursor);\n      return yield* encode(\n        validatorOf(view.viewName),",
  "      const marked = markCaughtUp(subscription, items, cursor);\n      return yield* encode(\n        validatorOf(stream.streamName),",
];

const NoteId = Schema.String.pipe(Schema.brand("NoteId"));

class Written extends Domain.Event("Written", { text: Schema.String }) {}

class Write extends Domain.Command("Write", {
  target: NoteId,
  input: { text: Schema.String },
  events: [Written],
}) {}

class Note extends Domain.Aggregate("Note", {
  id: NoteId,
  state: Schema.Struct({ text: Schema.String }),
  initial: { text: "" },
  commands: [Write],
  decide: { Write: (_, command) => [Written.make({ text: command.text })] },
  evolve: { Written: (_, event) => ({ text: event.text }) },
}) {}

class Sealed extends Schema.TaggedError<Sealed, { readonly brand: unique symbol }>()("Sealed", {}) {}

class NoteText extends Domain.View("NoteText", {
  from: [Note],
  key: Note,
  rejects: [Sealed],
  state: Schema.Struct({ text: Schema.String }),
  initial: { text: "" },
  events: [],
  evolve: { Written: (_, event) => ({ text: event.text }) },
}) {}

class CardWritten extends Domain.Event("CardWritten", { text: Schema.String }) {}

class NoteCard extends Domain.Stream("NoteCard", {
  key: Note,
  entries: [CardWritten],
  rejects: [Sealed],
}) {}

class NoteCards extends Domain.Projection("NoteCards", {
  from: [Note],
  key: Note,
  on: [Written],
  writes: [NoteCard],
}) {}

const refuseSealed = Effect.succeed((request: { readonly key: { readonly id: string } }) =>
  request.key.id === "sealed" ? Effect.fail(Sealed.make({})) : Effect.void,
);

class Notes extends Domain.Model("Notes", {
  aggregates: [Note],
  views: [NoteText],
  projections: [NoteCards],
  streams: [NoteCard],
}) {}

class NotesApi extends Domain.Api("NotesApi", {
  model: Notes,
  commands: ["Write"],
  views: ["NoteText"],
  streams: ["NoteCard"],
  queries: [],
}) {}

const NotesLive = Notes.layer(
  Layer.mergeAll(
    NoteText.toLayer(refuseSealed),
    NoteCard.toLayer(refuseSealed),
    NoteCards.toLayer(
      Effect.gen(function* () {
        const cards = yield* NoteCard;

        return Effect.fn(function* (batch) {
          for (const input of batch) {
            if (input.source.id !== "sealed") {
              yield* cards.append(input, CardWritten.make({ text: input.event.text }));
            }
          }
        });
      }),
    ),
  ),
);

const settle = (control: InMemory.Control) =>
  control.drain.pipe(
    Effect.andThen(Effect.yieldNow),
    Effect.andThen(control.idle),
    Effect.repeat({ until: (idle) => idle, times: 200 }),
  );

describe("@alchemy.run/domain read-validation patch", () => {
  it.effect("refuses a view's and a stream's events read of a key whose validate refuses, with nothing to judge", () =>
    Effect.gen(function* () {
      const platform = InMemory.make({ manual: true });
      const hosted = yield* Layer.build(NotesLive.pipe(Layer.provide(platform.layer)));
      const api = yield* Effect.provideContext(NotesApi.clientInProcess, hosted);
      const sealed = NoteId.make("sealed");

      yield* api.Write(sealed, { text: "kept from readers" });
      yield* settle(platform.control);

      const firstOf = <A, E>(events: Stream.Stream<A, E>) =>
        events.pipe(Stream.take(1), Stream.runCollect, Effect.flip);

      const viewEvents = yield* firstOf(api.NoteText.events(sealed));
      const streamEvents = yield* firstOf(api.NoteCard.events(sealed));
      const viewList = yield* api.NoteText.list(sealed).pipe(Effect.flip);
      const streamList = yield* api.NoteCard.list(sealed).pipe(Effect.flip);

      expect([viewEvents, streamEvents, viewList, streamList]).toStrictEqual([
        Sealed.make({}),
        Sealed.make({}),
        Sealed.make({}),
        Sealed.make({}),
      ]);
    }),
  );

  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect("is still needed: the vendored events reads judge only the entries they send", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../repos/alchemy/packages/domain/src/", import.meta.url));

        const api = yield* fs.readFileString(path.join(root, "Api.ts"));
        const watch = yield* fs.readFileString(path.join(root, "Watch.ts"));

        expect(
          { api: ambiguousAnchors(api, unjudgedApiHistory), watch: ambiguousAnchors(watch, unjudgedLiveHistory) },
          ambiguity,
        ).toStrictEqual({ api: [], watch: [] });

        const missing = [
          ...Array.filter(unjudgedApiHistory, (snippet) => !String.includes(snippet)(api)),
          ...Array.filter(unjudgedLiveHistory, (snippet) => !String.includes(snippet)(watch)),
        ];

        expect(missing, review).toStrictEqual([]);
      }),
    );
  });
});
