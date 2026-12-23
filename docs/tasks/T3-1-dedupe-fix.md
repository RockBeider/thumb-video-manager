# T3-1 중복 검사 결함 수정 (TSK-WYT5XS)

먼저 `docs/PARALLEL.md`를 읽는다. 원래 요구사항은 `docs/tasks/T3-dedupe.md`에 있다.
수정 경로: `apps/server/src/modules/dedupe`. API 형식과 `index.ts`가 내보내는 이름은 바꾸지 않는다. T6이 같은 API로 화면을 만들고 있다.

## 결함 1. 앞뒤가 잘린 영상을 대부분 놓친다

원본과 길이 차이가 60초 이내인 잘린 영상은 `similar`로 찾아야 한다. 장면이 바뀌는 영상 8개로 확인한 결과 2개만 기준을 넘었다. 기존 테스트는 화면이 거의 변하지 않는 `testsrc2`만 써서 통과했다.

`threshold` 0.9, 통과선 `ambiguousLow` 0.68에서 측정한 값이다. "이동"은 `computeBestShiftedSimilarity`, "재확인"은 `verifyTrimmedPair`의 결과다. 재확인은 통과선과 관계없이 직접 호출했다.

| 영상 | 자른 구간 | 1차 직접 | 1차 이동 | 재확인 | 실패 단계 |
|---|---|---|---|---|---|
| 움직임 많음, 300초 | 앞 5초 | 0.549 | 0.650 | 0.984 | 1차 |
| 움직임 많음, 300초 | 앞 23초 | 0.513 | 0.633 | 0.984 | 1차 |
| 움직임 많음, 300초 | 뒤 15초 | 0.520 | 0.622 | 0.984 | 1차 |
| 움직임 많음, 300초 | 앞 12초, 뒤 18초 | 0.529 | 0.516 | 0.984 | 1차 |
| 정적, 150초 | 앞 5초 | 0.774 | 0.974 | 0.990 | 없음 |
| 정적, 150초 | 뒤 10초 | 0.677 | 0.958 | 0.905 | 없음 |
| 정적, 150초 | 앞 13초 | 0.622 | 0.961 | 0.712 | 재확인 |
| 정적, 150초 | 앞 7초, 뒤 8초 | 0.724 | 0.949 | 0.600 | 재확인 |
| 다른 영상(비교용) | - | 0.48~0.50 | 0~0.498 | 0.454 또는 탈락 | - |

### 원인 A. 1차 비교에서 탈락 (`compare.ts`, `compare-core.ts`)

- 장면 간격이 3초면 가장 가까운 장면끼리도 최대 1.5초 어긋난다. 움직임이 많으면 같은 영상이라도 평균 유사도가 통과선 0.68에 못 미친다.
- 시간 이동 후보가 길이 차이의 0, 25, 50, 75, 100%뿐이라 앞뒤가 다르게 잘리면 실제 위치를 벗어난다.
- 통과선만 낮추면 안 된다. 앞뒤가 함께 잘린 영상(0.516)과 무관한 영상(0.498)의 평균값이 거의 겹친다. 이동 후보를 촘촘히 하고, 평균 대신 "강하게 일치하는 장면의 비율"처럼 둘을 더 잘 구분하는 값을 검토한다.

### 원인 B. 재확인에서 시간 차이를 잘못 고름 (`offset-verify.ts`)

- 기준 장면 하나로 시간 차이를 정한다. 같은 화면이 몇 초 이어지면 여러 위치가 똑같이 일치해 틀린 위치를 고른다.
- 떨어진 장면 여러 개가 함께 맞는 위치를 골라야 한다. 점수가 비슷한 후보가 여럿이면 끝까지 비교해 가장 좋은 것을 쓴다.

## 결함 2. 검사 중 영상이 지워지면 작업 전체가 실패한다

`runDedupe`가 목록을 읽은 뒤 결과를 저장하기 전에 영상이 DB에서 지워지면(휴지통 기능) `FOREIGN KEY constraint failed`로 실패한다. 관련 코드는 `service.ts`의 마지막 트랜잭션이다.

