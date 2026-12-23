# T3 중복 검사 백엔드 (TSK-AJBC4R)

먼저 `docs/PARALLEL.md`를 읽는다. 수정 경로: `apps/server/src/modules/dedupe`

## 구현할 것

1. `createFrameHasher(core)`: 계약 `FrameHasher.saveFrameHashes`
   - T2가 추출한 장면을 받아 장면마다 64비트 지각 해시를 계산하고 `frame_hashes`에 저장한다. `algo`에 알고리즘 이름과 버전을 적어 방식이 바뀌면 다시 계산할 수 있게 한다.
   - 단색에 가까운 장면은 어떤 영상과도 비슷하게 나오므로 비교에서 제외할 수 있게 표시한다.
2. 검사 작업 `POST /api/dedupe`
   - **exact:** `size_bytes`와 `quick_hash`가 같은 후보만 전체 SHA-256을 계산해 확정한다. 결과는 `content_hashes`에 저장해 재사용한다.
   - **similar:** 해상도, 용량, 코덱이 달라도 같은 내용이면 찾는다. 유사도가 `settings.similarityThreshold` 이상이면 중복이다.
   - **앞뒤가 조금 잘린 영상:** 길이 차이가 60초 이내이고 1차 유사도가 애매한 쌍만 `deps.frames.extractAt`으로 시간 차이를 찾아 재확인한다. 긴 영상의 일부만 자른 클립 탐지는 범위 밖이다.
   - 묶음은 대표 영상과 직접 비교해 기준을 넘은 영상만 넣는다. A-B, B-C가 비슷하다는 이유로 A-C를 묶지 않는다.
   - 대표는 해상도, 비트레이트, 용량 순으로 큰 영상으로 정한다.
   - `missing` 영상, 해시가 오래된 영상(`source_size`, `source_mtime_ms` 불일치), `duplicate_ignores`에 있는 쌍은 제외한다.
   - 결과는 한 트랜잭션에서 교체한다. 취소하거나 실패하면 이전 결과를 유지한다.
3. 라우트
   - `GET /api/duplicates {kind?, offset?, limit?}`: 확보 용량이 큰 묶음부터 반환한다. 남은 영상이 1개 이하인 묶음은 빼고, 대표가 사라졌으면 남은 영상 중에서 다시 정한다.
   - `POST /api/duplicates/:id/ignore`: 묶음의 모든 쌍을 `duplicate_ignores`에 넣고 묶음을 지운다.

## T2를 기다리지 않는 방법

`Frame`은 RGB 버퍼이므로 테스트에서 직접 만들 수 있다. `createTestApp(t, {overrides: {frames: 가짜}})`로 추출기를 대신하고, 실제 영상이 필요하면 테스트 안에서 `deps.ffmpeg.run`으로 `rawvideo rgb24`를 뽑는다.

## 완료 조건

- 테스트: 완전히 같은 파일, 해상도와 코덱이 다른 재인코딩, 앞 5초가 잘린 영상, 길이만 같은 다른 영상, 검은 화면이 많은 영상, 연쇄 묶임 방지, 무시한 묶음이 다시 나타나지 않음, 취소 시 이전 결과 유지
- 영상 5,000개(장면 100개씩, 무작위 해시)의 비교 시간을 측정해 보고한다. 비교 중에도 API가 응답해야 하므로 오래 걸리면 worker thread나 분할 실행을 쓴다.
