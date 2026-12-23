# T2 커버와 스프라이트 백엔드 (TSK-FWA47B)

먼저 `docs/PARALLEL.md`를 읽는다. 수정 경로: `apps/server/src/modules/media`

## 구현할 것

1. `createFrameExtractor(core)`: 계약 `FrameExtractor.extractAt`
   - 지정 시각의 장면을 RGB 원본 픽셀(`Frame`)로 반환한다. 비율을 유지하고 긴 변을 `size`에 맞춘다.
   - 빠른 탐색(`-ss`를 `-i` 앞에)을 먼저 쓰고, 결과가 비면 정확한 탐색으로 한 번 더 시도한다.
   - 한 시각이 실패해도 나머지는 계속한다. 실패한 시각은 결과에서 뺀다.
2. 생성 작업 `POST /api/generate {videoIds?, force?}`
   - `videoIds`가 없으면 `status = 'ok'`인 영상 중 생성물이 없거나 오래된 것(`source_size`, `source_mtime_ms`가 영상과 다름)만 처리한다. `force`면 모두 다시 만든다.
   - 영상마다 `settings.frameCount`개의 장면을 균등 간격(각 구간의 중간)으로 **한 번만** 추출하고, 그 결과로 스프라이트 생성, 커버 후보 평가, `deps.hasher.saveFrameHashes(video, frames)` 호출을 모두 처리한다.
   - 한 영상이 실패해도 다음 영상을 계속하고, 마지막에 실패 수를 `ctx.progress`의 `message`로 알린다.
3. 스프라이트: `sharp`로 합친 JPEG 한 장. 열은 10개. `sprite_info`에 `SpriteInfo` JSON을 저장한다. 빠진 장면이 있으면 `count`와 `timesSec`을 실제 개수에 맞춘다.
4. 커버
   - 장면을 밝기, 명암, 선명도로 평가해 검은 화면, 단색, 흐린 장면을 피한다. 상위 후보는 서로 너무 가까운 시각이 겹치지 않게 최대 8개를 `cover_candidates`에 저장한다.
   - 선택된 시각은 원본 해상도로 다시 추출하되 긴 변은 최대 1280으로 한다.
   - 다시 생성할 때 사용자가 고른 커버(`frame`, `upload`)는 덮어쓰지 않는다.
5. 라우트: `cover`(GET, POST, PUT), `cover-candidates`(GET), `sprite`(GET)
   - PUT은 JPEG, PNG, WebP를 받고 최대 20MB다. 이미지용 content type parser를 이 모듈에서 등록하고, `sharp`로 다시 인코딩해 저장한다.
   - 이미지 응답은 `Cache-Control: private, max-age=31536000, immutable`로 보낸다. URL에 `?v=version`이 붙으므로 이미지가 바뀔 때마다 `version`을 올린다.
   - 이미지가 없으면 404로 응답한다.

## 저장 위치

파일은 `paths.coversDir`, `paths.spritesDir`에 두고 DB에는 파일 이름만 저장한다. 임시 이름으로 쓴 뒤 이름을 바꿔 불완전한 파일이 남지 않게 한다.

## 완료 조건

- 테스트: 정상 영상, 1초 미만 영상, 세로 영상, 검은 화면으로 시작하는 영상, 손상 파일, 작업 취소, 사용자 커버 유지, 재실행 시 건너뛰기
- 장면 100개 추출 시간을 측정해 보고한다. 장면마다 프로세스를 띄우는 방식과 한 프로세스에 여러 `-ss` 입력을 묶는 방식을 비교해 빠른 쪽을 쓴다.
