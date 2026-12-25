# 병렬 작업 안내

영상의 커버와 스프라이트를 만들어 관리하고 중복 영상을 찾는 로컬 웹앱이다. 이 문서와 자기 태스크 문서만 읽으면 착수할 수 있다.

## 확정된 방침

- 이 PC에서만 접속하는 로컬 웹앱이다. 서버는 `127.0.0.1`에만 연다.
- 원본 영상은 읽기만 한다. 예외는 사용자가 직접 고른 파일을 휴지통으로 보내는 기능(T4)과 중복 목록에서 사용자가 선택하고 삭제를 확정한 파일을 즉시 영구 삭제하는 기능(T8)이다.
- 생성물은 데이터 폴더(`%LOCALAPPDATA%\thumb-video-manager`)에 둔다. 이미지(커버, 스프라이트, 얼굴)는 사용자가 설정에서 다른 폴더로 옮길 수 있으므로 `deps.paths`로만 접근한다.
- 재생은 PC의 기본 플레이어가 맡는다. 변환 스트리밍은 만들지 않는다.
- Stash(AGPL-3.0)는 동작 원리만 참고한다. 코드를 가져오거나 옮겨 적지 않는다.

## 트랙

| 트랙 | 태스크 | 수정할 수 있는 경로 | 선행 |
|---|---|---|---|
| T0 공용 기반 | TSK-Z6XA8Z | 아래 "동결 파일" | - |
| T1 폴더 스캔 | TSK-KB99BX | `apps/server/src/modules/library` | T0 |
| T2 커버, 스프라이트 | TSK-FWA47B | `apps/server/src/modules/media` | T0 |
| T3 중복 검사 | TSK-AJBC4R | `apps/server/src/modules/dedupe` | T0 |
| T3-1 중복 검사 결함 수정 | TSK-WYT5XS | `apps/server/src/modules/dedupe` | T3 |
| T4 시스템, 설정 | TSK-DG2362 | `apps/server/src/modules/system`, `apps/web/src/features/settings` | T0 |
| T5 영상 목록 화면 | TSK-A4VXVB | `apps/web/src/features/library` | T0 |
| T6 중복 비교 화면 | TSK-GPC6MB | `apps/web/src/features/duplicates` | T0 |
| T7 통합 검증 | TSK-AANQM3 | `tests/e2e` | T1~T6, T3-1 |
| T8 중복 영상 선택 영구 삭제 | TSK-K71JPG | `apps/server/src/modules/system`, `apps/web/src/features/duplicates`, 동결 파일(사용자 승인) | T7 |
| T9 Windows 실행 파일 | TSK-W8DBEF | `apps/desktop`, 동결 파일(사용자 승인) | T7 |
| T10 그룹 | TSK-M492J2 | `apps/server/src/modules/groups`, `apps/web/src/features/groups`, 동결 파일(사용자 승인) | T7 |
| T12 인물 | TSK-GDFH6P | `apps/server/src/modules/people`, `apps/web/src/features/people`, 동결 파일(사용자 승인) | T10 |

T2~T6은 동시에 진행할 수 있다. 상세는 `docs/tasks/T<번호>-*.md`에 있다.

## 규칙

1. **점유:** 시작할 때 `npx agent-context-memory task update <TSK> --status=in_progress --owner=<에이전트 이름>`을 실행한다. 이미 다른 owner가 있으면 다른 태스크를 고른다.
2. **경로:** 자기 경로 밖의 파일은 수정하지 않는다. 다른 모듈의 내부 파일도 import하지 않는다. 모듈끼리는 `core/contracts.ts`의 인터페이스로만 만난다.
3. **동결 파일:** `package.json`, `package-lock.json`, `tsconfig*.json`, `packages/shared`, `apps/server/src/{app,main}.ts`, `apps/server/src/core`, `apps/web/src/{app,api,components}`. 변경이 꼭 필요하면 고치지 말고 무엇이 왜 필요한지 사용자에게 보고한다. 필요한 패키지는 미리 설치해 두었다.
4. **항상 import 가능한 상태 유지:** `app.ts`가 모든 모듈을 불러오므로 한 모듈이 깨지면 다른 트랙의 테스트도 실패한다. 새 파일을 먼저 완성하고 `index.ts` 연결은 마지막에 한다.
5. **공용 함수 이름 유지:** `index.ts`가 내보내는 이름과 형식은 바꾸지 않는다.
6. **완료:** 검증 결과를 보고하고 `in_progress`를 유지한다. 사용자가 완료를 확인한 뒤에만 `ready`로 바꾼다.

## 실행과 검사

```
npm run dev:server      # http://127.0.0.1:24870
npm run dev:web         # http://127.0.0.1:5173 (/api는 서버로 전달)
npm run typecheck
node --test "apps/server/src/modules/<모듈>/*.test.ts"
```

- 동시에 서버를 띄울 때는 `TVM_PORT`와 `TVM_DATA_DIR`을 트랙마다 다르게 준다. 웹 개발 서버도 같은 `TVM_PORT`를 읽는다.
- Node 24가 TypeScript를 직접 실행한다. `enum`, `namespace`, 생성자 매개변수 속성은 쓸 수 없고 import에는 `.ts` 확장자를 붙인다.

## 자주 쓰는 공용 기능

- `core/testing.ts`의 `createTestApp(t)`: 임시 폴더에 앱을 띄운다. `makeVideo(이름, {source, seconds, size, args})`로 시험용 영상을 만들고, `overrides`로 의존성을 가짜로 바꾼다.
- `deps.ffmpeg.run(tool, args, {signal, timeoutMs})`: 동시 실행 수가 설정값으로 제한된다. `child_process`로 ffmpeg를 직접 실행하지 않는다.
- `deps.jobs.enqueue(type, label, run, key)`: 작업은 한 번에 하나씩 실행된다. 긴 작업은 `ctx.signal`을 확인하고 `ctx.progress`로 진행률을 알린다.
- `core/db.ts`의 `transaction(db, fn)`: 동기 함수만 받는다.
- `core/errors.ts`의 `HttpError(상태, 메시지)`: 메시지가 화면에 그대로 나오므로 사용자가 이해할 문장으로 쓴다.
- DB 스키마는 `core/db.ts`에 있고 모든 트랙의 테이블이 이미 있다.
