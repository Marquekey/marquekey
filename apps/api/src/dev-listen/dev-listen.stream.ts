import type { Deps, Principal } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import {
  LISTEN_END,
  type ListenInput,
  type ListenMessage,
  listenChannel,
  listenDelivery,
  openListenSession,
  pendingListenDeliveries,
  syntheticMessage,
  touchListenSession,
} from "./dev-listen.service.ts";

const QUEUED_CHUNKS = 64;

export async function openListenStream(
  deps: Deps,
  principal: Principal,
  input: ListenInput,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  const { session, secret, isResumed } = await openListenSession(deps, principal, input);
  const keepAliveSeconds = await instanceSetting(deps.db, "devListen.keepAliveSeconds");
  const encoder = new TextEncoder();
  const sent = new Set<string>();
  let output: ReadableStreamDefaultController<Uint8Array> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let unlisten: (() => Promise<void>) | null = null;
  let queue: Promise<void> = Promise.resolve();
  let stopped: Promise<void> | null = null;

  const stop = () => {
    stopped ??= (async () => {
      if (timer) {
        clearInterval(timer);
      }
      await queue;
      await unlisten?.().catch((error: unknown) => deps.log("dev_listen.unlisten_failed", failureOf(error)));
      await touchListenSession(deps, session).catch((error: unknown) =>
        deps.log("dev_listen.touch_failed", failureOf(error)),
      );
    })();
    return stopped;
  };
  const close = () => {
    if (stopped) {
      return;
    }
    void stop();
    output?.close();
  };
  const write = (text: string) => {
    if (stopped || !output) {
      return;
    }
    if ((output.desiredSize ?? 1) <= 0) {
      close();
      return;
    }
    output.enqueue(encoder.encode(text));
  };
  const send = (message: ListenMessage) => {
    if (sent.has(message.deliveryId)) {
      return;
    }
    sent.add(message.deliveryId);
    write(`id: ${session.id}:${message.deliveryId}\nevent: delivery\ndata: ${JSON.stringify(message)}\n\n`);
  };
  const enqueue = (work: () => Promise<void>) => {
    queue = queue
      .then(() => (stopped ? undefined : work()))
      .catch((error: unknown) =>
        deps.log("dev_listen.delivery_failed", { sessionId: session.id, ...failureOf(error) }),
      );
  };
  const deliver = (deliveryId: string) =>
    enqueue(async () => {
      if (sent.has(deliveryId)) {
        return;
      }
      const message = await listenDelivery(deps, session, secret, deliveryId);
      if (message) {
        send(message);
      }
    });
  const resend = () =>
    enqueue(async () => {
      for (const deliveryId of await pendingListenDeliveries(deps.db, session)) {
        deliver(deliveryId);
      }
    });
  const onNotify = (payload: string | null) => {
    if (payload === null) {
      resend();
      return;
    }
    if (payload === LISTEN_END) {
      write("event: ended\ndata: {}\n\n");
      close();
      return;
    }
    if (payload.startsWith("{")) {
      const message = syntheticMessage(deps, secret, payload);
      if (message) {
        enqueue(async () => send(message));
      }
      return;
    }
    deliver(payload);
  };

  unlisten = await deps.listen(listenChannel(session.id), onNotify);
  signal.addEventListener("abort", () => void stop(), { once: true });
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        output = controller;
        const ready = {
          sessionId: session.id,
          secret,
          events: session.events,
          productIds: session.productIds,
          resumed: isResumed,
        };
        write(`id: ${session.id}\nevent: ready\ndata: ${JSON.stringify(ready)}\n\n`);
        resend();
        timer = setInterval(() => {
          write(": keep-alive\n\n");
          enqueue(() => touchListenSession(deps, session));
        }, keepAliveSeconds * 1000);
      },
      cancel: stop,
    },
    { highWaterMark: QUEUED_CHUNKS },
  );
}
