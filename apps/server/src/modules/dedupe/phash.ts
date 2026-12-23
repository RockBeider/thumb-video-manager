import type { Video } from '@tvm/shared';
import type { CoreDeps, Frame, FrameHasher } from '../../core/contracts.ts';

export const HASH_ALGO = 'phash63-dct-v1';
export const HASH_BITS = 63;
export const FLAT_STDDEV_THRESHOLD = 6;

const VALID_BIT_MASK = 1n << 63n;
const HI_DATA_MASK = 0x7fffffff;
const SAMPLE_SIZE = 32;
const DCT_SIZE = 8;
const FLAT_VARIANCE_THRESHOLD = FLAT_STDDEV_THRESHOLD * FLAT_STDDEV_THRESHOLD;

// 분리 가능 2D DCT-II에 사용할 코사인 계수 테이블(8 x 32).
const COS_TABLE = new Float64Array(DCT_SIZE * SAMPLE_SIZE);
for (let u = 0; u < DCT_SIZE; u++) {
  const alpha = u === 0 ? Math.sqrt(1 / SAMPLE_SIZE) : Math.sqrt(2 / SAMPLE_SIZE);
  const rowOffset = u * SAMPLE_SIZE;
  for (let x = 0; x < SAMPLE_SIZE; x++) {
    COS_TABLE[rowOffset + x] = alpha * Math.cos(((2 * x + 1) * u * Math.PI) / (2 * SAMPLE_SIZE));
  }
}

/** RGB24 한 장면에서 64비트 지각 해시를 계산한다. 단색에 가까운 장면은 0n으로 표시한다. */
export function computeFrameHash(frame: Frame): bigint {
  const { width, height, data } = frame;
  if (width <= 0 || height <= 0 || data.length < width * height * 3) return 0n;

  const gray = new Float64Array(SAMPLE_SIZE * SAMPLE_SIZE);
  let sum = 0;
  for (let oy = 0; oy < SAMPLE_SIZE; oy++) {
    const y0 = Math.floor((oy * height) / SAMPLE_SIZE);
    const y1 = Math.max(y0 + 1, Math.min(height, Math.floor(((oy + 1) * height) / SAMPLE_SIZE)));
    for (let ox = 0; ox < SAMPLE_SIZE; ox++) {
      const x0 = Math.floor((ox * width) / SAMPLE_SIZE);
      const x1 = Math.max(x0 + 1, Math.min(width, Math.floor(((ox + 1) * width) / SAMPLE_SIZE)));
      let acc = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        let idx = (y * width + x0) * 3;
        for (let x = x0; x < x1; x++) {
          acc += 0.299 * data[idx]! + 0.587 * data[idx + 1]! + 0.114 * data[idx + 2]!;
          idx += 3;
          count++;
        }
      }
      const value = acc / count;
      gray[oy * SAMPLE_SIZE + ox] = value;
      sum += value;
    }
  }

  const pixelCount = SAMPLE_SIZE * SAMPLE_SIZE;
  const mean = sum / pixelCount;
  let varianceSum = 0;
  for (let i = 0; i < pixelCount; i++) {
    const diff = gray[i]! - mean;
    varianceSum += diff * diff;
  }
  if (varianceSum / pixelCount < FLAT_VARIANCE_THRESHOLD) return 0n;

  // 행 방향 1D DCT (32 x 8)
  const rowDct = new Float64Array(SAMPLE_SIZE * DCT_SIZE);
  for (let y = 0; y < SAMPLE_SIZE; y++) {
    const grayRow = y * SAMPLE_SIZE;
    const outRow = y * DCT_SIZE;
    for (let u = 0; u < DCT_SIZE; u++) {
      const cosRow = u * SAMPLE_SIZE;
      let total = 0;
      for (let x = 0; x < SAMPLE_SIZE; x++) {
        total += gray[grayRow + x]! * COS_TABLE[cosRow + x]!;
      }
      rowDct[outRow + u] = total;
    }
  }

  // 열 방향 1D DCT (8 x 8), DC 계수(0, 0)를 제외한 63개 AC 계수 수집
  const ac = new Float64Array(HASH_BITS);
  let acIndex = 0;
  for (let v = 0; v < DCT_SIZE; v++) {
    const cosRow = v * SAMPLE_SIZE;
    for (let u = 0; u < DCT_SIZE; u++) {
      if (u === 0 && v === 0) continue;
      let total = 0;
      for (let y = 0; y < SAMPLE_SIZE; y++) {
        total += rowDct[y * DCT_SIZE + u]! * COS_TABLE[cosRow + y]!;
      }
      ac[acIndex++] = total;
    }
  }

  const sorted = Float64Array.from(ac).sort();
  const median = sorted[31]!;
  // bit 63을 1로 고정해 유효 해시가 단색 마커(0n)와 겹치지 않도록 한다.
  let hash = VALID_BIT_MASK;
  for (let i = 0; i < HASH_BITS; i++) {
    if (ac[i]! > median) hash |= 1n << BigInt(i);
  }
  return hash;
}

export function encodeHashes(hashes: readonly bigint[]): Buffer {
  const buf = Buffer.allocUnsafe(hashes.length * 8);
  for (let i = 0; i < hashes.length; i++) {
    buf.writeBigUInt64LE(hashes[i]!, i * 8);
  }
  return buf;
}

export function decodeHashesToU32(bytes: Uint8Array): { hi: Uint32Array; lo: Uint32Array } {
  const count = Math.floor(bytes.byteLength / 8);
  const hi = new Uint32Array(count);
  const lo = new Uint32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) {
    const offset = i * 8;
    lo[i] = view.getUint32(offset, true);
    hi[i] = view.getUint32(offset + 4, true);
  }
  return { hi, lo };
}

export function popcnt32(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function hammingDistance63(hiA: number, loA: number, hiB: number, loB: number): number {
  return popcnt32((hiA ^ hiB) & HI_DATA_MASK) + popcnt32(loA ^ loB);
}

export function hashSimilarity(a: bigint, b: bigint): number {
  if (a === 0n || b === 0n) return Number.NaN;
  const hiA = Number((a >> 32n) & 0xffffffffn);
  const loA = Number(a & 0xffffffffn);
  const hiB = Number((b >> 32n) & 0xffffffffn);
  const loB = Number(b & 0xffffffffn);
  return 1 - hammingDistance63(hiA, loA, hiB, loB) / HASH_BITS;
}

export function createFrameHasher(core: CoreDeps): FrameHasher {
  const upsert = core.db.prepare(`
    INSERT INTO frame_hashes (video_id, algo, times_sec, hashes, source_size, source_mtime_ms)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (video_id) DO UPDATE SET
      algo = excluded.algo,
      times_sec = excluded.times_sec,
      hashes = excluded.hashes,
      source_size = excluded.source_size,
      source_mtime_ms = excluded.source_mtime_ms
  `);

  return {
    saveFrameHashes(video: Video, frames: Frame[]) {
      const sorted = [...frames].sort((a, b) => a.timeSec - b.timeSec);
      const timesSec = sorted.map((frame) => frame.timeSec);
      const hashes = sorted.map((frame) => computeFrameHash(frame));
      upsert.run(video.id, HASH_ALGO, JSON.stringify(timesSec), encodeHashes(hashes), video.sizeBytes, video.mtimeMs);
    },
  };
}

