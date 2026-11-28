# 보호 전환 주거 라벨 현지화

관련 GitHub 이슈: [#62](https://github.com/SaehwanPark/leonida-life/issues/62)

## What / How / Why

- **What:** #62. 보호자 상실 뒤 친족·위탁 보호로 옮긴 가구의 주거 라벨을 UI와 MCP에서 정상 표시하고 기존 저장을 복원한다.
- **How:** 전이 상태는 카탈로그에 이미 정의된 `housing.kinship.home` / `housing.foster.home` 키를 사용한다. 현재 저장과 세이브에서 쓰이던 `housing.kinship` / `housing.foster` 키는 한국어 별칭으로 유지한다. 런타임 전이 회귀, 세이브 호환성, 브라우저/MCP 표시를 검증한다.
- **Why:** 보호 전이는 `LANG-01`, `EVT-02`, `MCP-01`의 필수 표시 경계를 통과해야 한다. 누락 키는 보호 상태가 성립한 뒤 UI와 MCP 상태 조회를 모두 실패하게 한다.

## 범위와 계약

- 관련 계약: `LANG-01`, `EVT-02`, `MCP-01`, 미성년 보호 전이 및 `SAVE-01`의 기존 저장 보존.
- 범위: 동적 보호 전이의 정식 주거 키, 과거 주거 키 별칭, 0.5.14 저장의 호환 복원, UI/MCP 렌더링 회귀.
- 제외: 보호 전이의 자격·보호자 배정·가구 자원·시간 규칙 변경, World Pack 및 저장 구조 변경.
- 버전 판단: 제품 patch를 `0.9.21`로 올린다. 상태 전이 수정에 따라 엔진은 `0.5.15`로 올리고 `0.5.14` 저장을 호환 목록에 추가한다. World Pack `0.6.0-m6` 및 save schema `6`은 유지한다.

## 완료 조건

- [x] `ux-audit-10`, `ux-audit-110`에서 보호 전이 뒤 가구와 주거 라벨이 UI/MCP에서 표시되고 진행/선택이 계속된다.
- [x] 새 위탁·친족 보호 상태가 정식 카탈로그 키를 사용하고 보호 전이가 로그에 한 번만 기록되며 미성년 보호자·가구 불변조건을 유지한다.
- [x] `housing.foster`와 `housing.kinship`를 포함하는 0.5.14 저장을 가져와 같은 한국어 라벨과 현재 선택/진행 상태를 복원한다.
- [x] 관련 단위·통합·MCP 및 브라우저 검증을 수행하고 제품 문서/버전을 동기화한다.

## 검증 기록

- 시작 기준: `main` `6d06c92` (`0.9.20`, 2026-11-28). 기준은 GitHub #62에 기록된 시드와 도구 순서다.
- 재현: stdio MCP에서 `start_life({seed:"ux-audit-10"})` → `advance_life({maxMonths:120})` → `get_state({})`가 `Missing Korean catalog key: housing.foster`로 실패했다. #62의 `ux-audit-110` trace는 같은 흐름에서 `housing.kinship`으로 실패했다.
- 회귀 확인: 두 시드의 MCP 시작/120개월 진행/상태/주요 기록 조회에서 보호 주거 라벨과 보호자 관계가 반환되고 전이 로그가 각각 한 번만 남는다. schema 6·엔진 0.5.14·과거 주거 키를 넣은 저장을 MCP와 UI에서 복원해 동일한 선택 대기 상태와 주거 표기를 유지하고 선택 또는 진행을 이어갔다. 엔진 직접 검증에서 보호자 참조, 가구 소속 및 전체 상태 불변조건도 두 시드 모두 통과했다.
- Computer Use: `ux-audit-10`으로 출생 → 다음 선택까지 진행 → 가구/관계 열기 → 생애 기록으로 복귀. 2010년 10월(2세 7개월)에 `위탁 가정 주택`, 보호자와 가족 관계가 보였고 원래 두 선택지가 유지됐다. 시각 확인은 기본 뷰포트에서 수행했다. 친족 경로는 양 시드 UI 회귀 및 MCP에서 확인했다.
- 검증 결과: `npm run lint`, `npm run typecheck`, `npm run validate:world`(467개 한국어 키), `npm test`(19개 파일·123개 테스트 통과), `npm run build`, `npm run test:e2e`(2건 통과), `git diff --check`, 실제 stdio MCP 두 시드 smoke 통과.
- 명세→코드/테스트 감사: `LANG-01` 누락 키 없이 정상 표시, `EVT-02` 선택 대기와 RNG가 세이브로 유지, `MCP-01` 정상 조회와 진행, `SAVE-01` 호환 엔진의 저장 복원, 미성년 보호 전이의 보호자/가구 참조를 검증했다. 코드→명세 감사에서도 변경은 주거 표시 키만 바로잡으며 보호 자격·자원·RNG 순서를 바꾸지 않는다. 따라서 제품 patch `0.9.21`, 상태 전이 버그 수정에 따른 엔진 patch `0.5.15`, schema `6`·World Pack `0.6.0-m6` 유지가 서로 일치한다.
- 한계: Computer Use는 위탁 시드에서 확인했고 친족 시드는 같은 UI 경로의 자동 회귀와 MCP trace로 확인했다. UI 확대/반응형 레이아웃이나 사람 대상 마찰 검증은 이 라벨 수정 범위에 포함하지 않는다. 빌드 경고로 500 kB 초과 청크가 보고됐으나 빌드는 성공했다.
## 전달 상태

- 구현 커밋: `9bf7d1f`; 원격 브랜치에 푸시했다.
- PR: [#68](https://github.com/SaehwanPark/leonida-life/pull/68), 2026-11-28에 `main`의 `211f220`으로 squash 머지했다.
- 이슈: [#62](https://github.com/SaehwanPark/leonida-life/issues/62)를 PR 병합과 함께 닫았다.
- 슬라이스 전용 브랜치는 병합 시 삭제됐다. 이 최종 상태 기록만 문서 전용 커밋으로 `main`에 추가한다.
