# 기존 npm audit 권고: Zod 및 Vitest 계열

- 상태: 해결 완료
- 우선순위: P1 (제품 의존성 High 권고 포함)
- 발견 날짜: 2026-11-28
- 해결 날짜: 2026-11-28
- 해결 PR: [#70](https://github.com/SaehwanPark/leonida-life/pull/70) (병합 커밋 `b345962`)
- 관련 슬라이스: [Zod·Vitest 의존성 보안 권고 수정](../slices/2026-11-28-dependency-advisory-remediation.md)

## 기대 결과

프로젝트 의존성 트리는 npm 보안 권고의 영향을 받지 않는 버전을 사용하거나, 영향과 적용 범위를 명시적으로 평가한다.

## 기준 시점 실제 결과

- `npm audit --omit=dev`는 제품 의존성 `zod@3.25.76`에 대해 High 권고 `GHSA-mrhx-c7xc-m3w5`를 반환한다. 같은 Zod 버전은 이 슬라이스 시작점인 `origin/main`의 lockfile에도 존재했다.
- 전체 `npm audit`는 기존 테스트 의존성 `vitest@3.2.7`, `@vitest/mocker`, `tinypool`의 Moderate 1건 및 Critical 2건도 보고한다. 이 패키지들은 개발 의존성이다.
- 이번 MCP 기능의 SDK와 MCP 스키마 전용 `zod4@4.6.7`는 별도 개발 의존성이다. 새 MCP 도구는 해당 Zod 4 별칭을 사용하고 게임의 기존 Zod 3 저장/콘텐츠 스키마는 변경하지 않았다.

## 해결 결과

- root 제품 의존성을 `zod@4.6.7`로, 테스트 런타임을 `vitest@4.1.12`로 갱신했다. MCP 도구도 별도 `zod4` alias 대신 root Zod를 사용해 취약 버전을 포함한 Zod 3 복사본을 제거했다.
- 콘텐츠·저장 스키마의 제약 및 envelope/save schema 6 필드는 변경하지 않았다. Zod 4 API와 lint에 맞춰 네 개 refinement 문구 옵션을 `message`에서 `error`로 옮겼다.
- `npm audit --omit=dev` 및 전체 `npm audit` 모두 `found 0 vulnerabilities`를 반환했다. 회귀·검증 결과는 [완료 슬라이스](../slices/2026-11-28-dependency-advisory-remediation.md)에 기록한다.

## 재현

```sh
npm audit --omit=dev
npm audit
```

## 해결 완료 조건

- [x] 제품 저장/콘텐츠 경계와 테스트 실행기의 호환 버전을 검증하고 갱신한다.
- [x] 전체 계약 테스트 및 제품/전체 `npm audit`를 통과한다.
- [x] Zod 4를 일반 호환 API 호출부로 적용하고 강제 override 없이 유지한다.
