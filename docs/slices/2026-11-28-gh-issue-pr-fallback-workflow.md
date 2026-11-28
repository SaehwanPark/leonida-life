# GitHub 이슈·PR 실패 시 로컬 문서 대체 절차

- 상태: 완료
- 기준 브랜치: `main` (`e19287d`)
- 버전 판단: 문서 전용 변경, 제품 버전 유지 (`0.9.20`)
- 관련 파일: [`AGENTS.md`](../../AGENTS.md), [`로컬 이슈 안내`](../issues/README.md), [`로컬 슬라이스 안내`](README.md)

## What

`gh` 조회 또는 생성·갱신 명령이 실제로 실패할 때 GitHub 이슈/PR을 대신해 `docs/issues/`와 `docs/slices/`를 사용하는 조건, 작성 규칙, 통합·푸시 절차를 문서화한다.

## Why

GitHub 기능 제약을 사전 추측으로 판정하지 않으면서, 제한이 발생한 작업도 재현 근거·완료 조건·원격 커밋 기록을 보존하고 진행할 수 있게 한다.

## 범위와 검증 체크리스트

- [x] `AGENTS.md`에서 `gh` 실패를 제한 판정의 기준으로 삼고 이슈와 PR 기능을 별도로 판정한다.
- [x] 조회 성공 후 일치 항목이 없는 경우와 생성 실패를 구분하고, 모호한 실패의 중복 생성을 막는다.
- [x] 로컬 이슈·슬라이스의 필수 내용, 교차 링크, 커밋·푸시·머지 및 브랜치 보호 절차를 명시한다.
- [x] 기존 `docs/issues/README.md`, `docs/slices/README.md` 설명을 새 조건과 일치시킨다.
- [x] 상대 경로 링크와 문서 간 정합성을 확인한다. 제품 테스트/lint/typecheck/build는 문서 전용이므로 생략한다.

## 검증

- 변경 문서의 상대 경로 링크 확인: 통과.
- `git diff --check`: 통과.
- 제품 테스트/lint/typecheck/build: 문서 전용 변경이므로 생략.
- 이번 작업은 GitHub 이슈/PR 기록을 요구하지 않아 `gh` 이슈·PR 작업을 실행하지 않았다. 제한 판정 기준은 향후 해당 기능이 필요한 작업에 적용한다.
- `codex/local-gh-fallback-guidance` 브랜치를 원격에 push하고 fast-forward로 `main`에 반영한 뒤 `origin/main`에 push: 완료 (`030ed00`).
