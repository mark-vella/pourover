import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMessage from "effect/rpc/RpcMessage";
import * as RpcServer from "effect/rpc/RpcServer";
import * as Schema from "effect/Schema";

export type CloudflareNativeRpcHandler = (
  request: RpcMessage.RequestEncoded,
) => Effect.Effect<ReadonlyArray<RpcMessage.FromServerEncoded>>;

// Each invocation has its own server, so this protocol ID only needs to be local.
const SINGLE_CALL_CLIENT_ID = 0;

// workerd pins each fiber's async context and Alchemy's per-event tracer to the
// request that created them, and drops a finished request's pending tasks, so
// every call builds its own server, queues and fibers.
export const makeCloudflareNativeRpcHandler = Effect.fnUntraced(function* <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
) {
  const handlers = yield* Effect.context<Rpc.ToHandler<Rpcs> | Rpc.Middleware<Rpcs> | Rpc.ServicesServer<Rpcs>>();

  const handleRequest: CloudflareNativeRpcHandler = Effect.fnUntraced(function* (request: RpcMessage.RequestEncoded) {
    const responseMessages = yield* Queue.unbounded<RpcMessage.FromServerEncoded, Cause.Done>();
    const disconnects = yield* Queue.unbounded<number>();

    const requestWriter =
      yield* Deferred.make<(clientId: number, message: RpcMessage.FromClientEncoded) => Effect.Effect<void>>();

    const protocol = yield* RpcServer.Protocol.make((write) =>
      Deferred.succeed(requestWriter, write).pipe(
        Effect.as({
          disconnects,
          send: (_clientId, response) => Effect.asVoid(Queue.offer(responseMessages, response)),
          end: () => Effect.asVoid(Queue.end(responseMessages)),
          clientIds: Effect.succeed(new Set([SINGLE_CALL_CLIENT_ID])),
          initialMessage: Effect.succeedNone,
          supportsAck: false,
          supportsTransferables: false,
          supportsSpanPropagation: true,
          supportsNotifications: false,
          codecFor: Schema.toCodecJson,
        }),
      ),
    );

    const writeRequest = yield* Deferred.await(requestWriter);

    yield* RpcServer.make(group).pipe(
      Effect.provideService(RpcServer.Protocol, protocol),
      Effect.updateContext((current: Context.Context<never>) => Context.merge(handlers, current)),
      Effect.forkScoped({ startImmediately: true }),
    );

    yield* writeRequest(SINGLE_CALL_CLIENT_ID, request);
    yield* writeRequest(SINGLE_CALL_CLIENT_ID, RpcMessage.constEof);

    return yield* Queue.collect(responseMessages);
  }, Effect.scoped);

  return handleRequest;
});
