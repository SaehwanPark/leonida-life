# 플레이테스트 가이드 및 베타 상태 점검 (v0.9.19)

이 문서는 이슈 #37(Audit G) 및 H1~H5(#52~#56) 후속으로, **자동화된 헤드리스/브라우저 검증**과 **실제 인간 플레이테스트**를 엄격히 구분하고, `tools/playtest.ts`의 대표 스타일 비교와 단일 요인 비교 해석 기준, 인간 테스터용 마찰 점검 체크리스트 및 공개 MVP(`1.0.0`) 전 남은 관리자 게이트를 정리한다.

- 기준 제품 버전: `0.9.19` / 엔진 버전: `0.5.14` / World Pack: `0.6.0-m6`
- 공유 비교 시드: `playtest-goal-alpha`, `playtest-goal-beta`
- 대표 8개 프로필 시드: `playtest-pg-steady`, `playtest-study-train`, `playtest-vc-migrant`, `playtest-keys-season`, `playtest-gr-path`, `playtest-kalaga`, `playtest-care-helper`, `playtest-risk-path`

## 1. 검증 범위 구분 (자동 검증 vs 미수행 인간 플레이)

- **자동 검증 완료(에이전트 실행 범위)**:
  - `npm run lint`, `npm run typecheck`, `npm run validate:world`, `npm test` (단위·속성·통합·UI 통합·단일 요인 비교·H1~H4 회귀), `npm run test:e2e` (Playwright 키보드 전용 완주·세이브 복원·반응형 뷰포트), `npm run calibrate -- --count 200 --check`, `npm run playtest`, `cd research && uv run pytest`.
  - H1~H4 이후 `npm run calibrate -- --count 200 --check` 기준: 기본 샘플러 기대 수명 `72.84세 (SE 1.21)` 대 해석적 `72.53세`, 18세 생존 `197/200 (0.985)`, 부적격 원가정 출생 `0/800`, 가정 외 보호 비율 `20/200 (0.10)`, 전체 게임 평균 수명 `72.1세` 및 4개 단일 요인 정책 비교가 모두 통과했다.
- **미수행 항목(인간 판단 영역)**:
  - **실제 인간 플레이테스트는 아직 수행되지 않았으며, 아래 시나리오의 실제 플레이 소요 시간(예상 10~15분)도 미측정 상태다.**
  - 브라우저 E2E나 헤드리스 비교를 인간 플레이 완료로 간주하지 않는다. 인간 피드백이 들어오기 전까지 대규모 UI 재작성이나 기능·콘텐츠의 추측성 확장은 진행하지 않는다.

## 2. 헤드리스 다중 생애 비교 (`npm run playtest`)

`npm run playtest`는 서로 다른 두 질문에 답하기 위해 **대표 플레이 스타일 묶음 비교(`goalComparisons`)** 와 **단일 요인 `lifeFocus` paired 비교(`singleFactorLifeFocus`)** 를 분리해 출력한다.

### 2.1 대표 플레이 스타일 묶음 비교 (`runGoalComparisonTraces`, `goalComparisons`)

`goalComparisons`는 `lifeFocus`와 함께 `savingsFocus`(`frugal`/`balanced`), `activityFocus`(`household-help`/`study`/`social`), `careerFocus`(`auto-job-search`/`prioritize-training`), `choiceMode`(`safe-legal`/`ambitious`)를 함께 바꾸는 **대표 플레이 스타일 패키지 비교**다. 따라서 이 표의 차이는 **`lifeFocus` 단일 변수의 독립 인과 효과가 아니다.**

| 비교 생애 (`goalComparisons`) | 사망 연령 | 순자산(USD) | 관계 `총/생존/깊음` | 사회 / 창의 | 주요 직접 행동 / 자격 | 미충족 목표 (`unmetGoals`) |
| --- | --- | --- | --- | --- | --- | --- |
| `alpha` `family-care` | 65세 | `$382,728` | `5 / 4 / 4` | `69% / 25%` | 돌봄 24, 자격 1 | 없음 |
| `alpha` `career-craft` | 65세 | `$217,172` | `4 / 1 / 1` | `37% / 25%` | 조정 17, 자격 0 | `no-vocational-credential-earned` |
| `alpha` `community-roots` | 65세 | `$375,737` | `9 / 7 / 8` | `100% / 98%` | 공동체 24, 자격 1 | 없음 |
| `alpha` `personal-freedom` | 65세 | `$271,226` | `5 / 3 / 4` | `31% / 82%` | 여유 20, 조정 4, 자격 1 | 없음 |
| `beta` `family-care` | 85세 | `-$133,646` | `3 / 0 / 2` | `60% / 25%` | 돌봄 30, 조정 18 | `ended-with-unpaid-arrears` |
| `beta` `career-craft` | 96세 | `-$152,447` | `3 / 0 / 1` | `37% / 25%` | 조정 18, **자격 2** | `ended-with-unpaid-arrears` |
| `beta` `community-roots` | 85세 | `-$129,255` | `6 / 2 / 4` | `100% / 99%` | 공동체 29, 조정 17 | `ended-with-unpaid-arrears` |
| `beta` `personal-freedom` | 85세 | `-$162,924` | `3 / 0 / 2` | `35% / 72%` | 여유 14, 조정 13 | `ended-with-unpaid-arrears` |

