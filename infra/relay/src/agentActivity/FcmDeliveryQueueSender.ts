import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as FcmDeliveries from "./FcmDeliveries.ts";

export class FcmDeliveryQueueSendFailure extends Schema.TaggedError<FcmDeliveryQueueSendFailure>()(
  "FcmDeliveryQueueSendFailure",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class FcmDeliveryQueueSender extends Context.Service<
  FcmDeliveryQueueSender,
  {
    readonly send: (
      body: FcmDeliveries.FcmDeliveryJob,
    ) => Effect.Effect<void, FcmDeliveryQueueSendFailure>;
  }
>()("t3code-relay/agentActivity/FcmDeliveryQueueSender") {}
