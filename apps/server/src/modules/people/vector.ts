export const toBlob = (vector: Float32Array) => new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
/** DB가 준 바이트는 4의 배수 위치에서 시작한다는 보장이 없어 복사한다. */
export const fromBlob = (bytes: unknown) => new Float32Array(Uint8Array.from(bytes as Uint8Array).buffer);

export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

export function add(vectors: readonly Float32Array[]): Float32Array {
  const sum = new Float32Array(vectors[0]!.length);
  for (const vector of vectors) for (let i = 0; i < sum.length; i++) sum[i]! += vector[i]!;
  return sum;
}

/** 길이를 1로 맞추지 않은 평균. 공통 성분을 나중에 빼려면 길이가 남아 있어야 한다. */
export const average = (vectors: readonly Float32Array[]) => add(vectors).map((value) => value / vectors.length);
