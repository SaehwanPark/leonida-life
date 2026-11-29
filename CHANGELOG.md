# 변경 이력 (Changelog)

완료된 제품 변경을 최신 버전부터 기록한다. 버전 증가 및 기록 기준은 [버전 관리 정책](docs/VERSIONING.md)을 따른다.

## 0.14.0 - 2026-11-28
- 연령별 시간 진행과 직접 행동 발견성 개선 (#66): 아동기와 성인기의 권장 진행 간격을 기본 버튼으로 제공하고 대체 시간 단위, 생활 방침, 추가 성인 행동 및 행동별 시간·비용·가능 여부를 접힌 키보드 조작 패널에서 찾을 수 있게 했다. 실제 경과 개월과 선택 대기·사망·요청 기간 상한 도달 이유를 알린다. 기존 엔진 정지 경계와 모델·RNG·저장 계약은 유지한다.

## 0.13.0 - 2026-11-28
- 사망 직후 생애 결산과 기록·재플레이 경로 (#67): 조기/성인 종료 시 결산 제목에 초점을 두고 실제 출생·이정표·관측된 인연을 확인한다. 조기 사망에는 성인기 학력·고용을 표시하지 않으며 개인 현금·저축·채무, 가구 현금, 개인·가구 미납금 합계를 구분한다. 타이틀과 출생 후보에서 종료 결산을 다시 열고 종료 자동 저장을 복원할 수 있다. 새 생애 확정 전 종료 기록을 재열람할 수 있으며 이름 저장 슬롯과 JSON 백업은 유지한다. 엔진·World Pack·저장 식별자는 변경하지 않았다.

## 0.12.0 - 2026-11-28
- 출생 조건 미리보기와 확정 전 재추첨 (#65): 이름·날짜·지역, 원가정의 가구 소득/FPG 또는 보호양육의 보호 배치, 가구 예산 조건을 확인하고 원하는 0세 후보를 고를 수 있다. 재추첨·취소는 기존 세션과 저장을 보존하며, 수락한 후보의 초기 상태를 그대로 저장하고 시작한다. 엔진·World Pack·세이브 스키마와 RNG 알고리즘은 유지한다.

## 0.11.0 - 2026-11-28
- 타이틀·이어하기·저장 관리 흐름 (#64): 타이틀에서 새 인생, 자동 저장 이어하기, 저장 관리를 분리하고 시작 취소·현재 세션 복귀를 지원한다. 새 인생과 선택한 저장은 자동 저장 성공 후 활성화하며 슬롯 덮어쓰기·삭제를 확인한다. 한국어 실패 안내와 JSON 백업/복구를 정비했다.

## 0.10.1 - 2026-11-28
- 검증 의존성 보안 권고 수정: 제품 입력 검증을 수정된 `zod` `4.6.7`로 올리고 기존 콘텐츠·저장 스키마 계약 테스트를 유지했다. 테스트 런타임을 `vitest` `4.1.12`로 갱신해 기존 Zod High 및 Vitest/tinypool Moderate·Critical audit 권고를 제거했다. 엔진·World Pack·save schema는 변경하지 않았다.

## 0.10.0 - 2026-11-28
- 반응형 정보 패널과 생애 기록 유지 (#63): 넓은 화면은 인물 요약·현재 선택과 생애 기록·상세 정보의 3열로 배치하고, 좁은 화면은 현재 행동을 먼저 표시한다. 상세 조회 중에도 미해결 선택과 기록을 유지하며 Escape로 연 상세 탐색 버튼에 초점을 돌린다. 상세 탐색 중 플레이 단축키는 선택 상태를 바꾸지 않는다.

## 0.9.21 - 2026-11-28
- 보호 전환 후 주거 표시 및 기존 저장 복원 수정 (#62): 보호 가구가 카탈로그의 정식 위탁·친족 주거 키를 사용하고 이전 키도 번역하도록 보완했다. 0.5.14/schema 6 저장을 호환 복원하며 엔진을 `0.5.15`, 제품을 `0.9.21`로 갱신했다.

## 0.9.20 - 2026-11-28
- MCP stdio 서버를 추가해 AI 에이전트가 결정적 시드로 생애 시작, 상태 확인, 시간 진행, 인카운터 선택, 방침·직접 행동·이동, 로그 조회 및 저장 복원까지 실제 엔진 계약으로 수행할 수 있게 했다. 연결별 게임 상태는 휘발성이며 정상 상태 조회는 숨은 난수와 미관측 정보를 노출하지 않는다.
- 재현 가능한 MCP 플레이 절차와 검증 범위를 문서화했다. 기능·논리는 MCP, 화면 동작은 Computer Use로 점검하며 인간 마찰 피드백은 비동기 보조 관측으로 기록한다.

## 0.9.19 - 2026-11-28
- 베타 평가 범위 정리·단일 요인 방향 비교·인간 플레이 게이트 정비 (#56):
  - `tools/playtest.ts`에 `balanced/balanced/auto-job-search/safe-legal` 방침을 고정한 채 `lifeFocus`만 변경하는 `runSingleFactorLifeFocusComparison`과 `meta` 비교 설명을 추가하고, 기존 `runGoalComparisonTraces`가 대표 플레이 스타일 묶음 비교임을 명시해 두 해석을 분리(`tests/simulation/playtest.test.ts`에 단일 요인 계약 테스트 추가; 엔진 `0.5.14` 유지, 제품 `0.9.19`).
  - [플레이테스트 가이드 및 베타 점검](docs/PLAYTEST_GUIDE.md) 및 [README.md](README.md)에 H1~H4 이후 재실행한 8개 대표 프로필·스타일/단일 요인 비교·`calibrate --count 200 --check` 결과를 기록하고, 인간 플레이테스트 미수행 상태와 5영역 마찰 점검 체크리스트·공개 MVP(`1.0.0`) 관리자 판단 게이트를 정리.

## 0.9.18 - 2026-11-28
- 원거리 인물 지식과 관계 행동·생애 결산 일관성 정비 (#55):
  - `Relationship`에 관측 상태(`knownSurvival`, `lastObservedMonth`)와 공통 관측 계약(`isLocallyObservableTarget`, `getRelationshipObservationState`, `isRelationshipTargetKnownAlive`, `recordRelationshipObservation`)을 도입해, 타 지역·휴면 상태의 미관측 사망이 UI 대상 목록이나 `nurture-relationship`·분기 `family-care`·예약 인카운터에서 사전에 누출되지 않도록 통일(엔진 `0.5.14`, 제품 `0.9.18`).
  - 타 지역의 미관측 고인에게 연락(`nurture-relationship`)하거나 분기 `family-care` 근황 확인 또는 해당 지역 재방문(`applyFamilyRegionMigration`) 시 RNG 소비와 현금 지출(`gift-support` 포함 `$0`) 없이 명시적으로 사망 사실을 관측·기록하고(`lifeAction.nurtureRelationship.remoteDeceased`, `npc-died`), 이후 관계 탭·선택기에서 일관되게 반영되도록 개선.
  - `LifeSummary`와 `tools/playtest.ts` 및 UI 결산에서 `relationshipCount`(플레이어의 평생 고유 인물 수, 고인 포함), `livingRelationshipCount`(종료 시점 생존 인물 수), `closeRelationshipCount`(깊은 유대 수)를 일치시켜 다수 NPC 간 edge나 역방향 edge가 중복 집계되지 않도록 수정하고 세이브 스키마 6(`0.5.0`~`0.5.13` 호환)을 동기화.

## 0.9.17 - 2026-11-28
- 개인 목표 행동 시간 예산 누적·분기 방향 시간 검증·UI 비용·여력 안내 추가 (#54):
  - `GameState.discretionaryHoursUsedThisMonth`와 `calculateMonthlyTimeBudget(..., discretionaryHoursUsed)`를 연결해 동일 월 내 직접 행동(`nurture-relationship` 10h, `community-engagement` 15h, `enjoy-surplus-experience` 15h)과 분기 `lifeFocus` 효과(`career-craft` 15h, `family-care` 10h, `community-roots` 15h, `personal-freedom` 25h)가 월간 가용 여력을 실제로 공유·차감하고, 부족 시 `insufficient-time` 또는 분기 효과 생략으로 일관되게 거부되도록 수정(엔진 `0.5.13`, 제품 `0.9.17`).
  - `nurture-relationship`에 명시적 `nurtureMode`(`contact` $0 / `gift-support` $120 대상 수령 / `shared-outing` $120 공동 지출)와 현금 검증(`insufficient-cash`)을 추가해 UI 기본값을 무비용 연락(`contact`)으로 설정하고 현금 보유량에 따른 자동 강제 지출을 제거.
  - `queryAdultActionAvailability`와 `calculateAdultEssentialCostBeforeSupportCents` 공통 계산을 통해 UI가 각 행동의 소모 시간, 현금 비용, 대상 수령 여부, 남은 쿨타임, 실행 불가 사유, `enjoy-surplus-experience`의 다음 달 예상 필수 생활비·잔여 미납·부채 기회비용 주의를 표시하도록 개선하고 세이브 스키마 6(`0.5.0`~`0.5.12` 호환)을 동기화.

## 0.9.16 - 2026-11-28
- 가구 장부·NPC 소득세·자원 이전 일관성 정비 (#53):
  - `calculateAdultNetMonthlyIncomeSettlement` 공통 계약을 도입해 플레이어, 동거인 비용 분담(`calculateCoResidentSupportTransfers`), 독립 NPC(`stepNpcSingleMonth`)가 동일한 소득세·기능 저하·주거 계층 기준 생활비 규칙을 적용하도록 통일(엔진 `0.5.12`, 제품 `0.9.16`).
  - 독립·공동 성인 가구의 현금·미납금 소유권을 개인 `Character`로 단일화해 1인 `hh-npc-*` 중복 복제를 제거하고, `mergeIntoJointHousehold`·`settleDissolvedHouseholdResources`에서 기존 1인 복제 fixture의 이중 계상 방지 및 해산 가구 잔액·기존 자녀 비용 보존을 적용.
  - 취업한 성인 형제 독립 시 `hh-origin` 소득 정산과 지정 보호자 고용 시 합성 보호자 소득 중복 방지를 적용하고, 세이브 스키마 6(`0.5.0`~`0.5.11` 호환)을 동기화.

## 0.9.15 - 2026-11-28
- 최종 월 정산·전 가구 미성년 보호·성인 전환 자녀 계약 정비 (#52):
  - 플레이어 사망 월에도 동거인 기여금 정산, 활성 NPC 월별 진행, 전 가구 미성년 보호 재배치/기존 친족 보호를 먼저 완료한 뒤 최종 상태에서 `LifeSummary`를 생성하도록 수정하고, `LIFE-04`(18세 이전/경계 사망 시 성인 결산 및 후속 선택 차단)를 유지(엔진 `0.5.11`, 제품 `0.9.15`).
  - 원거리 원가정 형제, 미성년 자녀를 둔 플레이어 사망, 동일 월 복수 보호자 사망에서 살아 있는 미성년·가구 기준으로 보호 전환을 공통 적용하고, 자녀 만 18세 도달 시 보호 배치(`independent-adult`)와 아동 비용($350)→성인 동거 비용(25%) 전환을 반영하면서 정상적인 성인 동거를 유지.
  - `character.guardianIds`와 `household.guardianIds` 책임 및 종료 결산 불변조건(`minor-without-living-guardian`, `duplicate-guardian-ref`, `underage-household-guardian`, `summary-*-mismatch`)을 보강하고 세이브 스키마 6(`0.5.0`~`0.5.10` 호환) 및 복원 경로를 동기화.

## 0.9.14 - 2026-11-28
- UX 정보 계층·반복 로그 요약 및 결산 보강 (#37-2): 생애 기록에 `조용한 달 요약` 보기(연속된 무사건 `month-advanced` 구간을 기간 요약 한 줄로 묶어 표시하며 원본 `lifeLog`는 불변), 후속 인카운터 맥락 배지(`이전 선택에서 이어진 후속 상황`), 선택지 미리보기(관계 변화·미납 경감 단서), 성인 여력·방향·대상 인물 선택(`돌봄·연락 대상`), 비금전 생애 결산(유대·발자취) 표시를 추가(제품 `0.9.14`, 엔진 `0.5.10` 유지).
- 다중 목표 비교 플레이테스트 및 인간 플레이테스트 안내 정비: `tools/playtest.ts`에 공유 시드 목표 비교 추적(`runGoalComparisonTraces`)과 미충족 목표(`unmetGoals`) 기록을 추가하고 [플레이테스트 가이드 및 베타 점검](docs/PLAYTEST_GUIDE.md)을 작성.

## 0.9.13 - 2026-11-28
- 개인 생애 방향(`lifeFocus`) 및 분기별 비금전적 성장·관계·회복 전이 도입 (#37-1): `balanced` / `family-care` / `career-craft` / `community-roots` / `personal-freedom` 선택에 따라 보편적 성공 점수나 메인 퀘스트 없이 가족·공동체 관계 유대, 직무 기술·실용 역량, 창의·체력·만성 피로 회복이 서로 다르게 축적되도록 확장(엔진 `0.5.10`, 제품 `0.9.13`).
- 빈곤 위기 조정 및 여유 자산·관계 직접 행동 추가: 성인 직접 행동 `negotiate-arrears`(저금리 분할 상환 또는 곤란 감면), `nurture-relationship`(여건에 따라 무비용 시간 교류 또는 비동거 가족·지인 실질 지원), `community-engagement`(지속적 지역 이웃 형성·공동체 유대), `enjoy-surplus-experience`(여유 자금과 시간을 활용한 회복·경험)를 추가하고, `LifeSummary`와 세이브 스키마 6(이전 `0.5.0`~`0.5.9` 호환)을 동기화.

## 0.9.12 - 2026-11-28
- 장기 경제 밸런싱 및 코호트 심층 분포 추적 (#36-2): `SPECIFICATION.md` 5장의 추상화된 세금(`calculateMonthlyIncomeTaxCents`: 근로/사업소득 급여세 7.65% 및 월 $1,100 공제 초과 누진 소득세)과 2008 불변 달러 기준 저축 수익률 상한(월 0.2%, 최대 $600/월)을 도입해 무세금 무한 복리 누적과 과도한 순자산 편차를 완화(엔진 `0.5.9`, 제품 `0.9.12`).
- 보정·플레이테스트 분포 보고 확장: 18/30/50/65세 부채·미납·가구원 수·주거 계층·건강·학력/직업 분포를 `tools/calibrate.ts`에 추가하고, 능동 정책(`frugal-first`, `study-focused`, `workshop-focused`)과 `tools/playtest.ts`에서 복지 신청·미납 상환·주거 상향 이동을 반영해 `sim-report.json`을 재생성.

## 0.9.11 - 2026-11-28
- CDC 2010 공식 생명표 Table 1 원천 대조 및 기저 샘플러/전체 모델 검증 분리 (#36-1): 공식 `Table01.xlsx`(단일 연령 `e0 = 78.7` / `78.66`세, 7구간 100세 cap 이산 집계 `76.7`세) 스냅샷과 해시 검증을 반영해 보정 산출물(`0.6.5-f1`)을 갱신하고, 순수 기저 사망률 샘플러 검증(`baseMortalitySampler`)과 건강·경제 결합 전체 모델 분포 검증(`gameModelChecks`)을 분리(제품 `0.9.11`).

## 0.9.10 - 2026-11-28
- 인카운터 모듈 분리 및 확률·가중치·상한 진단 추가: `src/simulation/encounters.ts`로 평가·예약·결과 전이를 추출하고, 명목 확률·조건부 가중치·월간 상한(`0.38`)·주변 발생 확률·콘텐츠 확장 희석 진단(`computeEncounterPoolProfile`, `compareEncounterPoolExpansion`)과 예약 전용(`scheduledOnly`) 구분을 도입(엔진 `0.5.8`, 제품 `0.9.10`).
- 예약 참여자 구속·선행 맥락·동일 월 공정 경합 구현: 후속 사건에 `participantId`·`sourceEncounterId`·`sourceChoiceId`·`participantPolicy`(`strict`/`rebind`)를 연결해 사망·관계 변화 시 명시적으로 취소하고, 이동·쿨다운·구금 중에는 연기하며, 동일 월 복수 예약을 사전순 편향 없이 공정 추첨으로 처리.

## 0.9.9 - 2026-11-28
- 고용 자격 단일화 및 성인 경력 선택 추가: `checkEmploymentEligibility`·`selectEligibleOccupations`·직접 구직(`seek-adult-employment`)·인카운터(`grantEmployment`)의 고교 졸업(`graduated`/`cred.ged`), 자격증, 기술, 전과, 지역·정원 검증을 일원화하고 UI에서 지원 직종 선택(`지원 직종`)을 지원(엔진 `0.5.7`, 제품 `0.9.9`).
- 시간 예산·멘토·완납 채무불이행 규칙 보완: 비고용 자영업자의 시간 초과 시 사업 가동률(`businessCapacityFactor`) 저하를 반영하고, `requiredMentor` 인카운터에 생존·활성·동일 지역 멘토 요건을 적용하며, 완납된 `defaulted` 부채가 부채 잔액 합계에서는 0으로 계산되되 불이행 이력을 유지하도록 정비.

## 0.9.8 - 2026-11-27

### 수정
- 활성 NPC와 휴면 복귀 전이가 `(seed, npcId, month, transitionKind)` 기반 독립 난수 스트림(`deriveScopedRng`)을 사용하도록 개선해 무관한 지역 이동이나 활성화 순서로 NPC 건강·사망이 바뀌지 않게 합니다 (#33)
- 플레이어와 지속적 관계가 있는 NPC는 원거리에서도 실제 월별 세계를 따라 진행하고, 휴면 복귀(`reactivateNpc`)에서는 현재 조직에 대한 소급 채용을 중단하며, UI 관계 목록과 로그에서 원거리 NPC 사망·근황을 관측 전까지 비노출로 분리합니다 (#33)

## 0.9.7 - 2026-11-27

### 수정
- 친족/위탁 보호 가구(`out-of-home-care`)에서 마지막 보호자 사망 시에도 미성년 플레이어와 동거 미성년을 새 보호 가구로 재배치하고 소멸 보호 가구의 잔여 현금·소득·비용을 정산합니다 (#32)
- 성인 공동 가구에서 배우자나 자녀 사망 시 가구 소득·공동 필수 비용을 갱신하고 동거 성인의 잔여 현금을 생존 가구로 이전하며 미성년 가구 보호 불변조건을 추가합니다 (#32)

## 0.9.6 - 2026-11-27

### 수정
- 성인 공동 가구의 주거 상향·하향·강제 퇴거 및 지역 이주 시 배우자와 미성년 자녀가 함께 이동하고 출발 지역 고용 슬롯 반환 및 소멸 가구 현금·미납 정산을 적용합니다 (#32)

### 내부 개선
- 가구·가족 전이와 월별 NPC·보호자 진행 책임을 `household.ts`로 분리하고 미성년 보호자 분리·가구 주거 일치 불변조건을 보강합니다 (#32)

## 0.9.5 - 2026-11-27

### 수정
- 성인 예산이 합가 및 자녀 추가로 늘어난 가구 필수 비용을 반영하도록 합니다 (#32)

## 0.9.4 - 2026-11-27

### 수정
- 동거 성인 급여의 비용 분담을 개인 간 현금 이전으로 기록하고, 기능 상태와 고용 상태에 맞춰 제공액을 정산합니다 (#32)

## 0.9.3 - 2026-11-27

### 수정
- 자동 독립 가구 전이를 실제 형제자매 관계에 한정해, 취업한 배우자가 플레이어 가구에서 잘못 분가하지 않도록 수정 (#32)

## 0.9.2 - 2026-11-27

### 호환성

- 엔진·World Pack·저장 스키마의 독립 버전 계약을 정리하고, 알려진 후기 schema 5 저장은 출처를 기록해 마이그레이션하며 불완전한 과거 저장은 원본 슬롯을 보존한 채 거부합니다.
- schema 1~4 마이그레이션은 현재 엔진 버전으로 재저장하며 원래 엔진 버전을 출처 메타데이터에 남깁니다.

## 0.9.1 - 2026-11-27

### 추가
- UI 정보 계층·이해도 개선: 선택지 버튼에 필요 현금·기술·훈련·법적/건강 위험 사전 안내(`formatEncounterChoicePreview`)와 관련 참여 인물 표시를 추가하고, 생애 기록 탭의 `주요 사건만` 필터(`isMilestoneEvent`), 비전지적 원거리 관계 표시(`ui.unknownRemoteFact`), 지역 기관 운영 상태 표시를 구현 (#18)
- 다중 시드 대표 생애 플레이테스트 평가 도구(`tools/playtest.ts`, `npm run playtest`)와 회귀 테스트(`tests/simulation/playtest.test.ts`), [v0.9.1 플레이테스트 보고서](docs/audit/2026-11-27-v0.9.1-playtest.md) 추가 및 [README.md](README.md) Alpha M0~M6 상태 갱신 (#18)

## 0.9.0 - 2026-11-27

### 추가
- 인카운터 ID 사전순 선점 편향을 제거하기 위해 순서 무관 발생 확률(`1 - ∏(1 - p_i)`)과 상대 가중치(`selectFairWeightedEncounter`) 2단계 선택 모델 도입 (Audit D 1차 슬라이스, #18)
- 반복 인카운터 재발 쿨다운(`cooldownMonths`, `encounterCooldownUntilMonth`), 결과 기반 후속 인카운터 예약 및 만료(`scheduleFollowup`, `scheduledEncounters`), 고용/학력 조건부 맥락 필터링 추가 및 세이브 복원·불변조건 검증 연동 (#18)
- `leonida-keys`, `grassrivers`, `mount-kalaga` 전용 지역 인카운터, 직장 교대 투표(`common.adult.union-shift-vote`), 외래 추적 검진(`pg.adult.clinic-followup`) 등 리오나이다 6개 전 지역 경험과 한국어 카탈로그(33개 인카운터) 확장 (#18)

## 0.8.1 - 2026-11-27

### 추가
- 정규 교육 중퇴·회복 규칙 추가: 가구 장기 연체 및 건강 악화 시 고교 중퇴(`left-early`, `education-changed`) 위험이 발생해 고졸 요건(`requiresHighSchool`) 직종이 제한되며, 성인 검정고시 과정(`prog.ged`) 이수를 통해 학력(`graduated`)과 자격을 회복 가능 (#17)
- 장기 임대료 연체(지역 성인 기초생활비 3배 초과) 시 비자발적 주거 하향 퇴거(`housing-changed` `eviction`) 모델, 동거 성인 가구원 근로 소득을 통한 가구 생활비 분담(`calculateCoResidentSupportCents`), 현금·저축·자가 자산과 미납·부채를 분리한 순자산(`calculateNetWorthCents`) UI/결산 표시 추가 (#17)
- 리오나이다 6개 전 지역 고용 기관 및 직종(`org-grassrivers-airboat`, `org-kalaga-lumber`, `keys-marina-crew`, `gr-tour-guide`, `mk-forestry-crew`) 보완, 지역 경기 지수 기반 동적 임금·채용 확률 및 비플레이어 조직의 인력 변동·폐업 후 재개장(`organization-reopened`) 동태 구현 (#17)
- `tools/calibrate.ts`에 `prioritize-training` 단일 요인 쌍둥이 비교(`paired-career-training-credentials`)를 추가하고 [벤치마크 문서](docs/BENCHMARKS.md)에 고정값·실증값·설계값 및 명목 기준연도 계약 정리 (#17)

## 0.8.0 - 2026-11-27

### 추가
- 월간 가용 활동 시간 예산(`calculateMonthlyTimeBudget`, 기본 240시간)을 도입해 근로(160h)·창업(50~90h)·훈련(60h)·미성년 돌봄(25~45h)·회복(30~60h) 간 상호 제약을 모델링하고, 과부하 시 훈련 진척 반감·사업 수익 계수 조정·여가/발달 효율 감소·피로 기반 건강 위험(`stepCharacterHealth`) 및 UI `월간 활동 시간` 표시 연결 (Audit C 1차 슬라이스, #17)
- `careerFocus: "prioritize-training"` 자동 정책을 구현해 미취업·훈련 미등록 상태에서 우선 자격 훈련을 이수한 뒤 숙련 취업으로 이어지도록 단기·장기 손익 분기를 구성 (#17)

## 0.7.2 - 2026-11-27

### 추가
- 인물별 건강·기능 상태(`HealthState`: `healthy`, `acute-illness`, `chronic-strain`, `functionalCapacity`, 회복 잔여 월수, 월 의료비)와 월별 발병·회복 규칙(`stepCharacterHealth`, 인구집단·보호 이력 결정론 배제) 도입 (#16)
- 건강 상태를 학습 효율(`applyMonthlyActivityDevelopment`), 급성 질환 시 직업 훈련 일시 정지·근로 소득 기능 저하, 구직 확률, 의료비 지출(`healthSubsidyActive` 적용 시 본인부담 25%), 사망 위험 배수(`healthMortalityMultiplier`)와 연결하고 `pg.adult.clinic-care` 진료 선택, `health-changed` 이벤트, UI 건강 표시 및 세이브 복원·불변조건 검증 추가 (#16)
- [README.md](README.md)의 M0~M6 마일스톤 구현·검증 현황을 Audit A/B 반영 상태로 갱신 (#16)

## 0.7.1 - 2026-11-27

### 추가
- 방향성 관계 유형(`partner`, `spouse`, `child`, `coworker`)과 결속·신뢰 변화(`upsertRelationship`), 동거·혼인 공동 가구 합산(`mergeIntoJointHousehold`), 자녀 출생(`addChildToHousehold`), `relationship-updated` 도메인 이벤트 및 UI 관계 유대·신뢰/사망 표시 추가 (Audit B 2차 슬라이스, #16)
- 활성 성인 NPC가 지역 고용 여건과 조직 정원에 맞춰 구직하고, 플레이어와 같은 직장에 취업 시 `coworker` 관계가 형성되며, 성인이 된 취업 형제·자매가 원 가정에서 독립 가구로 전이되도록 구현 (#16)
- 타인의 사건이 플레이어 선택·자원 이전·가구 변화로 이어지는 성인 관계 인카운터 4종(`pg.adult.neighborhood-friend`, `pg.adult.sibling-shortfall`, `pg.adult.shared-life`, `pg.adult.family-child`)과 `requiredLivingRelationshipKind` 참여자 바인딩 추가 (#16)

## 0.7.0 - 2026-11-27

### 추가
- 같은 지역에 머물러도 활성 NPC가 매월 연령·학업 단계·65세 은퇴(소속 조직 슬롯 해제 포함)·사망 규칙에 따라 함께 진행하며, 비플레이어 가구원의 독립 생계 및 지역 공유 충격을 반영 (Audit B 1차 슬라이스, #16)
- 휴면 NPC 복귀(`reactivateNpc`)가 공백 기간(`lastUpdatedMonth + 1 .. targetMonth`)의 지역 공유 충격(`appliedShocks`)·은퇴·조직 슬롯 정리·사망 규칙을 중복 없이 동일 규칙으로 반영 (#16)
- 아동기 보호자 사망 시 `npc-died` 및 `guardian-died` 가구 소득 감소 충격을 기록하고, 생존 보호자가 없으면 미성년 플레이어·동거 형제를 원래 출생 맥락(`birthContext`)을 유지한 채 가정 외 보호 가구(`out-of-home-care`)로 원자적 전이 (#16)
- 운영 중인 모든 세계 조직(`state.organizations`)이 플레이어의 취업 여부와 무관하게 독립적으로 폐업 위험을 판정하고 전파하도록 개선 (#16)

## 0.6.4 - 2026-11-27

### 추가
- 오프라인 연구 파이프라인(`research/pipelines/build_calibration.py`)에 CDC 2010 미국 간이 생명표 원천 스냅샷(`research/sources/cdc_us_life_table_2010_abridged.csv`)의 재현 가능한 Polars 변환·SHA-256 출처 검증(`mortalitySourceSha256`)·실증 기대수명(`empiricalLifeExpectancyYears`: 76.08세) 대 허구 보정(73.13세) 분리를 도입하고, 미확보 지역 비용 대리값은 `designed`로 구분 (#15)
- 런타임 로더(`validateCalibrationAlignment`)가 `world-pack.json`의 FPG 지침, 지역 기초 생활비, 출생 분포 가중치, `port-gellhorn` 사망률 밴드와 보정 산출물의 일치를 검증하도록 추가 (#15)
- 헤드리스 보정 실험실(`tools/calibrate.ts`)을 구현 검증(이론 생존 곡선·기대수명 대 Monte Carlo + 표준오차/z-score), 출발 적격성·보호 비율 이항 구간 검증, 단일 요인 paired-seed 정책 비교(`activityFocus`, `careerFocus`, `savingsFocus`), 18/30/50/65세 생존 분모·분위수·이상 궤적 대표 시드·비인과 명기(`notRealWorldCausalEstimate`) 구조로 확장하고 A2 이후 `sim-report.json`(`N=200`) 재생성 (#15)

## 0.6.3 - 2026-11-27

### 추가
- 세이브 복원·가져오기 경계에서 `validateGameState` 공통 불변조건과 메타데이터·인카운터 선택·이력 참조를 검증하고, v1~v4 세이브 fixture 마이그레이션과 엔진 버전 교차 여부(`crossEngineVersion`) 표기를 도입 (#14)
- 안정적 의사결정 경계·선택 직후 자동 저장(`__autosave__`)과 명명 슬롯·새 생애 UX 분리, 비동기 저장 직렬화 큐, 로드 경합 방지 및 저장/불러오기 오류 안내 추가 (#14)
- `DET-01` 실제 `<App />` 대 CLI 논리 상태·이벤트 비교 테스트, 키보드 전용(무마우스) `UX-01` E2E 완주 및 `EVT-02` 선택 결과 일치 검증, `LANG-01` 전체 도메인 이벤트·오류 포매팅 검증, CI의 Playwright E2E 및 Python 연구 테스트 추가 (#14)

## 0.6.2 - 2026-11-27

### 수정
- `stepDebtContract`에서 `defaulted` 채무가 다음 달 무상으로 `paid`/`$0` 처리되던 결함을 수정하여 미상환 잔액·불이행 기록·재대출 차단을 유지하고 총 부채 집계(`sumOutstandingDebtCents`)에 포함 (#13)
- 성인기 직업 훈련 매월 수업료(`monthlyTuitionCents`)를 최종 훈련월까지 일관되게 차감하고, 미납 시 무료 진척 없이 일시 정지·2개월 연속 미납 또는 수감 시 중단(`training-interrupted`) 처리 (#13)
- 성인 전환 시 보호 이력과 현재 배치를 구분(`independent-adult`)하고, 매월 사업소득을 포함한 실제 소득·연령·훈련·수감 상태에 따라 복지/자립 지원금을 재평가·종료 (#13)
- 출생 시 실제 생성 가구원 수와 월 현금소득(`*12`) 기준으로 2008 HHS FPG 미만 적격성을 단일 정의로 검증하며, 바이스 시티 출생 유형 소득을 2·3인 FPG 미만(`105000`센트)으로 보정 (#13)
- 인카운터 지출 부족분을 clamp로 숨기지 않고 미납금(`arrearsCents`)과 실제 `cashDeltaCents` 로그로 보존 (#13)

### 추가
- 저축 인출(`withdraw-savings`), 필수 생활비 부족 시 저축 자동 보전, 주거 하향 이동(`downgrade-housing`) 및 이주/하향 시 자가 주택 매각 정산 계약 추가 (#13)
- 다월 채무·훈련비·복지 종료·출생 FPG·자원 보존 통합 테스트(`tests/simulation/economy-contracts.test.ts`) 추가 (#13)

## 0.6.1 - 2026-11-27

### 수정
- 가구 이동(지역 이주, 친족·위탁 보호 전환, 성인 독립 주거 상승) 시 기존 가구에서 플레이어를 제거하고 양방향 소속을 일치시키며 동일 월 반복 이주 시 가구 ID 충돌 방지 (#12)
- 고용 생성·종료(직접·자동 구직, 인카운터 `grantEmployment`, 이직, 이주, 구금, 은퇴, 사망, 폐업)를 단일 전이(`transitions.ts`)로 통합하고, 익명 직원 개별화와 신규 채용·퇴사 슬롯 해제를 구분하며 정원·지역·영업 상태를 검증 (#12)
- 구금 중 직접 행동·이주·선택 차단, 65세·은퇴 후 재취업 차단, 동일 월 반복 구직 시도 제한을 엔진과 UI에서 일관되게 적용 (#12)
- 창작 NPC·보호자가 플레이어의 출생 맥락(`BirthContext`) 및 원 가구 참조를 복제하던 모순을 해소하고 독립 가구 및 `general-population` 맥락으로 분리 (#12)

### 추가
- 인물·가구·조직·관계·단계·생존 상태 불변조건을 검증하는 순수 공용 검증기 `validateGameState` 및 회귀·속성 테스트(`tests/simulation/invariants.test.ts`) (#12)

## 0.6.0 - 2026-11-27

### 추가
- 리오나이다 키스·그래스리버스·칼라가산 지역 전용 인카운터 3종 추가(총 23종, 6개 전 지역 커버)
- Playwright 기반 브라우저 E2E 테스트(`npm run test:e2e`): 키보드 전용 전체 생애 완주(`UX-01`), 한국어 완결성(`LANG-01`), 선택 대기 중 IndexedDB 새로고침 복원(`EVT-02`), 손상 JSON 거부(`SAVE-01`), 모바일 뷰포트 레이아웃 검증
- UI 도움말 패널(`도움말`), `aria-live="polite"` 스크린 리더 안내, `prefers-reduced-motion` 및 모바일 반응형 스타일 보완
- 레거시 v1 세이브 envelope 마이그레이션 단위 검증 강화

### 수정
- `ko-KR.json` 및 `formatters.ts`에 남아 있던 `(으)로`, `을(를)`, `이(가)` 표기를 조사 선택 도우미(`selectParticle`) 기반 자연스러운 한국어로 일괄 정비

## 0.5.0 - 2026-11-27

### 추가
- 오프라인 Python(`uv`, Polars, NumPy, SciPy) 연구 파이프라인(`research/pipelines/build_calibration.py`) 및 출처 매니페스트(`research/sources/manifest.json`)
- HHS 2008 FPG 기준·연령별 사망률 기저선·6개 지역 보정 산출물(`world/leonida/empirical-calibration.json`) 및 World Loader 정합성 검증
- 헤드리스 시뮬레이션 실험실(`tools/calibrate.ts`, `npm run calibrate`) 및 정책별 홀드아웃 시드 코호트 보고서(`research/calibration/sim-report.json`)
- 출생 적격성·기대수명 허용오차·정책 분기 검증 테스트(`tests/simulation/calibration.test.ts`)

## 0.4.0 - 2026-11-27

### 추가
- 리오나이다 6개 주요 지역(포트 겔혼, 바이스 시티, 리오나이다 키스, 앰브로시아, 그래스리버스, 칼라가산) 및 이동 그래프(`routes`)
- 혼합 해상도 모집단 및 조직 계약(`POP-01` 배경 인구 이중 계상 방지, `ORG-01` 익명/개별 슬롯 보존, 폐업 시 고용 일괄 전파)
- 휴면 NPC 재등장 시 공백 기간 연령·사망 전이 및 사망 영속성(`NPC-01`)
- 지역 단위 공유 충격(`sharedShocks`: 허리케인·경기 둔화·관광 호황) 단일 발생 및 전파(`EVT-01`)
- 바이스 시티·앰브로시아 지역 전용 인카운터, 원작 기준연도(2026) 및 근거 분류(`canon`/`designed`/`empirical`), UI `세계` 탭, 세이브 스키마 v5(v1~v4 호환)

## 0.3.0 - 2026-11-27

### 추가
- 직종 정의(`occupations`)와 고용 계약 분리, 직업 훈련 과정(`trainingPrograms`) 및 자격증 시스템
- 주거 단계(`shared-room`~`owned-home`), 저축 자산 및 월간 이자, 명시적 대출 계약(`DebtContract`)과 3개월 연체 시 채무 불이행 처리
- 소득·보호 이력·훈련 여부에 따른 공적 지원(식료품·의료비·자립 지원) 신청(`apply-benefits`)
- 소규모 창업 현금흐름(`stepSmallBusinessCashflow`) 및 운영 자금 고갈 시 폐업 처리
- 추상화된 불법 의뢰 위험과 법적 기록·구금·합법적 취업 연계 복귀 경로
- 장기 진로·저축 방침(`careerFocus`, `savingsFocus`) 및 세이브 스키마 v4(v1~v3 호환)

## 0.2.0 - 2026-11-27

### 추가
- 한계효용 체감 발달 모델(`applyDiminishingGrowth`) 및 시간·활동 방향 제약(`activityFocus`)
- 멘토 NPC(미겔 산토스, 엘레나 고메즈), 학교·정비소·장학·가정 경제 충격·친족 보호 전환 인카운터 6종(총 14종)
- 보호 배치(`carePlacement`)와 기존 가족/멘토 관계 보존 계약
- 아동기 활동에 따른 18세 전환 시 접근 가능 기회(`apprenticeship`, `academic-track`, `community-network`) 분기(`LIFE-05`)
- 한국어 조사 선택 도우미(`selectParticle`) 적용 및 세이브 스키마 v3(v1/v2 호환)

## 0.1.0 - 2026-11-27

### 추가
- 포트 겔혼 가구 구성(1~2인 보호자, 0~2인 형제자매, 주거 형태, 관계 목록)
- 유아기~노년기 연령대별 인카운터 풀(총 8종) 및 유동성/기술 조건에 따른 선택지 잠금·사유 표시
- 만 18세 성인기 전환 결산(`adulthood-reached`, 1회) 및 18세 이전 사망 시 성인기 결산 생략 계약
- 성인기 구직(`seek-adult-employment`), 미납금 상환(`pay-arrears`), 65세 은퇴 및 명시적 미납금 정산(`ECO-01`, `ECO-02`)
- UI 상세 조회 탭(`생애 기록`, `개인`, `가구/관계`, `재정`)과 `Escape` 복귀 키보드 조작
- 세이브 스키마 v2 및 v1 세이브 호환 복원

## 0.0.1 - 2026-11-27

### 추가
- TypeScript strict, React, Vite, Zod, Vitest, fast-check, ESLint 및 변경 범위 분류 기반 GitHub Actions CI 스캐폴딩
- 명명 스트림 기반 PCG32 결정적 PRNG(`pcg32-v1`) 및 참조 벡터 검증
- 포트 겔혼 fixture World Pack(`world-pack.json`)과 한국어 카탈로그(`ko-KR.json`), Zod/참조 검증기(`validate:world`)
- 출생(HHS FPG 미만 가정 또는 가정 외 보호), 월별 진행, 선택 대기 정지, 사망 및 생애 결산을 포함한 순수 엔진(`initialize`, `step`)
- 세이브 envelope, JSON 내보내기/가져오기 검증, IndexedDB/메모리 저장 어댑터
- 한국어 기본 UI 및 헤드리스 시뮬레이션 CLI(`simulate`)