- 저장하는 트랜잭션 안에서 아직 남아 있는 영상만 추려 넣는다.
- 남은 영상이 1개 이하인 묶음은 저장하지 않는다.
- 대표가 지워졌으면 남은 영상은 서로 직접 비교한 적이 없을 수 있다. 근거 없이 묶지 않는다.

## 재현 방법

`testsrc2` 대신 장면이 바뀌는 영상을 만든다. 아래 조건은 수정 전 코드에서 실패하는 것을 확인했다. `frameCount`를 30으로 낮추면 90초 영상으로도 장면 간격이 3초가 되어 짧은 시간에 재현된다.

```ts
deps.settings.update({ frameCount: 30 });

const ENCODE = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
const TYPES = ['linear', 'radial', 'circular', 'spiral'];

async function makeScenes(name: string, seed: number, seconds: number, speed: number): Promise<string> {
  const inputs: string[] = [];
  const labels: string[] = [];
  for (let t = 0, i = 0; t < seconds; i++) {
    const d = Math.min(seconds - t, 2 + ((seed * 7 + i * 5) % 8));
    inputs.push('-f', 'lavfi', '-i', `gradients=s=320x180:r=25:d=${d}:seed=${seed * 1000 + i}:n=${2 + (i % 6)}:type=${TYPES[i % 4]}:speed=${speed}`);
    labels.push(`[${i}:v]`);
    t += d;
  }
  const file = join(videosDir, name);
  const graph = `${labels.join('')}concat=n=${labels.length}:v=1[o]`;
  await deps.ffmpeg.run('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', graph, '-map', '[o]', ...ENCODE, file]);
  return file;
}

// 자르기: args는 ['-ss', '5'], ['-ss', '13'], ['-t', '80'], ['-ss', '7', '-t', '74']
const cut = (source: string, name: string, args: string[]) =>
  deps.ffmpeg.run('ffmpeg', ['-v', 'error', '-y', ...args, '-i', source, '-vf', 'scale=240:134', ...ENCODE, join(videosDir, name)]);
```

- **움직임 많음:** seed 1, 90초, speed 0.03. 잘린 영상 4개를 모두 놓친다.
- **정적:** seed 5, 6, 12, 90초, speed 0.0001. 일부가 빠지거나 여러 묶음으로 갈라진다.
- **다른 영상:** seed 3(88초, speed 0.03), seed 4(85초, speed 0.0001). 어느 묶음에도 들어가면 안 된다.
- **결함 2:** `runDedupe`에 넘긴 `ctx.progress`에서 메시지가 `유사 장면 비교 중`일 때 `videos`의 행을 하나 지운다.

영상 생성과 검사는 API 순서대로 폴더 등록, 스캔, `generate`, `dedupe`를 실행하면 된다.

## 완료 조건

1. 결함마다 실패하는 테스트를 먼저 추가하고, 수정 후 통과하는지 확인한다.
2. 위 조건에서 잘린 영상 4종이 원본과 한 묶음이 된다. 움직임 많은 원본과 정적인 원본 모두 해당한다.
3. 다른 영상은 묶이지 않는다. 시험 조건에 맞춘 값이 되지 않도록 문서에 없는 seed 3개 이상으로도 확인하고 결과를 보고한다.
4. 대표가 지워진 경우와 대표가 아닌 영상이 지워진 경우를 모두 테스트한다.
5. 재확인은 ffmpeg를 실행하므로 1차 통과 쌍이 크게 늘면 안 된다. 기존 5,000개 성능 시험에서 비교 시간과 통과한 쌍의 수를 수정 전후로 보고한다. 길이 차이가 60초 이내인 영상이 많은 경우도 포함한다.
6. 기존 `dedupe.test.ts`와 `npm run typecheck`가 통과한다. 추가한 테스트는 전체 1분 이내로 끝나게 한다.

실제 촬영 영상에서의 정확도는 T7에서 확인한다.
