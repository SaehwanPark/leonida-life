# MCP AI 테스트플레이 실행 보고

- 상태: 완료
- 기준 브랜치: `main` (`37edf85`)
- 버전 판단: 제품 버전 유지 (`0.9.20`); 게임 규칙·런타임 변경 없음
- 관련 문서: [`플레이테스트 가이드`](../PLAYTEST_GUIDE.md), [`AI 테스트플레이 스킬`](../../.agents/skills/ai-playtest/SKILL.md)

## What

가이드의 계획된 시나리오 A–D를 구현된 stdio MCP로 실제 플레이하고, MCP trace와 Computer Use 화면 관측을 `docs/reports/`에 기록한다.

## Why

MCP 도구 구현 검증에서 다루지 못한 실제 생애 선택·자원·저장 복구 흐름을 사용자가 정한 테스트 경계로 확인한다. AI 플레이 결과를 인간의 정성 평가로 해석하지 않는다.

## 범위와 방법

- A: `playtest-goal-beta`의 빈곤·직업·공적 지원·연체 경로.
- B: `playtest-goal-alpha`의 성인 시간 예산, 세 돌봄 방식, 이주 및 원거리 관계 재관측.
- C: 자산 축적 시드의 여유 경험 행동, 로그 필터, 사망 결산.
- D: MCP 저장 내보내기·가져오기·재현성과 브라우저 키보드·슬롯·오류 UI.
- 게임 엔진/콘텐츠/UI/package 설정은 수정하지 않는다. `tools/`의 MCP 전용 플레이 스크립트와 결과 문서만 추가한다.
- 정확한 선택·도구 인수·관측 상태는 JSON trace에, 실행 조건·판정·한계는 Markdown 보고서에 남긴다.

## 검증 체크리스트

- [x] MCP stdio에서 A–C를 지정 시드로 실제 진행하고 주요 계약 결과를 기록한다.
- [x] D의 MCP 저장 복원 재현성과 브라우저 Computer Use 키보드·저장 슬롯·손상 JSON 안내를 관찰한다.
- [x] [`테스트플레이 결과 보고서`](../reports/2026-11-28-ai-playtest.md)와 [재현 trace](../reports/2026-11-28-ai-playtest-trace.json)를 작성한다.
- [x] 변경 범위가 플레이 스크립트·문서에 한정됐는지 확인하고, 제품 버전은 유지한다.

## 결과

- A–D를 구현된 MCP stdio 클라이언트로 실행했다. B의 시각·키보드 하위 시나리오는 Computer Use로 브라우저에서 확인했다.
- 전체 관측, 도구 인수, 선택 ID, 결과 상태는 결과 보고서와 JSON trace를 참조한다. 저장 JSON 본문은 trace에 넣지 않고 길이와 SHA-256만 기록한다.
- `npm run typecheck` 및 `npx eslint tools/run-ai-playtest.ts` 통과. 전체 제품 테스트/build는 게임 런타임을 변경하지 않은 이번 플레이테스트 범위 밖이라 실행하지 않았다.
- 제품 버전은 `0.9.20`으로 유지했다. 인간의 비동기 정성 피드백은 이번 실행에서 수집하지 않았다.