### 2.2 단일 요인 `lifeFocus` paired 비교 (`runSingleFactorLifeFocusComparison`, `singleFactorLifeFocus`)

동일 시드에서 `savingsFocus: "balanced"`, `activityFocus: "balanced"`, `careerFocus: "auto-job-search"`, `choiceMode: "safe-legal"`을 고정하고 **`lifeFocus`만** 바꿨을 때의 순수 방향 효과다.

| 비교 생애 (`singleFactorLifeFocus`) | 사망 연령 | 순자산(USD) | 관계 `총/생존/깊음` | 사회 / 창의 | 주요 직접 행동 / 자격 | 미충족 목표 (`unmetGoals`) |
| --- | --- | --- | --- | --- | --- | --- |
| `alpha` `family-care` | 65세 | `$279,873` | `5 / 3 / 4` | `96% / 90%` | 돌봄 25, 조정 3, 자격 1 | 없음 |
| `alpha` `career-craft` | 65세 | `$280,779` | `5 / 3 / 4` | `91% / 90%` | 조정 2, 자격 1 | 없음 |
| `alpha` `community-roots` | 65세 | `$280,779` | `8 / 6 / 7` | **`98%`** / `90%` | 공동체 25, 조정 2, 자격 1 | 없음 |
| `alpha` `personal-freedom` | 65세 | `$271,226` | `5 / 3 / 4` | `91%` / **`98%`** | 여유 20, 조정 4, 자격 1 | 없음 |
| `beta` `family-care` | 85세 | `-$124,145` | `3 / 0 / 2` | `99% / 95%` | 돌봄 30, 조정 19 | `ended-with-unpaid-arrears` |
| `beta` `career-craft` | 96세 | `-$188,439` | `3 / 0 / 1` | `98% / 96%` | 조정 15 | `ended-with-unpaid-arrears`, `no-vocational-credential-earned` |
| `beta` `community-roots` | 96세 | `-$188,439` | `7 / 3 / 5` | **`100%`** / `96%` | 공동체 30, 조정 15 | `ended-with-unpaid-arrears` |
| `beta` `personal-freedom` | 85세 | `-$162,924` | `3 / 0 / 2` | `97%` / **`98%`** | 여유 14, 조정 13 | `ended-with-unpaid-arrears` |

- 단일 요인 비교 해석: 포트 겔혼(`alpha`)에서는 방침 고정 상태에서 `community-roots`만 고유 관계 수(`8명`, 깊은 유대 `7명`)와 사회성(`98%`)을 키웠고, `personal-freedom`만 여유 경험 `20회`로 순자산(`$271,226`, 대비 약 `-$9,553`) 대신 창의성(`98%`)을 높였다.
- 대표 스타일 비교와의 차이: 바이스 시티(`beta`)에서 `career-craft` 스타일 패키지는 `prioritize-training` + `ambitious` 결합으로 자격 2건을 취득한 반면, `lifeFocus`만 바꾼 `singleFactorLifeFocus`에서는 `balanced` 직업 방침 유지로 `no-vocational-credential-earned`가 남았다. 즉 자격 취득 차이는 `lifeFocus` 단독이 아니라 직업·훈련 방침 결합의 결과다.

### 2.3 대표 8개 프로필 (`profiles`) 및 극단 빈곤·자산 축적 해석

H1~H4 수정 이후 대표 8개 프로필(`invariantViolations = 0`, `untranslatedIssues = 0`):

- **자산 축적 사례**: `kalaga-frontier-worker` (`port-gellhorn -> mount-kalaga`, 85세, `$731,912`, 여유 경험 23회·자격 1), `study-and-training-climb` (`port-gellhorn`, 69세, `$604,962`, `one-bedroom`, 자격 1), `stable-port-worker` (`port-gellhorn`, 72세, `$466,531`, 자가 `owned-home`, 자격 1).
- **극단 빈곤·부채 압박 사례**: `workshop-to-vice-city-migrant` (`port-gellhorn -> vice-city`, 74세, `-$162,298`, 채무 조정 33회, 전과 1, 자격 0), `high-variance-hustle` (`vice-city`, 66세, `-$1,016,945`, `ended-with-unpaid-arrears`).
- **경험 연결 한계 명시**: 위 궤적 차이는 빈곤 위기에서 채무 조정·주거 제약·돌봄 시간 압박(`240h` 예산)이, 여유 상태에서 경험·관계·자산 트레이드오프가 규칙상 실제로 작동함을 보여 주지만, **수치 차이만으로 서사의 재미나 감정적 설득력을 주장하지 않는다.** 실제 읽히는 맛과 피로도는 아래 인간 체크리스트로 확인한다.

