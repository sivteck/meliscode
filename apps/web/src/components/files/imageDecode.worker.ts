import { loadHeicDecoder } from "../../lib/heicDecoder";
import { PreviewError, previewFailure } from "./previewFailure";

const MAX_PIXELS = 32_000_000;

function validateTiffMetadata(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  if (bytes.byteLength < 8) throw new PreviewError({ code: "tiff-metadata-invalid" });
  const order = view.getUint16(0);
  const littleEndian = order === 0x4949;
  if (![0x4949, 0x4d4d].includes(order) || view.getUint16(2, littleEndian) !== 42)
    throw new PreviewError({ code: "tiff-metadata-invalid" });
  const visited = new Set<number>();
  let entries = 0;
  let allocation = 0;
  const inspect = (offset: number, depth: number) => {
    if (depth > 8 || visited.has(offset) || offset < 8 || offset + 2 > bytes.byteLength)
      throw new PreviewError({ code: "tiff-metadata-invalid" });
    visited.add(offset);
    const count = view.getUint16(offset, littleEndian);
    entries += count;
    if (entries > 2048 || offset + 2 + count * 12 + 4 > bytes.byteLength)
      throw new PreviewError({ code: "tiff-metadata-truncated" });
    for (let index = 0; index < count; index++) {
      const entry = offset + 2 + index * 12;
      const tag = view.getUint16(entry, littleEndian);
      const type = view.getUint16(entry + 2, littleEndian);
      const values = view.getUint32(entry + 4, littleEndian);
      const width = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4][type];
      if (!width) throw new PreviewError({ code: "tiff-metadata-type" });
      const length = values * width;
      const start = length > 4 ? view.getUint32(entry + 8, littleEndian) : entry + 8;
      // The decoder retains a separate array or string for every tag, including aliases.
      allocation += values * Math.max(16, width);
      if (start + length > bytes.byteLength || allocation > 8 * 1024 * 1024)
        throw new PreviewError({ code: "tiff-metadata-truncated" });
      if (tag === 0x8769 || tag === 0x8825) {
        if ((type !== 4 && type !== 13) || values !== 1)
          throw new PreviewError({ code: "tiff-metadata-pointer" });
        inspect(view.getUint32(entry + 8, littleEndian), depth + 1);
      }
    }
  };
  inspect(view.getUint32(4, littleEndian), 0);
}

function dimensions(width: number, height: number) {
  if (!(width > 0 && height > 0) || width > 16384 || height > 16384 || width > MAX_PIXELS / height)
    throw new PreviewError({ code: "image-too-large" });
}

function validateHeif(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  let found = false;
  let count = 0;
  const boxes = (start: number, end: number, depth: number) => {
    if (depth > 4) return;
    let offset = start;
    while (offset + 8 <= end) {
      if (++count > 2048) throw new PreviewError({ code: "image-metadata-too-large" });
      let size = view.getUint32(offset);
      let header = 8;
      if (size === 1) {
        if (offset + 16 > end) throw new PreviewError({ code: "heif-metadata-invalid" });
        const large = view.getBigUint64(offset + 8);
        if (large > BigInt(bytes.byteLength))
          throw new PreviewError({ code: "heif-metadata-invalid" });
        size = Number(large);
        header = 16;
      } else if (size === 0) size = end - offset;
      if (size < header || offset + size > end)
        throw new PreviewError({ code: "heif-metadata-invalid" });
      const type = view.getUint32(offset + 4);
      if (type === 0x69737065) {
        if (size < header + 12) throw new PreviewError({ code: "heif-dimensions-invalid" });
        dimensions(view.getUint32(offset + header + 4), view.getUint32(offset + header + 8));
        found = true;
      } else if (type === 0x6d657461 || type === 0x69707270 || type === 0x6970636f)
        boxes(offset + header + (type === 0x6d657461 ? 4 : 0), offset + size, depth + 1);
      offset += size;
    }
  };
  boxes(0, bytes.byteLength, 0);
  if (!found) throw new PreviewError({ code: "heif-no-dimensions" });
}

// Count LZW output without building strings before the decoder allocates its strip buffer.
function validateLzw(bytes: Uint8Array, limit: number) {
  const lengths = new Uint16Array(4096).fill(1, 0, 256);
  let bits = 9;
  let bit = 0;
  let next = 258;
  let previous = 0;
  let total = 0;
  while (bit + bits <= bytes.length * 8) {
    let code = 0;
    for (let index = 0; index < bits; index++, bit++)
      code = (code << 1) | ((bytes[bit >> 3]! >> (7 - (bit & 7))) & 1);
    if (code === 257) return;
    if (code === 256) {
      bits = 9;
      next = 258;
      previous = 0;
      continue;
    }
    const length = code < next ? lengths[code]! : code === next && previous ? previous + 1 : 0;
    if (!length || (total += length) > limit)
      throw new PreviewError({ code: "tiff-strip-invalid-or-oversized" });
    if (previous) {
      if (next >= 4096) throw new PreviewError({ code: "tiff-lzw-invalid" });
      lengths[next++] = previous + 1;
      if (next === (1 << bits) - 1 && bits < 12) bits++;
    }
    previous = length;
  }
  throw new PreviewError({ code: "tiff-strip-truncated" });
}

async function decode(_bytes: ArrayBuffer, _heif: boolean): Promise<Blob> {
  throw new PreviewError({ code: "image-decoding-unavailable" });
}

self.addEventListener("message", (event: MessageEvent<{ bytes: ArrayBuffer; heif: boolean }>) => {
  void decode(event.data.bytes, event.data.heif).then(
    (blob) => self.postMessage({ blob }, { transfer: [] }),
    (cause: unknown) =>
      self.postMessage({ failure: previewFailure(cause, "image-decode-failed") }, { transfer: [] }),
  );
});
