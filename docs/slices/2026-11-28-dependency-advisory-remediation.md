# Zod·Vitest 의존성 보안 권고 수정

## What / How / Why

- **What:** 열린 로컬 P1 기록 [기존 Zod/Vitest npm audit 권고](../issues/2026-11-28-existing-npm-audit-advisories.md)를 처리한다. 제품 Zod 3 경로의 High 메모리 고갈 권고와 Vitest 3 계열의 Critical/Moderate 권고를 수정한다.
- **How:** 애플리케이션 스키마 호출부를 확인한 뒤 Zod 4의 공개 API로 호환되게 갱신하고, 검증된 `vitest` 4.1.12로 테스트 런타임을 올린다. 강제 override 없이 lockfile을 재생성하고 제품·전체 audit와 기존 계약 테스트를 수행한다.
- **Why:** `npm audit --omit=dev`는 저장/가져오기 및 월드 검증에서 쓰는 `zod@3.25.76`의 High 권고를, 전체 audit는 `vitest@3.2.7` 경로의 두 Critical과 두 Moderate 권고를 확인했다. 제품 입력 검증과 개발/CI 테스트 실행기 모두의 영향 범위를 제거해야 한다.

## 범위와 계약

- 범위: root `zod`와 `vitest` 버전, npm lockfile, Zod 검증 계약 회귀, audit 상태, 버전·변경 이력 및 이 로컬 이슈 기록.
- 제외: 저장 envelope/schema 필드 및 정규화 의미, 엔진 규칙·난수·World Pack 변경, 보안 권고와 관계없는 의존성 일괄 갱신.
- 관련 계약: `SAVE-01`, `LANG-01`, `LIFE-01`; 저장된 JSON, 월드 데이터는 런타임에서 신뢰하지 않는 입력이다.
- 버전 판단: 의존성 보안 수정과 검증 호출 경로 변경이므로 제품 patch `0.10.1`. 엔진 `0.5.15`, World Pack `0.6.0-m6`, save schema `6`은 동작 의미가 유지되면 그대로 둔다.
- 증거 출처: [Zod GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), [Vitest GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9), [Vitest GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8), [Tinypool GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr).

## 완료 조건

- [x] Zod 4의 수정된 배열 검증 경로로 저장·월드 스키마 계약 테스트가 유지된다.
- [x] Vitest 런타임과 전체 의존성 트리에서 열린 Moderate/Critical 권고를 제거한다.
- [x] `npm audit --omit=dev` 및 `npm audit`가 취약점을 보고하지 않는다.
- [x] lint, typecheck, 전체 테스트, build, 월드 검증과 UI/E2E 검증이 통과한다.
- [x] 버전, CHANGELOG, local issue 색인과 이 슬라이스의 검증·머지 상태를 동기화한다.

## 검증 기록

- 시작 기준: `main` `88ae009`, 제품 `0.10.0` (2026-11-28); 열린 GitHub P1 UX 이슈보다 local issue의 P1 보안 권고를 우선 처리한다.
- 시작 재현: `npm audit --omit=dev`는 zod High 1건, `npm audit`는 moderate 1건, high 1건, critical 2건을 보고했다. 설치된 direct packages는 Zod `3.25.76`, Vitest `3.2.7`이다.
- 구현: root `zod`를 `4.6.7`, `vitest`를 `4.1.12`로 갱신하고 MCP 도구도 별도 `zod4` alias 대신 root Zod를 사용한다. 강제 override는 두지 않았다. 기존 schema shapes/constraints는 유지하고 Zod 4의 deprecation 경고에 맞춰 refinement option 네 곳을 `message`에서 `error`로 변경했다.
- 계약 감사: `z.record`는 모두 문자열 키이고 기존 스키마 호출에서 제거된 Zod 3 전용 error API는 없었다. 저장 envelope 필드 및 schema 6, 월드 데이터의 의미는 유지됐다. `npm audit` 트리에서 기존 vulnerable Zod 3, Vitest 3, `tinypool`은 더 이상 설치되지 않는다.
- 검증 통과: `npm run lint`, `npm run typecheck`, `npm test` (19개 파일, 123개 테스트), `npm run build`, `npm run validate:world` (467개 한국어 키), `npm run test:e2e` (2개), `npm audit --omit=dev`, `npm audit` (각 0 vulnerabilities). 보안 취약점 재현 PoC를 실행하지 않고 advisory의 patched versions, 설치 트리, 기존 입력 계약 테스트로 수정 여부를 확인했다.
- 빌드 경고: Zod의 `@__PURE__` 주석 위치 경고 2건과 기존 번들 500 kB 초과 경고는 오류가 아니며 build는 통과했다. npm install은 승인되지 않은 의존성 install script를 실행하지 않았다는 경고를 내지만 테스트/build 성공을 확인했다.
- 버전: 제품 `0.10.0` → `0.10.1`; 엔진 `0.5.15`, World Pack `0.6.0-m6`, save schema `6` 유지.
- 완료 상태: PR [#70](https://github.com/SaehwanPark/leonida-life/pull/70)이 2026-11-28에 `main`으로 병합됐다 (`b345962`). 관련 로컬 P1 이슈를 해결 완료로 기록했다.
