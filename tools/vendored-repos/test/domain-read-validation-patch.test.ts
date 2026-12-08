import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as Domain from "@alchemy.run/domain";
import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

// Pourover patched Api.ts and Watch.ts through beta.87 so that an `events` read judged the key's current state before
// its history: upstream judged only the entries it sent, so a View that emits none, as `ClientProgress` does, let any
// reader follow any key. beta.88 judges the end of a history it sends nothing of (`withCaughtUp` in Api.ts and
// `markCaughtUp` in Watch.ts, alchemy-run/alchemy#3060), so the hunks retired. This case runs on that unpatched code
// and fails if a refused key's `events` read is ever let through again.

const NoteId = Schema.String.pipe(Schema.brand("NoteId"));

class Written extends Domain.Event("Written", { text: Schema.String }) {}

class Write extends Domain.Command("Write", {
  input: { noteId: NoteId, text: Schema.String },
  events: [Written],
}) {}

class Note extends Domain.Aggregate("Note", {
  id: NoteId,
  state: Schema.Struct({ text: Schema.String }),
  initial: { text: "" },
  commands: [Write],
  keyOf: (command) => command.noteId,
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

describe("@alchemy.run/domain read validation", () => {
  it.effect("refuses a view's and a stream's events read of a key whose validate refuses, with nothing to judge", () =>
    Effect.gen(function* () {
      const platform = InMemory.make({ manual: true });
      const hosted = yield* Layer.build(NotesLive.pipe(Layer.provide(platform.layer)));
      const api = yield* Effect.provideContext(NotesApi.clientInProcess, hosted);
      const sealed = NoteId.make("sealed");

      yield* api.Write({ noteId: sealed, text: "kept from readers" });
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
});
