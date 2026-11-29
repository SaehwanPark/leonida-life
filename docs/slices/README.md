# 개발 슬라이스 기록

필요한 GitHub PR 생성·갱신이 `gh`에서 실패하면 이 디렉터리가 PR의 제안·검증·완료 요약을 대신한다. 실패를 추정만으로 판정하지 않는다. 각 파일은 What/How/Why, 관련 이슈, 범위, 관찰 가능한 완료 조건, 버전 판단, 검증 결과, 알려진 한계, 원격 푸시와 머지 상태를 기록한다. 자세한 판정과 전환 절차는 [`AGENTS.md`](../../AGENTS.md#github-이슈pr-명령-실패-시-로컬-문서-대체-워크플로)를 따른다.

파일명은 `YYYY-MM-DD-short-title.md`를 사용한다. 미완료 슬라이스를 먼저 갱신하고 중복 구현을 피한다. 사용자 테스트에서 발견한 개별 결함은 [`docs/issues/`](../issues/README.md)에 기록하고 이곳에는 해당 결함을 처리하는 구현 슬라이스를 연결한다.

- [MCP 기반 AI 테스트플레이](2026-11-28-mcp-ai-playtest.md)
- [GitHub 이슈·PR 실패 시 로컬 문서 대체 절차](2026-11-28-gh-issue-pr-fallback-workflow.md)
- [보호 전환 주거 라벨 현지화](2026-11-28-protection-housing-localization.md)
- [생애 기록·선택을 유지하는 반응형 패널](2026-11-28-responsive-life-panels.md)
- [Zod·Vitest 의존성 보안 권고 수정](2026-11-28-dependency-advisory-remediation.md)
- [타이틀·이어하기·저장 관리 흐름](2026-11-28-title-save-management.md)
- [출생 조건 미리보기와 확정 전 리롤](2026-11-28-birth-preview-reroll.md)
- [사망 후 생애 결산과 재열람 경로](2026-11-28-death-summary-paths.md)
- [시간 진행과 직접 행동 발견성](2026-11-28-time-action-discovery.md)
