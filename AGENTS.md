<!-- ACM_GOVERNANCE_START -->
# Agent Context Memory (ACM) 열람 규칙
- [활성화 가드] 워크스페이스에 `.agents/acm/config.json`이 존재할 때만 ACM을 적용한다. 파일이 없으면(로컬 미설치) 이 블록을 완전히 무시하고(`acm` 명령 실행, `.agents/acm/` 생성, 임의 자동 설치 금지) 프로젝트 고유 규칙만 따른다.
- [필수 열람] `.agents/acm/config.json`이 존재하면 작업 전 [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md)의 상단 마커 블록(`ACM_GOVERNANCE_END` 마커까지, 처음 12줄 이내)만 열람하고 그 규칙을 따른다. 블록 아래 상세 규격(Canonical Spec)은 블록에 명시된 조건에서만 해당 절을 열람한다.
<!-- ACM_GOVERNANCE_END -->

# 프로젝트 규칙
- [ACM 실행 명령] 이 프로젝트에서 ACM CLI는 `acm` 대신 `npx agent-context-memory <명령>`으로 실행한다. ACM 거버넌스 문서에 `acm <명령>`으로 적힌 것도 동일하게 바꿔 실행한다. 이 장비의 전역 `acm`은 개발 중인 로컬 소스에 연결되어 있고, 이 프로젝트는 `node_modules`에 설치된 정식 배포본을 사용한다.
