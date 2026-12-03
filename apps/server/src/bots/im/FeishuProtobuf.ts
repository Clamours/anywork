/**
 * Zero-dependency protobuf codec and fragment reassembler for Feishu / Lark
 * WebSocket long-connection `pbbp2.Frame` binary envelopes.
 */

import * as Base64 from "effect/encoding/Base64";

export const FEISHU_FRAME_METHOD_CONTROL = 0;
export const FEISHU_FRAME_METHOD_DATA = 1;

export const FEISHU_HEADER_TYPE = "type";
export const FEISHU_HEADER_MESSAGE_ID = "message_id";
export const FEISHU_HEADER_SUM = "sum";
export const FEISHU_HEADER_SEQ = "seq";
export const FEISHU_HEADER_BIZ_RT = "biz_rt";

export interface FeishuFrameHeader {
  readonly key: string;
  readonly value: string;
}

export interface FeishuFrame {
  readonly seqId: bigint;
  readonly logId: bigint;
  readonly service: number;
  readonly method: number;
  readonly headers: ReadonlyArray<FeishuFrameHeader>;
  readonly payloadEncoding?: string;
  readonly payloadType?: string;
  readonly payload?: Uint8Array;
  readonly logIdNew?: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function pushVarint(out: number[], raw: bigint): void {
  let value = BigInt.asUintN(64, raw);
  while (value >= 0x80n) {
    out.push(Number((value & 0x7fn) | 0x80n));
    value >>= 7n;
  }
  out.push(Number(value));
}

function pushTag(out: number[], fieldNumber: number, wireType: number): void {
  pushVarint(out, BigInt((fieldNumber << 3) | wireType));
}

function pushBytes(out: number[], fieldNumber: number, bytes: Uint8Array): void {
  pushTag(out, fieldNumber, 2);
  pushVarint(out, BigInt(bytes.byteLength));
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out.push(bytes[i]!);
  }
}

function pushString(out: number[], fieldNumber: number, value: string): void {
  if (value.length === 0) return;
  pushBytes(out, fieldNumber, textEncoder.encode(value));
}

function encodeHeader(header: FeishuFrameHeader): Uint8Array {
  const out: number[] = [];
  pushString(out, 1, header.key);
  pushString(out, 2, header.value);
  return Uint8Array.from(out);
}

export function encodeFeishuFrame(frame: FeishuFrame): Uint8Array {
  const out: number[] = [];
  if (frame.seqId !== 0n) {
    pushTag(out, 1, 0);
    pushVarint(out, frame.seqId);
  }
  if (frame.logId !== 0n) {
    pushTag(out, 2, 0);
    pushVarint(out, frame.logId);
  }
  if (frame.service !== 0) {
    pushTag(out, 3, 0);
    pushVarint(out, BigInt(frame.service));
  }
  if (frame.method !== 0) {
    pushTag(out, 4, 0);
    pushVarint(out, BigInt(frame.method));
  }
  for (const header of frame.headers) {
    pushBytes(out, 5, encodeHeader(header));
  }
  if (frame.payloadEncoding) {
    pushString(out, 6, frame.payloadEncoding);
  }
  if (frame.payloadType) {
    pushString(out, 7, frame.payloadType);
  }
  if (frame.payload && frame.payload.byteLength > 0) {
    pushBytes(out, 8, frame.payload);
  }
  if (frame.logIdNew) {
    pushString(out, 9, frame.logIdNew);
  }
  return Uint8Array.from(out);
}

interface ReaderState {
  readonly bytes: Uint8Array;
  offset: number;
}

function readVarint(reader: ReaderState): bigint {
  let result = 0n;
  let shift = 0n;
  while (reader.offset < reader.bytes.byteLength) {
    const byte = reader.bytes[reader.offset++]!;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return result;
    }
    shift += 7n;
    if (shift > 64n) {
      throw new Error("Feishu protobuf varint overflow.");
    }
  }
  throw new Error("Unexpected EOF while reading Feishu protobuf varint.");
}

