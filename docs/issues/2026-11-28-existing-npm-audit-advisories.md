# 기존 npm audit 권고: Zod 및 Vitest 계열

- 상태: 열림, 별도 평가 필요
- 우선순위: P1 (제품 의존성 High 권고 포함)
- 발견 날짜: 2026-11-28
- 관련 슬라이스: [MCP 기반 AI 테스트플레이](../slices/2026-11-28-mcp-ai-playtest.md)

## 기대 결과

프로젝트 의존성 트리는 npm 보안 권고의 영향을 받지 않는 버전을 사용하거나, 영향과 적용 범위를 명시적으로 평가한다.

## 실제 결과

- `npm audit --omit=dev`는 제품 의존성 `zod@3.25.76`에 대해 High 권고 `GHSA-mrhx-c7xc-m3w5`를 반환한다. 같은 Zod 버전은 이 슬라이스 시작점인 `origin/main`의 lockfile에도 존재했다.
- 전체 `npm audit`는 기존 테스트 의존성 `vitest@3.2.7`, `@vitest/mocker`, `tinypool`의 Moderate 1건 및 Critical 2건도 보고한다. 이 패키지들은 개발 의존성이다.
- 이번 MCP 기능의 SDK와 MCP 스키마 전용 `zod4@4.6.7`는 별도 개발 의존성이다. 새 MCP 도구는 해당 Zod 4 별칭을 사용하고 게임의 기존 Zod 3 저장/콘텐츠 스키마는 변경하지 않았다.

## 재현

```sh
npm audit --omit=dev
npm audit
```

## 해결 완료 조건

제품 저장/콘텐츠 경계와 테스트 실행기를 포함하는 별도 의존성 갱신 슬라이스에서 호환 가능한 수정 버전을 확인하고 전체 계약 테스트로 검증한다. Zod의 주 버전 변경은 코드 호환성을 확인하지 않은 채 `npm audit fix --force`로 적용하지 않는다.
