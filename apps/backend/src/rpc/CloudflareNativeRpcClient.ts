import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMessage from "effect/rpc/RpcMessage";
import * as Schema from "effect/Schema";

export type CloudflareNativeRpcStubCall = (
  request: RpcMessage.RequestEncoded,
) => Effect.Effect<ReadonlyArray<RpcMessage.FromServerEncoded>, RpcClientError.RpcClientError>;

// The cause names the request by id and tag only. Its payload and headers may hold credentials, such as the
// account write key, so they never reach an error that a caller could log.
const protocolDefect = (message: string, request: RpcMessage.RequestEncoded) =>
  RpcClientError.RpcClientError.make({
    reason: RpcClientError.RpcClientDefect.make({ message, cause: { id: request.id, tag: request.tag } }),
  });

export const makeCloudflareNativeRpcClient = Effect.fnUntraced(function* <Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  invokeStub: CloudflareNativeRpcStubCall,
) {
  const protocol = yield* RpcClient.Protocol.make((writeResponse) => {
    const sendRequest = Effect.fnUntraced(function* (clientId: number, request: RpcMessage.RequestEncoded) {
      const stubResponses = yield* invokeStub(request);
      const responseMessages = Array.map(stubResponses, (response) => scopeToRequest(response, request));

      if (Array.some(responseMessages, (response) => reachesOtherRequests(response, request))) {
        return yield* protocolDefect("Native RPC response reached other requests", request);
      }

      for (const response of responseMessages) {
        yield* writeResponse(clientId, response);
      }

      return yield* Array.some(responseMessages, RpcMessage.isTerminalResponse)
        ? Effect.void
        : Effect.fail(
            protocolDefect(
              responseMessages.length === 0
                ? "Received no native RPC response"
                : "Native RPC response ended before the request completed",
              request,
            ),
          );
    });

    return Effect.succeed({
      send: (clientId: number, message: RpcMessage.FromClientEncoded) =>
        Predicate.isTagged(message, "Request") ? sendRequest(clientId, message) : Effect.void,
      supportsAck: false,
      supportsTransferables: false,
      codecFor: Schema.toCodecJson,
    });
  });

  return yield* RpcClient.make(group).pipe(Effect.provideService(RpcClient.Protocol, protocol));
});

// A server `Defect` fails every request on the receiving client. One native
// call answers one request, so its defect ends only that request.
const scopeToRequest = (
  response: RpcMessage.FromServerEncoded,
  request: RpcMessage.RequestEncoded,
): RpcMessage.FromServerEncoded =>
  Predicate.isTagged(response, "Defect")
    ? RpcMessage.ResponseExitDieEncoded({ requestId: RpcMessage.RequestId(request.id), encodedDefect: response.defect })
    : response;

// A `ClientProtocolError` fails every pending request on the receiving client.
const reachesOtherRequests = (response: RpcMessage.FromServerEncoded, request: RpcMessage.RequestEncoded) =>
  Predicate.isTagged(response, "ClientProtocolError") ||
  ((Predicate.isTagged(response, "Exit") || Predicate.isTagged(response, "Chunk")) &&
    response.requestId !== request.id);