function readLengthDelimited(reader: ReaderState): Uint8Array {
  const length = Number(readVarint(reader));
  if (
    !Number.isSafeInteger(length) ||
    length < 0 ||
    reader.offset + length > reader.bytes.byteLength
  ) {
    throw new Error("Invalid Feishu protobuf length-delimited field.");
  }
  const slice = reader.bytes.subarray(reader.offset, reader.offset + length);
  reader.offset += length;
  return slice;
}

function skipWireValue(reader: ReaderState, wireType: number): void {
  switch (wireType) {
    case 0:
      readVarint(reader);
      return;
    case 1:
      reader.offset += 8;
      if (reader.offset > reader.bytes.byteLength) {
        throw new Error("Unexpected EOF skipping 64-bit Feishu protobuf field.");
      }
      return;
    case 2:
      readLengthDelimited(reader);
      return;
    case 5:
      reader.offset += 4;
      if (reader.offset > reader.bytes.byteLength) {
        throw new Error("Unexpected EOF skipping 32-bit Feishu protobuf field.");
      }
      return;
    default:
      throw new Error(`Unsupported Feishu protobuf wire type ${wireType}.`);
  }
}

function decodeHeader(bytes: Uint8Array): FeishuFrameHeader {
  const reader: ReaderState = { bytes, offset: 0 };
  let key = "";
  let value = "";
  while (reader.offset < reader.bytes.byteLength) {
    const tag = Number(readVarint(reader));
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNumber === 1 && wireType === 2) {
      key = textDecoder.decode(readLengthDelimited(reader));
    } else if (fieldNumber === 2 && wireType === 2) {
      value = textDecoder.decode(readLengthDelimited(reader));
    } else {
      skipWireValue(reader, wireType);
    }
  }
  return { key, value };
}

export function decodeFeishuFrame(bytes: Uint8Array): FeishuFrame {
  const reader: ReaderState = { bytes, offset: 0 };
  let seqId = 0n;
  let logId = 0n;
  let service = 0;
  let method = 0;
  const headers: FeishuFrameHeader[] = [];
  let payloadEncoding: string | undefined;
  let payloadType: string | undefined;
  let payload: Uint8Array | undefined;
  let logIdNew: string | undefined;

  while (reader.offset < reader.bytes.byteLength) {
    const tag = Number(readVarint(reader));
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNumber === 1 && wireType === 0) {
      seqId = readVarint(reader);
    } else if (fieldNumber === 2 && wireType === 0) {
      logId = readVarint(reader);
    } else if (fieldNumber === 3 && wireType === 0) {
      service = Number(BigInt.asIntN(32, readVarint(reader)));
    } else if (fieldNumber === 4 && wireType === 0) {
      method = Number(BigInt.asIntN(32, readVarint(reader)));
    } else if (fieldNumber === 5 && wireType === 2) {
      headers.push(decodeHeader(readLengthDelimited(reader)));
    } else if (fieldNumber === 6 && wireType === 2) {
      payloadEncoding = textDecoder.decode(readLengthDelimited(reader));
    } else if (fieldNumber === 7 && wireType === 2) {
      payloadType = textDecoder.decode(readLengthDelimited(reader));
    } else if (fieldNumber === 8 && wireType === 2) {
      payload = Uint8Array.from(readLengthDelimited(reader));
    } else if (fieldNumber === 9 && wireType === 2) {
      logIdNew = textDecoder.decode(readLengthDelimited(reader));
    } else {
      skipWireValue(reader, wireType);
    }
  }

  return {
    seqId,
    logId,
    service,
    method,
    headers,
    ...(payloadEncoding !== undefined ? { payloadEncoding } : {}),
    ...(payloadType !== undefined ? { payloadType } : {}),
    ...(payload !== undefined ? { payload } : {}),
    ...(logIdNew !== undefined ? { logIdNew } : {}),
  };
}

