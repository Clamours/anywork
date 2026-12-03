import { describe, expect, it } from "vite-plus/test";

import {
  FEISHU_FRAME_METHOD_CONTROL,
  FEISHU_FRAME_METHOD_DATA,
  FEISHU_HEADER_BIZ_RT,
  FEISHU_HEADER_TYPE,
  FeishuFragmentAssembler,
  buildFeishuAckFrame,
  buildFeishuPingFrame,
  decodeFeishuFrame,
  encodeFeishuFrame,
  getFeishuHeader,
} from "./FeishuProtobuf.ts";

describe("FeishuProtobuf", () => {
  it("round-trips control and data frames faithfully", () => {
    const ping = buildFeishuPingFrame(42, 7n);
    const decodedPing = decodeFeishuFrame(encodeFeishuFrame(ping));
    expect(decodedPing.seqId).toBe(7n);
    expect(decodedPing.service).toBe(42);
    expect(decodedPing.method).toBe(FEISHU_FRAME_METHOD_CONTROL);
    expect(getFeishuHeader(decodedPing, FEISHU_HEADER_TYPE)).toBe("ping");

    const payload = new TextEncoder().encode(
      JSON.stringify({ schema: "2.0", event: { ok: true } }),
    );
    const dataFrame = {
      seqId: 9007199254740993n,
      logId: 1234567890123n,
      service: 1001,
      method: FEISHU_FRAME_METHOD_DATA,
      headers: [
        { key: "type", value: "event" },
        { key: "message_id", value: "om_123" },
      ],
      payloadEncoding: "json",
      payloadType: "event",
      payload,
      logIdNew: "log-new-abc",
    };

    const decoded = decodeFeishuFrame(encodeFeishuFrame(dataFrame));
    expect(decoded.seqId).toBe(dataFrame.seqId);
    expect(decoded.logId).toBe(dataFrame.logId);
    expect(decoded.service).toBe(1001);
    expect(decoded.method).toBe(FEISHU_FRAME_METHOD_DATA);
    expect(decoded.headers).toEqual(dataFrame.headers);
    expect(decoded.payloadEncoding).toBe("json");
    expect(decoded.payloadType).toBe("event");
    expect(decoded.logIdNew).toBe("log-new-abc");
    expect(new TextDecoder().decode(decoded.payload)).toBe(new TextDecoder().decode(payload));
  });

  it("builds ACK frames with biz_rt header and base64-encoded card response data", () => {
    const incoming = {
      seqId: 5n,
      logId: 9n,
      service: 33,
      method: FEISHU_FRAME_METHOD_DATA,
      headers: [{ key: "type", value: "card" }],
    };
    const ack = buildFeishuAckFrame(incoming, {
      code: 200,
      bizRtMs: 14,
      data: { toast: { type: "success", content: "Approved" } },
    });
    const decoded = decodeFeishuFrame(encodeFeishuFrame(ack));
    expect(getFeishuHeader(decoded, FEISHU_HEADER_BIZ_RT)).toBe("14");
    const parsedPayload = JSON.parse(new TextDecoder().decode(decoded.payload)) as {
      code: number;
      data: string;
    };
    expect(parsedPayload.code).toBe(200);
    const decodedInner = JSON.parse(Buffer.from(parsedPayload.data, "base64").toString("utf8"));
    expect(decodedInner).toEqual({ toast: { type: "success", content: "Approved" } });
  });

  it("reassembles out-of-order fragmented payloads", () => {
    const assembler = new FeishuFragmentAssembler();
    const part1 = new TextEncoder().encode('{"hello":');
    const part2 = new TextEncoder().encode('"world"}');

    expect(
      assembler.combine({ messageId: "m1", sum: 2, seq: 1, payload: part2, nowMs: 1000 }),
    ).toBeNull();
    const joined = assembler.combine({
      messageId: "m1",
      sum: 2,
      seq: 0,
      payload: part1,
      nowMs: 1005,
    });
    expect(joined).not.toBeNull();
    expect(new TextDecoder().decode(joined!)).toBe('{"hello":"world"}');
  });
});
