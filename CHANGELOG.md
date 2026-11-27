# 변경 이력 (Changelog)

완료된 제품 변경을 최신 버전부터 기록한다. 버전 증가 및 기록 기준은 [버전 관리 정책](docs/VERSIONING.md)을 따른다.

## 0.0.1 - 2026-11-27

### 추가
- TypeScript strict, React, Vite, Zod, Vitest, fast-check, ESLint 및 변경 범위 분류 기반 GitHub Actions CI 스캐폴딩
- 명명 스트림 기반 PCG32 결정적 PRNG(`pcg32-v1`) 및 참조 벡터 검증
- 포트 겔혼 fixture World Pack(`world-pack.json`)과 한국어 카탈로그(`ko-KR.json`), Zod/참조 검증기(`validate:world`)
- 출생(HHS FPG 미만 가정 또는 가정 외 보호), 월별 진행, 선택 대기 정지, 사망 및 생애 결산을 포함한 순수 엔진(`initialize`, `step`)
- 세이브 envelope, JSON 내보내기/가져오기 검증, IndexedDB/메모리 저장 어댑터
- 한국어 기본 UI 및 헤드리스 시뮬레이션 CLI(`simulate`)