## 3. 인간 테스터용 재현 가능한 짧은 시나리오 및 마찰 체크리스트

로컬 실행: `npm run dev` 후 브라우저에서 접속한다. (인간 실플레이 전이므로 아래 관측란은 모두 **미수행**으로 둔다.)

1. **시나리오 A — 빈곤·연체·직업 경로 확인** (시드 `leonida-001` 또는 `playtest-goal-beta`): 성인기 진입 후 직종 선택·근로·미납 발생 시 `공적 지원 신청`과 `미납·채무 조정 협의`의 결과·사유 문구가 자연스럽게 읽히는지 확인한다.
2. **시나리오 B — 시간 여력·돌봄 방식·원거리 지식** (시드 `playtest-goal-alpha`): 160h 근무/훈련 상태에서 자유 활동의 잔여 시간(`240h` 기준), `돌봄·연락 방식`(무비용 `$0` vs 지원 `$120` vs 외출 `$120`), 이주 후 타 지역 인물의 `최근 소식 없음(타 지역)` 표시와 연락/재방문 시 사망 소식 관측 흐름을 확인한다.
3. **시나리오 C — 여유 자금 기회비용·로그 압축·결산**: `여유 시간·문화·회복 누리기`의 최소 현금·유동자산·다음 달 필수 생활비 대비 `기회비용 주의` 안내, `조용한 달 요약`과 `주요 사건만` 필터, 사망 후 `생애 결산`(평생·생존·깊은 유대 구분)의 가독성을 점검한다.
4. **시나리오 D — 베타 시작·저장 복구·키보드 조작**: 마우스 없이 `Tab`, `1~9`, `Enter`, `Esc`로 인카운터를 선택·확인하고, `자동 저장 이어하기`, 슬롯 저장/삭제, 손상된 JSON 또는 구버전 가져오기 오류 복구를 점검한다.

### 베타 마찰·정성 관측 기록표 (현재 상태: **미수행**)

| 점검 영역 | 확인 초점 | 실제 소요 시간 | 상태 |
| --- | --- | --- | --- |
| 시작·자동 저장·슬롯 복구 | 첫 화면 진입, `자동 저장 이어하기`, JSON 가져오기/오류 안내 명확성 | 미측정 | **미수행** |
| 키보드 전용 접근성 | `Tab`·`1~9`·`Enter`·`Esc` 완주, 포커스 순서, 모바일 뷰포트 가독성 | 미측정 | **미수행** |
| 시간·비용·기회비용 피드백 | 240h 잔여 시간, `$0` 연락 기본값, 쿨타임, `기회비용 주의` 이해도 | 미측정 | **미수행** |
| 원거리 인물·가족·직업 서사 | 타 지역 `최근 소식 없음`·재방문 관측·자격/직업 선택·로그 요약 몰입감 | 미측정 | **미수행** |
| 정성 평가(6항목 1~5점) | 선택 흥미 / 결과 이해 / 인물 애착 / 회복감 / 페이싱 / 재플레이 의향 | — | **미수행** |

피드백은 구체적 재현 시드(`seed`, 연령, 탭/선택지)와 함께 GitHub 이슈로 등록하고, 대규모 UI 개편 대신 확인된 마찰만 소규모 패치 슬라이스로 반영한다.

## 4. 공개 MVP(`1.0.0`) 전 필수 인수 조건 및 관리자 판단 게이트

- **완료(코드·자동 검증, v0.9.19 / 엔진 `0.5.14`)**:
  - 0세 조건부 출생, 240시간 시간 예산(자유 행동 및 분기 `lifeFocus` 이월), 고용/자격 단일 계약, 인카운터 공정 경합·후속 예약.
  - H1~H4 완료: 사망 월 최종 정산·전 가구 미성년 보호·성인 자녀 전환(`0.5.11`), 개인/가구 장부 단일화 및 NPC 세율/생활비 동등(`0.5.12`), 자유 행동·분기 시간 누적 및 UI 비용/기회비용 안내(`0.5.13`), 원거리 미관측 지식과 결산/도구 관계 수 일치(`0.5.14`), 세이브 스키마 6(`0.5.0`~`0.5.13` 호환).
- **남은 관리자 판단 게이트(자동화 대체 불가)**:
  1. **실제 인간 플레이테스트 수행 및 피드백 수렴**: 위 섹션 3의 시나리오·체크리스트 기반 실플레이 후 균형/서사/UX 소규모 개선 이슈 선별.
  2. **실증 파이프라인 범위 판단**: 현재 2008 HHS FPG와 CDC 2010 US Table 1은 실증 연결되었으나 카운티 미시소득/가구 분포(ACS PUMS) 및 세부 이주·직업 분포는 설계 대리값으로 유지할지 보강할지 결정.
  3. **공개 출시 및 권리·라이선스 최종 승인**: `1.0.0` 공개 릴리즈 승인과 제3자 세계관(`Leonida`)·데이터 배포 조건 검토.
