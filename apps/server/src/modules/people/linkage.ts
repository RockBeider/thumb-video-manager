export interface LinkageInput {
  /** 항목마다 dim개씩 이어 붙인 벡터. 여러 개를 미리 묶은 항목은 그 벡터들의 합 */
  vectors: Float32Array;
  /** 항목마다 묶여 있는 벡터 수 */
  weights: number[];
  /** 앞에서부터 이 수만큼은 서로 묶지 않는다. */
  fixed: number;
  /** 함께 묶지 않을 쌍. 다른 항목을 거쳐서도 묶이지 않는다. */
  blocked: [number, number][];
  /** 평균 유사도가 이 값 이상일 때만 묶는다. */
  threshold: number;
}

/**
 * 평균 연결 병합 군집화. 항목 번호를 묶음별로, 큰 묶음부터 반환한다.
 * 서로가 가장 닮은 쌍을 만날 때마다 합친다. 가장 닮은 쌍부터 합치는 방식과 결과가 같으면서 훨씬 빠르다.
 */
export function averageLinkage({ vectors, weights: initial, fixed, blocked, threshold }: LinkageInput): number[][] {
  const n = initial.length;
  if (!n) return [];
  const dim = vectors.length / n;
  const weights = [...initial];
  const sims = new Float32Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let dot = 0;
      for (let k = 0; k < dim; k++) dot += vectors[i * dim + k]! * vectors[j * dim + k]!;
      sims[i * n + j] = sims[j * n + i] = j < fixed ? -Infinity : dot / (weights[i]! * weights[j]!);
    }
  }
  for (const [i, j] of blocked) sims[i * n + j] = sims[j * n + i] = -Infinity;

  const members = weights.map((_, i) => [i]);
  const done: number[][] = [];
  const live = new Set(members.keys());
  let chain: number[] = [];
  while (live.size) {
    if (!chain.length) chain.push(live.values().next().value!);
    const i = chain.at(-1)!;
    const previous = chain.at(-2);
    // 같은 값이면 바로 앞 항목을 골라야 끝없이 돌지 않는다.
    let best = previous === undefined ? -Infinity : sims[i * n + previous]!;
    let nearest = previous ?? -1;
    for (const j of live) {
      if (j !== i && sims[i * n + j]! > best) {
        best = sims[i * n + j]!;
        nearest = j;
      }
    }
    if (best < threshold) {
      // 다른 묶음끼리 합쳐져도 평균은 커지지 않으므로 이 묶음은 더 자라지 않는다.
      done.push(members[i]!);
      live.delete(i);
      chain = [];
    } else if (nearest === previous) {
      const [a, b] = [weights[i]!, weights[nearest]!];
      for (const k of live) {
        if (k === i || k === nearest) continue;
        sims[i * n + k] = sims[k * n + i] = (a * sims[i * n + k]! + b * sims[nearest * n + k]!) / (a + b);
      }
      weights[i] = a + b;
      members[i]!.push(...members[nearest]!);
      live.delete(nearest);
      chain = [];
    } else {
      chain.push(nearest);
    }
  }
  for (const group of done) group.sort((a, b) => a - b);
  return done.sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}