export function getFeishuHeader(frame: FeishuFrame, key: string): string | undefined {
  return frame.headers.find((header) => header.key === key)?.value;
}

export function buildFeishuPingFrame(service: number, seqId = 0n): FeishuFrame {
  return {
    seqId,
    logId: 0n,
    service,
    method: FEISHU_FRAME_METHOD_CONTROL,
    headers: [{ key: FEISHU_HEADER_TYPE, value: "ping" }],
  };
}

export function buildFeishuAckFrame(
  incoming: FeishuFrame,
  input: {
    readonly code: number;
    readonly data?: unknown;
    readonly bizRtMs?: number;
  },
): FeishuFrame {
  const responseBody: Record<string, unknown> = {
    code: input.code,
  };
  if (input.data !== undefined) {
    responseBody.data = Base64.encode(textEncoder.encode(JSON.stringify(input.data)));
  }
  const headers: FeishuFrameHeader[] = [
    ...incoming.headers.filter((header) => header.key !== FEISHU_HEADER_BIZ_RT),
    { key: FEISHU_HEADER_BIZ_RT, value: String(Math.max(0, Math.round(input.bizRtMs ?? 0))) },
  ];
  return {
    seqId: incoming.seqId,
    logId: incoming.logId,
    service: incoming.service,
    method: incoming.method,
    headers,
    payload: textEncoder.encode(JSON.stringify(responseBody)),
    ...(incoming.payloadEncoding !== undefined
      ? { payloadEncoding: incoming.payloadEncoding }
      : {}),
    ...(incoming.payloadType !== undefined ? { payloadType: incoming.payloadType } : {}),
    ...(incoming.logIdNew !== undefined ? { logIdNew: incoming.logIdNew } : {}),
  };
}

interface FragmentBucket {
  readonly sum: number;
  readonly parts: Map<number, Uint8Array>;
  readonly createdAtMs: number;
}

const FRAGMENT_TTL_MS = 30_000;
const MAX_FRAGMENT_BUCKETS = 64;

/**
 * Reassembles split Feishu WebSocket data frames keyed by `message_id`.
 */
export class FeishuFragmentAssembler {
  private readonly buckets = new Map<string, FragmentBucket>();

  combine(input: {
    readonly messageId: string | undefined;
    readonly sum: number;
    readonly seq: number;
    readonly payload: Uint8Array;
    readonly nowMs: number;
  }): Uint8Array | null {
    if (input.sum <= 1 || !input.messageId) {
      return input.payload;
    }
    const now = input.nowMs;
    for (const [id, bucket] of this.buckets) {
      if (now - bucket.createdAtMs > FRAGMENT_TTL_MS) {
        this.buckets.delete(id);
      }
    }
    let bucket = this.buckets.get(input.messageId);
    if (!bucket) {
      if (this.buckets.size >= MAX_FRAGMENT_BUCKETS) {
        const oldest = this.buckets.keys().next().value;
        if (oldest !== undefined) this.buckets.delete(oldest);
      }
      bucket = { sum: input.sum, parts: new Map(), createdAtMs: now };
      this.buckets.set(input.messageId, bucket);
    }
    bucket.parts.set(input.seq, input.payload);
    if (bucket.parts.size < bucket.sum) {
      return null;
    }
    this.buckets.delete(input.messageId);
    // Feishu fragment indices are 0-based (0..sum-1); tolerate 1-based defensively.
    const sortedKeys = [...bucket.parts.keys()].sort((a, b) => a - b);
    let totalLength = 0;
    for (const key of sortedKeys) {
      totalLength += bucket.parts.get(key)!.byteLength;
    }
    const combined = new Uint8Array(totalLength);
    let offset = 0;
    for (const key of sortedKeys) {
      const chunk = bucket.parts.get(key)!;
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return combined;
  }
}
