import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AUTOSAVE_SLOT_NAME,
  createSessionController,
  type SessionController
} from "../application/session.js";
import { loadDefaultWorld } from "../content/worldLoader.js";
import {
  asCents,
  asCharacterId,
  asRegionId,
  deriveAgeMonths,
  deriveAgeYears
} from "../domain/types.js";
import type { CareerFocus, LifeFocus, SavingsFocus } from "../domain/events.js";
import type { SaveSlotRecord } from "../persistence/saveEnvelope.js";
import { createBrowserSaveStore, type SaveStore } from "../persistence/storage.js";
import {
  buildCompactLifeLog,
  formatAge,
  formatCalendarMonth,
  formatCarePlacement,
  formatCommandError,
  formatDomainEvent,
  formatEmployment,
  formatEncounterChoicePreview,
  formatRegionName,
  formatText,
  formatUsdCents,
  isMilestoneEvent
} from "../presentation/formatters.js";
import type { ChildhoodActivityFocus } from "../simulation/development.js";
import {
  calculateDynamicOccupationWageCents,
  calculateMonthlyTimeBudget,
  calculateNetWorthCents,
  selectEligibleOccupations
} from "../simulation/economy.js";
import type { Command, GameState, NurtureMode } from "../simulation/engine.js";
import { LIFE_FOCUS_QUARTERLY_HOURS, queryAdultActionAvailability } from "../simulation/engine.js";
import { getRegionPopulationTotal, getTotalOccupiedSlots } from "../simulation/population.js";
import {
  checkEmploymentEligibility,
  getRelationshipObservationState,
  isRelationshipTargetKnownAlive
} from "../simulation/transitions.js";
import styles from "./App.module.css";

type AppProps = Readonly<{
  saveStore?: SaveStore;
}>;

type ViewTab = "log" | "character" | "household" | "finance" | "world";

function cx(...parts: readonly (string | false | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === "string" && part.length > 0).join(" ");
}

export function App({ saveStore }: AppProps) {
  const controller: SessionController = useMemo(() => {
    const world = loadDefaultWorld();
    const store = saveStore ?? createBrowserSaveStore();
    return createSessionController(world, store);
  }, [saveStore]);

  const { catalog } = controller.world;
  const [seedInput, setSeedInput] = useState("leonida-001");
  const [gameState, setGameState] = useState<GameState>(() =>
    controller.startNewLife("leonida-001")
  );
  const [activeTab, setActiveTab] = useState<ViewTab>("log");
  const [logFilter, setLogFilter] = useState<"all" | "compact" | "milestones">("all");
  const [selectedChoiceIdx, setSelectedChoiceIdx] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [slotNameInput, setSlotNameInput] = useState("slot-1");
  const [savedSlots, setSavedSlots] = useState<readonly SaveSlotRecord[]>([]);
  const [importText, setImportText] = useState("");
  const [exportedText, setExportedText] = useState("");
  const [showHelp, setShowHelp] = useState(false);
  const [selectedOccupationId, setSelectedOccupationId] = useState("auto");
  const [selectedRelTargetId, setSelectedRelTargetId] = useState("auto");
  const [selectedNurtureMode, setSelectedNurtureMode] = useState<NurtureMode>("contact");
  const loadSeqRef = useRef(0);
  const detailTabRef = useRef<HTMLButtonElement | null>(null);

  const refreshSlots = useCallback(async () => {
    try {
      const slots = await controller.listSaves();
      setSavedSlots(slots);
    } catch {
      setErrorMessage(formatText(catalog, "error.loadFailed"));
    }
  }, [catalog, controller]);

  useEffect(() => {
    void refreshSlots();
  }, [refreshSlots]);

  const dispatchCommand = useCallback(
    (command: Command) => {
      const result = controller.dispatch(gameState, command);
      if (result.kind === "rejected") {
        setErrorMessage(formatCommandError(catalog, result.reason));
        return;
      }
      const nextState = result.transition.state;
      setErrorMessage(null);
      setGameState(nextState);
      setSelectedChoiceIdx(0);
      // Autosave at stable decision boundaries & immediately after choices
      void controller
        .saveAutosave(nextState)
        .then(() => refreshSlots())
        .catch(() => {
          setErrorMessage(formatText(catalog, "error.saveFailed"));
        });
    },
    [catalog, controller, gameState, refreshSlots]
  );

  const handleStartNewLife = useCallback(() => {
    const trimmed = seedInput.trim();
    if (trimmed.length === 0) {
      setErrorMessage(formatText(catalog, "error.invalidSeed"));
      return;
    }
    loadSeqRef.current += 1;
    setErrorMessage(null);
    setGameState(controller.startNewLife(trimmed));
    setSelectedChoiceIdx(0);
    setActiveTab("log");
  }, [catalog, controller, seedInput]);

  const handleRandomSeed = useCallback(() => {
    const randomSeed = `leonida-${String(Math.floor(Math.random() * 1_000_000))}`;
    loadSeqRef.current += 1;
    setSeedInput(randomSeed);
    setErrorMessage(null);
    setGameState(controller.startNewLife(randomSeed));
    setSelectedChoiceIdx(0);
    setActiveTab("log");
  }, [controller]);

  const activeEncounter =
    gameState.phase.kind === "awaiting-choice" ? gameState.phase.encounter : null;
  const encounterDef =
    activeEncounter !== null
      ? controller.world.encountersById.get(activeEncounter.encounterId)
      : undefined;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        return;
      }
      if (event.key === "Escape" && activeTab !== "log") {
        event.preventDefault();
        setActiveTab("log");
        detailTabRef.current?.focus();
        return;
      }
      if (activeTab !== "log") {
        return;
      }
      if (activeEncounter === null) {
        return;
      }
      const focusChoiceButton = (index: number) => {
        const el = document.querySelector<HTMLButtonElement>(
          `button[data-choice-idx="${String(index)}"]`
        );
        el?.focus();
      };
      const num = Number(event.key);
      if (Number.isInteger(num) && num >= 1 && num <= activeEncounter.availableChoiceIds.length) {
        event.preventDefault();
        setSelectedChoiceIdx(num - 1);
        focusChoiceButton(num - 1);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        const nextIdx = (selectedChoiceIdx + 1) % activeEncounter.availableChoiceIds.length;
        setSelectedChoiceIdx(nextIdx);
        focusChoiceButton(nextIdx);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        const nextIdx =
          (selectedChoiceIdx - 1 + activeEncounter.availableChoiceIds.length) %
          activeEncounter.availableChoiceIds.length;
        setSelectedChoiceIdx(nextIdx);
        focusChoiceButton(nextIdx);
      } else if (event.key === "Enter" && target?.tagName !== "BUTTON") {
        const choiceId = activeEncounter.availableChoiceIds[selectedChoiceIdx];
        if (choiceId !== undefined) {
          event.preventDefault();
          dispatchCommand({
            kind: "choose",
            encounterId: activeEncounter.encounterId,
            choiceId
          });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeEncounter, activeTab, dispatchCommand, selectedChoiceIdx]);

  const player = gameState.characters[gameState.playerId];
  const household = player !== undefined ? gameState.households[player.householdId] : undefined;
  const ageMonths =
    player !== undefined ? deriveAgeMonths(player.birthMonth, gameState.currentMonth) : 0;
  const ageYears =
    player !== undefined ? deriveAgeYears(player.birthMonth, gameState.currentMonth) : 0;
  const eligibleAdultOccupations = useMemo(() => {
    if (player === undefined || ageYears < 18 || ageYears >= 65 || player.employment.kind !== "unemployed") {
      return [];
    }
    const demand = gameState.worldRegions[player.regionId]?.economyDemandIndex ?? 1.0;
    return selectEligibleOccupations(controller.world.pack.occupations, player, demand).filter((occ) =>
      checkEmploymentEligibility(
        player,
        {
          occupationId: occ.id,
          employerNameKey: occ.employerNameKey,
          ...(occ.employerOrgId !== undefined ? { employerOrgId: occ.employerOrgId } : {}),
          monthlyWageCents: occ.monthlyWageCents
        },
        gameState.currentMonth,
        controller.world,
        gameState.organizations
      ).ok
    );
  }, [ageYears, controller.world, gameState.currentMonth, gameState.organizations, gameState.worldRegions, player]);

  const effectiveSelectedOccupationId =
    selectedOccupationId === "auto" ||
    eligibleAdultOccupations.some((occ) => occ.id === selectedOccupationId)
      ? selectedOccupationId
      : "auto";

  const livingRelationships = useMemo(() => {
    if (player === undefined) {
      return [];
    }
    return gameState.relationships
      .filter((rel) => {
        if (rel.fromId !== player.id) {
          return false;
        }
        return isRelationshipTargetKnownAlive(player, rel, gameState.characters);
      })
      .sort((a, b) => b.closeness - a.closeness || a.toId.localeCompare(b.toId));
  }, [gameState.characters, gameState.relationships, player]);

  const effectiveRelTargetId =
    selectedRelTargetId === "auto" ||
    livingRelationships.some((rel) => rel.toId === selectedRelTargetId)
      ? selectedRelTargetId
      : "auto";

  const adultTimeBudget = useMemo(() => {
    if (player === undefined || household === undefined || ageYears < 18) {
      return null;
    }
    return calculateMonthlyTimeBudget(
      player,
      household,
      gameState.characters,
      gameState.currentMonth,
      gameState.discretionaryHoursUsedThisMonth ?? 0
    );
  }, [
    ageYears,
    gameState.characters,
    gameState.currentMonth,
    gameState.discretionaryHoursUsedThisMonth,
    household,
    player
  ]);

  const adultActionAvailability = useMemo(() => {
    if (player === undefined || household === undefined || ageYears < 18) {
      return null;
    }
    return queryAdultActionAvailability(gameState, controller.world, {
      ...(effectiveRelTargetId !== "auto"
        ? { targetCharacterId: asCharacterId(effectiveRelTargetId) }
        : {}),
      nurtureMode: selectedNurtureMode
    });
  }, [
    ageYears,
    controller.world,
    effectiveRelTargetId,
    gameState,
    household,
    player,
    selectedNurtureMode
  ]);

  const handleSaveSlot = async () => {
    const slotName = slotNameInput.trim();
    if (slotName.length === 0 || slotName === AUTOSAVE_SLOT_NAME) {
      setErrorMessage(formatText(catalog, "error.emptySlotName"));
      return;
    }
    try {
      await controller.saveToSlot(slotName, gameState);
      setErrorMessage(null);
      await refreshSlots();
    } catch {
      setErrorMessage(formatText(catalog, "error.saveFailed"));
    }
  };

  const applyImportedSaveResult = (res: Awaited<ReturnType<SessionController["loadFromSlot"]>>) => {
    if (res === undefined) {
      return;
    }
    if (res.kind === "error") {
      setErrorMessage(
        formatText(
          catalog,
          res.reason === "unsupported-version"
            ? "error.unsupportedSaveVersion"
            : res.reason === "engine-version-mismatch"
              ? "error.engineVersionMismatch"
            : res.reason === "world-pack-mismatch"
              ? "error.worldPackMismatch"
              : "error.invalidSaveFile"
        )
      );
      return;
    }
    setErrorMessage(null);
    setGameState(res.state);
    setSelectedChoiceIdx(0);
  };

  const handleLoadSlot = async (slotName: string) => {
    const reqSeq = ++loadSeqRef.current;
    try {
      const res = await controller.loadFromSlot(slotName);
      if (reqSeq !== loadSeqRef.current) {
        return;
      }
      applyImportedSaveResult(res);
    } catch {
      setErrorMessage(formatText(catalog, "error.loadFailed"));
    }
  };

  const handleResumeAutosave = async () => {
    const reqSeq = ++loadSeqRef.current;
    try {
      const res = await controller.loadAutosave();
      if (reqSeq !== loadSeqRef.current) {
        return;
      }
      applyImportedSaveResult(res);
    } catch {
      setErrorMessage(formatText(catalog, "error.loadFailed"));
    }
  };

  const handleDeleteSlot = async (slotName: string) => {
    try {
      await controller.deleteSlot(slotName);
      await refreshSlots();
    } catch {
      setErrorMessage(formatText(catalog, "error.saveFailed"));
    }
  };

  const handleExport = () => {
    const slotName = slotNameInput.trim() || "slot-1";
    setExportedText(controller.exportJson(gameState, slotName));
  };

  const handleImport = () => {
    loadSeqRef.current += 1;
    const res = controller.importJson(importText);
    applyImportedSaveResult(res);
  };

  const autosaveSlot = savedSlots.find((s) => s.slotName === AUTOSAVE_SLOT_NAME);
  const namedSlots = savedSlots.filter((s) => s.slotName !== AUTOSAVE_SLOT_NAME);

  const currentRegionDef =
    player !== undefined ? controller.world.regionsById.get(player.regionId) : undefined;
  const currentRegionState =
    player !== undefined ? gameState.worldRegions[player.regionId] : undefined;
  const availableRoutes =
    player !== undefined ? (controller.world.routesFromRegion.get(player.regionId) ?? []) : [];

  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <h1 className={styles.title}>{formatText(catalog, "app.title")}</h1>
          <div className={styles.formRow}>
            <span>{formatCalendarMonth(gameState.currentMonth)}</span>
            <button
              type="button"
              className={styles.button}
              aria-expanded={showHelp}
              onClick={() => {
                setShowHelp((prev) => !prev);
              }}
            >
              {formatText(catalog, "ui.helpToggle")}
            </button>
          </div>
        </div>
        <p className={styles.subtitle}>{formatText(catalog, "app.subtitle")}</p>

        {showHelp && (
          <div className={styles.helpBox} role="region" aria-label={formatText(catalog, "ui.helpTitle")}>
            <strong>{formatText(catalog, "ui.helpTitle")}</strong>
            <p className={styles.hint}>{formatText(catalog, "ui.helpBody1")}</p>
            <p className={styles.hint}>{formatText(catalog, "ui.helpBody2")}</p>
            <p className={styles.hint}>{formatText(catalog, "ui.helpBody3")}</p>
          </div>
        )}

      </header>

      {player !== undefined && household !== undefined && (
        <aside className={cx(styles.card, styles.summaryPanel)} aria-label="현재 인물 요약">
          <h2 className={styles.sectionTitle}>현재 인물</h2>
          <div className={styles.statusGrid}>
            <div className={styles.statusItem}>
              <span className={styles.statusLabel}>인물</span>
              <span className={styles.statusValue}>{player.name}</span>
            </div>
            <div className={styles.statusItem}>
              <span className={styles.statusLabel}>연령</span>
              <span className={styles.statusValue}>{formatAge(catalog, ageMonths)}</span>
            </div>
            <div className={styles.statusItem}>
              <span className={styles.statusLabel}>지역</span>
              <span className={styles.statusValue}>
                {formatRegionName(controller.world, player.regionId)}
              </span>
            </div>
            <div className={styles.statusItem}>
              <span className={styles.statusLabel}>{formatText(catalog, "ui.employmentLabel")}</span>
              <span className={styles.statusValue}>{formatEmployment(catalog, player.employment)}</span>
            </div>
            <div className={styles.statusItem}>
              <span className={styles.statusLabel}>{formatText(catalog, "ui.personalCash")}</span>
              <span className={styles.statusValue}>{formatUsdCents(player.cashCents)}</span>
            </div>
            <div className={styles.statusItem}>
              <span className={styles.statusLabel}>{formatText(catalog, "ui.householdCash")}</span>
              <span className={styles.statusValue}>{formatUsdCents(household.cashCents)}</span>
            </div>
          </div>
        </aside>
      )}

      <nav className={cx(styles.tabBar, styles.explorerNav)} aria-label="정보 탐색">
        {(
          [
            ["log", "ui.tab.log"],
            ["character", "ui.tab.character"],
            ["household", "ui.tab.household"],
            ["finance", "ui.tab.finance"],
            ["world", "ui.tab.world"]
          ] as const
        ).map(([tabKey, labelKey]) => (
          <button
            key={tabKey}
            type="button"
            aria-pressed={activeTab === tabKey}
            aria-current={activeTab === tabKey ? "page" : undefined}
            className={cx(styles.tabButton, activeTab === tabKey && styles.tabButtonActive)}
            onClick={(event) => {
              if (tabKey !== "log") {
                detailTabRef.current = event.currentTarget;
              }
              setActiveTab((current) => (current === tabKey ? "log" : tabKey));
            }}
          >
            {formatText(catalog, labelKey)}
          </button>
        ))}
      </nav>

      {errorMessage !== null && (
        <div role="alert" className={cx(styles.errorBanner, styles.layoutAlert)}>
          {errorMessage}
        </div>
      )}

      <section
        className={cx(styles.card, styles.logPanel)}
        aria-label={formatText(catalog, "ui.lifeLogTitle")}
        aria-live="polite"
      >
        <div className={styles.titleRow}>
          <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.lifeLogTitle")}</h2>
          <div className={styles.formRow}>
            <button
              type="button"
              aria-pressed={logFilter === "all"}
              className={cx(styles.button, logFilter === "all" && styles.buttonPrimary)}
              onClick={() => {
                setLogFilter("all");
              }}
            >
              {formatText(catalog, "ui.logFilterAll")}
            </button>
            <button
              type="button"
              aria-pressed={logFilter === "compact"}
              className={cx(styles.button, logFilter === "compact" && styles.buttonPrimary)}
              onClick={() => {
                setLogFilter("compact");
              }}
            >
              {formatText(catalog, "ui.logFilterCompact")}
            </button>
            <button
              type="button"
              aria-pressed={logFilter === "milestones"}
              className={cx(styles.button, logFilter === "milestones" && styles.buttonPrimary)}
              onClick={() => {
                setLogFilter("milestones");
              }}
            >
              {formatText(catalog, "ui.logFilterMilestones")}
            </button>
          </div>
        </div>
        <ul className={styles.logList}>
          {player !== undefined &&
            (logFilter === "compact"
              ? buildCompactLifeLog(gameState.lifeLog, player.birthMonth, controller.world).map(
                  (entry) => (
                    <li key={entry.id} className={styles.logEntry}>
                      {entry.text}
                    </li>
                  )
                )
              : (logFilter === "milestones"
                  ? gameState.lifeLog.filter(isMilestoneEvent)
                  : gameState.lifeLog
                ).map((ev, index) => (
                  <li
                    key={`${ev.kind}-${String(ev.month)}-${String(index)}`}
                    className={styles.logEntry}
                  >
                    {formatDomainEvent(ev, player.birthMonth, controller.world)}
                  </li>
                )))}
        </ul>
      </section>

      {activeTab === "character" && player !== undefined && household !== undefined && (
        <section
          className={cx(styles.card, styles.detailPanel)}
          aria-label={formatText(catalog, "ui.tab.character")}
        >
          <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.tab.character")}</h2>
          {(() => {
            const timeBudget = calculateMonthlyTimeBudget(
              player,
              household,
              gameState.characters,
              gameState.currentMonth
            );
            return (
              <div className={styles.detailGrid}>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>{formatText(catalog, "ui.educationLabel")}</div>
                  <div className={styles.statusValue}>
                    {formatText(catalog, `education.${player.educationStage}`)}
                  </div>
                </div>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>{formatText(catalog, "ui.employmentLabel")}</div>
                  <div className={styles.statusValue}>{formatEmployment(catalog, player.employment)}</div>
                </div>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>{formatText(catalog, "ui.healthLabel")}</div>
                  <div className={styles.statusValue}>
                    {`${formatText(catalog, `health.condition.${player.health.condition}`)} (기능 ${String(
                      Math.round(player.health.functionalCapacity * 100)
                    )}%)`}
                  </div>
                </div>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>{formatText(catalog, "ui.timeBudgetLabel")}</div>
                  <div className={styles.statusValue}>
                    {`${String(timeBudget.usedHours)}h / ${String(timeBudget.totalHours)}h (근로 ${String(
                      timeBudget.workHours
                    )}h · 훈련 ${String(timeBudget.trainingHours)}h · 돌봄 ${String(
                      timeBudget.childcareHours
                    )}h · 여력 ${String(timeBudget.remainingHours)}h)`}
                  </div>
                </div>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>역량 지표</div>
                  <div className={styles.statusValue}>
                    {`문제해결 ${String(Math.round(player.attributes.problemSolving * 100))}% · 실용 ${String(
                      Math.round(player.attributes.practical * 100)
                    )}% · 사회성 ${String(Math.round(player.attributes.social * 100))}% · 자기조절 ${String(
                      Math.round(player.attributes.selfRegulation * 100)
                    )}%`}
                  </div>
                </div>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>{formatText(catalog, "ui.lifeFocusLabel")}</div>
                  <div className={styles.statusValue}>
                    {formatText(catalog, `lifeFocus.${gameState.policy.lifeFocus ?? "balanced"}`)}
                  </div>
                </div>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>보유 기술</div>
                  <div className={styles.statusValue}>
                    {Object.keys(player.skills).length === 0
                      ? "아직 익힌 기술 없음"
                      : Object.entries(player.skills)
                          .map(([k, v]) => `${catalog[`skill.${k}`] ?? k}: ${String(Math.round(v * 100))}%`)
                          .join(", ")}
                  </div>
                </div>
              </div>
            );
          })()}
          <p className={styles.hint}>{formatText(catalog, "ui.keyboardHint")}</p>
        </section>
      )}

      {activeTab === "household" && player !== undefined && household !== undefined && (
        <section
          className={cx(styles.card, styles.detailPanel)}
          aria-label={formatText(catalog, "ui.tab.household")}
        >
          <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.tab.household")}</h2>
          <div className={styles.detailGrid}>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.carePlacementLabel")}</div>
              <div className={styles.statusValue}>
                {formatCarePlacement(catalog, player.carePlacement)}
              </div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.netWorthLabel")}</div>
              <div className={styles.statusValue}>
                {formatUsdCents(calculateNetWorthCents(player))}
              </div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.housingLabel")}</div>
              <div className={styles.statusValue}>
                {formatText(catalog, household.housingTypeKey)}
              </div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>가구 구성원</div>
              <div className={styles.statusValue}>
                {household.memberIds
                  .map((id) => gameState.characters[id]?.name ?? id)
                  .join(", ")}
              </div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>관계 목록</div>
              <div className={styles.statusValue}>
                {gameState.relationships
                  .filter((rel) => rel.fromId === player.id)
                  .map((rel) => {
                    const targetChar = gameState.characters[rel.toId];
                    const targetName = targetChar?.name ?? rel.toId;
                    const kindLabel = formatText(catalog, `relationship.${rel.kind}`);
                    const obs = getRelationshipObservationState(player, rel, gameState.characters);
                    const deceasedNote = obs.knownDeceased ? "·사망" : "";
                    const statusNote =
                      targetChar === undefined
                        ? formatText(catalog, "ui.unknownFact")
                        : obs.isRemoteUnobserved
                          ? formatText(catalog, "ui.unknownRemoteFact")
                          : `유대 ${String(Math.round(rel.closeness * 100))}% · 신뢰 ${String(
                              Math.round(rel.trust * 100)
                            )}%`;
                    return `${targetName}(${kindLabel}${deceasedNote}, ${statusNote})`;
                  })
                  .join(", ")}
              </div>
            </div>
          </div>
        </section>
      )}

      {activeTab === "finance" && player !== undefined && household !== undefined && (
        <section
          className={cx(styles.card, styles.detailPanel)}
          aria-label={formatText(catalog, "ui.tab.finance")}
        >
          <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.tab.finance")}</h2>
          <div className={styles.detailGrid}>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.personalCash")}</div>
              <div className={styles.statusValue}>{formatUsdCents(player.cashCents)}</div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.savingsAssets")}</div>
              <div className={styles.statusValue}>{formatUsdCents(player.savingsAssetsCents)}</div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.personalArrears")}</div>
              <div className={styles.statusValue}>{formatUsdCents(player.arrearsCents)}</div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.debtRemaining")}</div>
              <div className={styles.statusValue}>
                {formatUsdCents(
                  player.debts.reduce(
                    (acc, d) =>
                      d.status === "active" || d.status === "defaulted"
                        ? acc + d.remainingCents
                        : acc,
                    0
                  ) as typeof player.cashCents
                )}
              </div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.netWorthLabel")}</div>
              <div className={styles.statusValue}>
                {formatUsdCents(calculateNetWorthCents(player))}
              </div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.housingLabel")}</div>
              <div className={styles.statusValue}>
                {formatText(catalog, `housingTier.${player.housingTier}`)}
              </div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.householdCash")}</div>
              <div className={styles.statusValue}>{formatUsdCents(household.cashCents)}</div>
            </div>
            <div className={styles.detailBox}>
              <div className={styles.statusLabel}>{formatText(catalog, "ui.householdArrears")}</div>
              <div className={styles.statusValue}>{formatUsdCents(household.arrearsCents)}</div>
            </div>
          </div>
        </section>
      )}

      {activeTab === "world" && player !== undefined && (
        <section
          className={cx(styles.card, styles.detailPanel)}
          aria-label={formatText(catalog, "ui.tab.world")}
        >
          <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.tab.world")}</h2>
          {currentRegionDef !== undefined && currentRegionState !== undefined && (
            <>
              <p className={styles.encounterBody}>
                {`${formatRegionName(controller.world, player.regionId)} — ${formatText(
                  catalog,
                  currentRegionDef.descriptionKey
                )}`}
              </p>
              <div className={styles.detailGrid}>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>지역 배경 인구(추정)</div>
                  <div className={styles.statusValue}>
                    {`${getRegionPopulationTotal(currentRegionState).toLocaleString("ko-KR")}명`}
                  </div>
                </div>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>지역 경기 지수</div>
                  <div className={styles.statusValue}>
                    {currentRegionState.economyDemandIndex.toFixed(2)}
                  </div>
                </div>
                <div className={styles.detailBox}>
                  <div className={styles.statusLabel}>알려진 지역 기관</div>
                  <div className={styles.statusValue}>
                    {Object.values(gameState.organizations)
                      .filter((o) => o.regionId === player.regionId)
                      .map(
                        (o) =>
                          `${formatText(catalog, o.nameKey)} [${
                            o.status === "operating" ? "운영 중" : "운영 종료"
                          }] (${String(getTotalOccupiedSlots(o))}/${String(o.capacity)}명)`
                      )
                      .join(", ") || formatText(catalog, "ui.unknownFact")}
                  </div>
                </div>
              </div>
              {ageYears >= 18 &&
                gameState.phase.kind === "advancing" &&
                player.incarceratedMonthsRemaining === 0 && (
                <div className={styles.buttonRow}>
                  {availableRoutes.map((route) => (
                    <button
                      key={route.id}
                      type="button"
                      className={styles.button}
                      onClick={() => {
                        dispatchCommand({
                          kind: "move-region",
                          toRegionId: asRegionId(route.toRegionId)
                        });
                      }}
                    >
                      {formatText(catalog, "ui.moveRegion", {
                        region: formatRegionName(controller.world, route.toRegionId),
                        cost: formatUsdCents(asCents(route.moveCostCents))
                      })}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      )}

      <section
        className={cx(styles.card, styles.actionPanel)}
        aria-label={formatText(catalog, "ui.currentActionTitle")}
        aria-live="polite"
      >
        {gameState.phase.kind === "awaiting-choice" && activeEncounter !== null && (
          <>
            <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.currentActionTitle")}</h2>
            {activeEncounter.sourceEncounterId !== undefined && (
              <div className={styles.followupBadge}>
                {formatText(catalog, "ui.followupContext")}
              </div>
            )}
            {activeEncounter.participantIds.length > 1 && (
              <p className={styles.hint}>
                {`${formatText(catalog, "ui.encounterParticipants")}: ${activeEncounter.participantIds
                  .slice(1)
                  .map((pid) => {
                    const targetChar = gameState.characters[pid];
                    const rel = gameState.relationships.find(
                      (r) => r.fromId === player?.id && r.toId === pid
                    );
                    const relText =
                      rel !== undefined ? ` (${formatText(catalog, `relationship.${rel.kind}`)})` : "";
                    return `${targetChar?.name ?? pid}${relText}`;
                  })
                  .join(", ")}`}
              </p>
            )}
            <p className={styles.encounterBody}>
              {formatText(catalog, activeEncounter.narrativeKey)}
            </p>
            <div className={styles.choiceList}>
              {activeEncounter.availableChoiceIds.map((choiceId, idx) => {
                const choiceDef = encounterDef?.choices.find((c) => c.id === choiceId);
                const label =
                  choiceDef !== undefined ? formatText(catalog, choiceDef.labelKey) : choiceId;
                const previewHint =
                  choiceDef !== undefined ? formatEncounterChoicePreview(catalog, choiceDef) : "";
                const isSelected = idx === selectedChoiceIdx;
                return (
                  <button
                    key={choiceId}
                    type="button"
                    data-choice-idx={idx}
                    className={cx(styles.choiceButton, isSelected && styles.choiceButtonSelected)}
                    onClick={() => {
                      setSelectedChoiceIdx(idx);
                      dispatchCommand({
                        kind: "choose",
                        encounterId: activeEncounter.encounterId,
                        choiceId
                      });
                    }}
                  >
                    {`${String(idx + 1)}. ${label}${previewHint}`}
                  </button>
                );
              })}
              {activeEncounter.unavailableChoices.map((locked) => {
                const choiceDef = encounterDef?.choices.find((c) => c.id === locked.choiceId);
                const label =
                  choiceDef !== undefined
                    ? formatText(catalog, choiceDef.labelKey)
                    : locked.choiceId;
                return (
                  <div key={locked.choiceId} className={styles.choiceLocked} aria-disabled="true">
                    {`${label} (${formatText(catalog, locked.reasonKey)})`}
                  </div>
                );
              })}
            </div>
            <p className={styles.hint}>
              {formatText(catalog, "ui.awaitingChoiceHint")} ({formatText(catalog, "ui.keyboardHint")})
            </p>
          </>
        )}

        {gameState.phase.kind === "advancing" && (
          <>
            <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.currentActionTitle")}</h2>
            <div className={styles.formRow}>
              <label htmlFor="policy-select">{formatText(catalog, "ui.policyLabel")}</label>
              <select
                id="policy-select"
                className={styles.select}
                value={gameState.policy.savingsFocus}
                onChange={(e) => {
                  const nextFocus = e.target.value as SavingsFocus;
                  dispatchCommand({
                    kind: "set-policy",
                    policy: { ...gameState.policy, savingsFocus: nextFocus }
                  });
                }}
              >
                <option value="balanced">{formatText(catalog, "policy.balanced")}</option>
                <option value="frugal">{formatText(catalog, "policy.frugal")}</option>
                <option value="invest-savings">{formatText(catalog, "policy.invest-savings")}</option>
              </select>

              <label htmlFor="activity-select">{formatText(catalog, "ui.activityFocusLabel")}</label>
              <select
                id="activity-select"
                className={styles.select}
                value={gameState.policy.activityFocus}
                onChange={(e) => {
                  const nextActivity = e.target.value as ChildhoodActivityFocus;
                  dispatchCommand({
                    kind: "set-policy",
                    policy: { ...gameState.policy, activityFocus: nextActivity }
                  });
                }}
              >
                <option value="balanced">{formatText(catalog, "activity.balanced")}</option>
                <option value="study">{formatText(catalog, "activity.study")}</option>
                <option value="workshop">{formatText(catalog, "activity.workshop")}</option>
                <option value="social">{formatText(catalog, "activity.social")}</option>
                <option value="household-help">{formatText(catalog, "activity.household-help")}</option>
              </select>

              {ageYears >= 18 && (
                <>
                  <label htmlFor="career-select">{formatText(catalog, "ui.careerFocusLabel")}</label>
                  <select
                    id="career-select"
                    className={styles.select}
                    value={gameState.policy.careerFocus}
                    onChange={(e) => {
                      const nextCareer = e.target.value as CareerFocus;
                      dispatchCommand({
                        kind: "set-policy",
                        policy: { ...gameState.policy, careerFocus: nextCareer }
                      });
                    }}
                  >
                    <option value="steady">{formatText(catalog, "career.steady")}</option>
                    <option value="auto-job-search">{formatText(catalog, "career.auto-job-search")}</option>
                    <option value="prioritize-training">{formatText(catalog, "career.prioritize-training")}</option>
                  </select>

                  <label htmlFor="life-focus-select">{formatText(catalog, "ui.lifeFocusLabel")}</label>
                  <select
                    id="life-focus-select"
                    className={styles.select}
                    value={gameState.policy.lifeFocus ?? "balanced"}
                    onChange={(e) => {
                      const nextLifeFocus = e.target.value as LifeFocus;
                      dispatchCommand({
                        kind: "set-policy",
                        policy: { ...gameState.policy, lifeFocus: nextLifeFocus }
                      });
                    }}
                  >
                    <option value="balanced">{formatText(catalog, "lifeFocus.balanced")}</option>
                    <option value="family-care">{formatText(catalog, "lifeFocus.family-care")}</option>
                    <option value="career-craft">{formatText(catalog, "lifeFocus.career-craft")}</option>
                    <option value="community-roots">{formatText(catalog, "lifeFocus.community-roots")}</option>
                    <option value="personal-freedom">{formatText(catalog, "lifeFocus.personal-freedom")}</option>
                  </select>
                </>
              )}
            </div>
            <div className={styles.buttonRow}>
              <button
                type="button"
                className={cx(styles.button, styles.buttonPrimary)}
                onClick={() => {
                  dispatchCommand({ kind: "advance", maxMonths: 1 });
                }}
              >
                {formatText(catalog, "ui.advance1Month")}
              </button>
              <button
                type="button"
                className={styles.button}
                onClick={() => {
                  dispatchCommand({ kind: "advance", maxMonths: 12 });
                }}
              >
                {formatText(catalog, "ui.advance12Months")}
              </button>
              <button
                type="button"
                className={styles.button}
                onClick={() => {
                  dispatchCommand({ kind: "advance", maxMonths: 120 });
                }}
              >
                {formatText(catalog, "ui.advanceToChoice")}
              </button>
              {ageYears >= 18 &&
                ageYears < 65 &&
                player?.employment.kind === "unemployed" &&
                player.incarceratedMonthsRemaining === 0 && (
                <>
                  {eligibleAdultOccupations.length > 0 && (
                    <select
                      aria-label={formatText(catalog, "ui.occupationChoiceLabel")}
                      className={styles.select}
                      value={effectiveSelectedOccupationId}
                      onChange={(event) => {
                        setSelectedOccupationId(event.target.value);
                      }}
                    >
                      <option value="auto">{formatText(catalog, "ui.occupationChoiceAuto")}</option>
                      {eligibleAdultOccupations.map((occ) => {
                        const demand =
                          gameState.worldRegions[player.regionId]?.economyDemandIndex ?? 1.0;
                        const wage = calculateDynamicOccupationWageCents(
                          occ.monthlyWageCents,
                          demand,
                          player
                        );
                        return (
                          <option key={occ.id} value={occ.id}>
                            {`${formatText(catalog, occ.titleKey)} (${formatUsdCents(wage)}/월)`}
                          </option>
                        );
                      })}
                    </select>
                  )}
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => {
                      dispatchCommand({
                        kind: "perform-action",
                        action: "seek-adult-employment",
                        ...(effectiveSelectedOccupationId !== "auto"
                          ? { occupationId: effectiveSelectedOccupationId }
                          : {})
                      });
                    }}
                  >
                    {formatText(catalog, "ui.seekEmployment")}
                  </button>
                </>
              )}
              {ageYears >= 18 &&
                player !== undefined &&
                household !== undefined &&
                player.incarceratedMonthsRemaining === 0 &&
                ((player.arrearsCents as number) > 0 || (household.arrearsCents as number) > 0) && (
                <>
                  {(player.arrearsCents as number) > 0 && (
                    <button
                      type="button"
                      className={styles.button}
                      onClick={() => {
                        dispatchCommand({ kind: "perform-action", action: "pay-arrears" });
                      }}
                    >
                      {formatText(catalog, "ui.payArrears")}
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.button}
                    disabled={
                      adultActionAvailability !== null &&
                      !adultActionAvailability.actions["negotiate-arrears"].available
                    }
                    onClick={() => {
                      dispatchCommand({ kind: "perform-action", action: "negotiate-arrears" });
                    }}
                  >
                    {formatText(catalog, "ui.negotiateArrears")}
                  </button>
                </>
              )}
              {ageYears >= 18 && (player?.incarceratedMonthsRemaining ?? 0) === 0 && (
                <>
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => {
                      dispatchCommand({ kind: "perform-action", action: "apply-benefits" });
                    }}
                  >
                    {formatText(catalog, "ui.applyBenefits")}
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => {
                      dispatchCommand({ kind: "perform-action", action: "take-loan" });
                    }}
                  >
                    {formatText(catalog, "ui.takeLoan")}
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => {
                      dispatchCommand({ kind: "perform-action", action: "upgrade-housing" });
                    }}
                  >
                    {formatText(catalog, "ui.upgradeHousing")}
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => {
                      dispatchCommand({ kind: "perform-action", action: "downgrade-housing" });
                    }}
                  >
                    {formatText(catalog, "ui.downgradeHousing")}
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => {
                      dispatchCommand({ kind: "perform-action", action: "deposit-savings" });
                    }}
                  >
                    {formatText(catalog, "ui.depositSavings")}
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => {
                      dispatchCommand({ kind: "perform-action", action: "withdraw-savings" });
                    }}
                  >
                    {formatText(catalog, "ui.withdrawSavings")}
                  </button>
                  {livingRelationships.length > 0 && (
                    <>
                      <select
                        aria-label={formatText(catalog, "ui.targetRelationshipLabel")}
                        className={styles.select}
                        value={effectiveRelTargetId}
                        onChange={(e) => {
                          setSelectedRelTargetId(e.target.value);
                        }}
                      >
                        <option value="auto">{formatText(catalog, "ui.targetRelationshipAuto")}</option>
                        {livingRelationships.map((rel) => {
                          const targetChar = gameState.characters[rel.toId];
                          return (
                            <option key={rel.toId} value={rel.toId}>
                              {`${targetChar?.name ?? rel.toId} (${formatText(
                                catalog,
                                `relationship.${rel.kind}`
                              )}, 유대 ${String(Math.round(rel.closeness * 100))}%)`}
                            </option>
                          );
                        })}
                      </select>
                      <select
                        aria-label={formatText(catalog, "ui.nurtureModeLabel")}
                        className={styles.select}
                        value={selectedNurtureMode}
                        onChange={(e) => {
                          const mode = e.target.value;
                          if (mode === "contact" || mode === "gift-support" || mode === "shared-outing") {
                            setSelectedNurtureMode(mode);
                          }
                        }}
                      >
                        <option value="contact">{formatText(catalog, "ui.nurtureMode.contact")}</option>
                        <option value="gift-support">
                          {formatText(catalog, "ui.nurtureMode.gift-support")}
                        </option>
                        <option value="shared-outing">
                          {formatText(catalog, "ui.nurtureMode.shared-outing")}
                        </option>
                      </select>
                    </>
                  )}
                  <button
                    type="button"
                    className={styles.button}
                    disabled={
                      adultActionAvailability !== null &&
                      !adultActionAvailability.actions["nurture-relationship"].available
                    }
                    onClick={() => {
                      dispatchCommand({
                        kind: "perform-action",
                        action: "nurture-relationship",
                        nurtureMode: selectedNurtureMode,
                        ...(effectiveRelTargetId !== "auto"
                          ? { targetCharacterId: asCharacterId(effectiveRelTargetId) }
                          : {})
                      });
                    }}
                  >
                    {formatText(catalog, "ui.nurtureRelationship")}
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    disabled={
                      adultActionAvailability !== null &&
                      !adultActionAvailability.actions["community-engagement"].available
                    }
                    onClick={() => {
                      dispatchCommand({ kind: "perform-action", action: "community-engagement" });
                    }}
                  >
                    {formatText(catalog, "ui.communityEngagement")}
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    disabled={
                      adultActionAvailability !== null &&
                      !adultActionAvailability.actions["enjoy-surplus-experience"].available
                    }
                    onClick={() => {
                      dispatchCommand({
                        kind: "perform-action",
                        action: "enjoy-surplus-experience"
                      });
                    }}
                  >
                    {formatText(catalog, "ui.enjoySurplusExperience")}
                  </button>
                </>
              )}
            </div>
            {adultTimeBudget !== null && adultActionAvailability !== null && player !== undefined && (
              <>
                <p className={styles.hint}>
                  {`현재 여력: ${String(adultTimeBudget.remainingHours)}h / ${String(
                    adultTimeBudget.totalHours
                  )}h (자유·방향 ${String(adultTimeBudget.discretionaryHoursUsed)}h 사용) · 미납금: ${formatUsdCents(
                    player.arrearsCents
                  )} · 방향: ${formatText(
                    catalog,
                    `lifeFocus.${gameState.policy.lifeFocus ?? "balanced"}`
                  )} (분기 ${String(
                    LIFE_FOCUS_QUARTERLY_HOURS[gameState.policy.lifeFocus ?? "balanced"]
                  )}h)`}
                </p>
                <div className={styles.hint} aria-label="개인 목표 행동 안내">
                  {(() => {
                    const nurture = adultActionAvailability.actions["nurture-relationship"];
                    const comm = adultActionAvailability.actions["community-engagement"];
                    const surplus = adultActionAvailability.actions["enjoy-surplus-experience"];
                    const neg = adultActionAvailability.actions["negotiate-arrears"];
                    const statusSuffix = (
                      item: typeof nurture
                    ): string => {
                      if (item.available) {
                        return "실행 가능";
                      }
                      if (item.cooldownMonthsRemaining > 0 && item.reason === "action-cooldown") {
                        return `쿨타임 ${String(item.cooldownMonthsRemaining)}개월 남음`;
                      }
                      return item.reason !== undefined
                        ? `불가: ${formatCommandError(catalog, item.reason)}`
                        : "실행 불가";
                    };
                    const nurtureRecipient =
                      nurture.resolvedTargetName !== undefined
                        ? (nurture.recipientCashGainCents ?? 0) > 0
                          ? ` · 대상 ${nurture.resolvedTargetName} (+${formatUsdCents(
                              nurture.recipientCashGainCents ?? asCents(0)
                            )} 수령)`
                          : ` · 대상 ${nurture.resolvedTargetName} (현금 수령 없음)`
                        : "";
                    const surplusUpcoming =
                      surplus.upcomingEssentialCostCents !== undefined
                        ? ` · 다음 달 예상 필수 생활비 ${formatUsdCents(surplus.upcomingEssentialCostCents)}`
                        : "";
                    const surplusWarning = surplus.opportunityCostWarning
                      ? ` · 기회비용 주의: 지출 후 현금이 다음 달 필수 생활비보다 적거나 미납·부채(${formatUsdCents(
                          surplus.outstandingArrearsAndDebtCents ?? asCents(0)
                        )})가 남아 있습니다.`
                      : "";
                    return (
                      <>
                        <div>
                          {`돌봄·연락: ${String(nurture.hoursRequired)}h · ${formatUsdCents(
                            nurture.cashCostCents
                          )}${nurtureRecipient} — ${statusSuffix(nurture)}`}
                        </div>
                        <div>
                          {`지역사회 활동: ${String(comm.hoursRequired)}h · $0 — ${statusSuffix(comm)}`}
                        </div>
                        <div>
                          {`여유 생활·경험: ${String(surplus.hoursRequired)}h · ${formatUsdCents(
                            surplus.cashCostCents
                          )} (현금 ${formatUsdCents(
                            surplus.minimumCashRequiredCents ?? asCents(80000)
                          )} & 유동자산 ${formatUsdCents(
                            surplus.minimumLiquidAssetsCents ?? asCents(200000)
                          )} 이상 필요)${surplusUpcoming} — ${statusSuffix(surplus)}${surplusWarning}`}
                        </div>
                        {((player.arrearsCents as number) > 0 ||
                          ((household?.arrearsCents ?? 0) as number) > 0) && (
                          <div>
                            {`미납금 조정: ${String(neg.hoursRequired)}h · $0 — ${statusSuffix(neg)}`}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              </>
            )}
          </>
        )}

        {gameState.phase.kind === "ended" && (
          <>
            <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.lifeSummaryTitle")}</h2>
            <p className={styles.encounterBody}>
              {`${gameState.phase.summary.playerName} — ${formatAge(
                catalog,
                gameState.phase.summary.ageMonthsAtDeath
              )} (${formatText(catalog, gameState.phase.summary.causeKey)})`}
            </p>
            <p className={styles.hint}>
              {`${formatText(catalog, "ui.educationLabel")}: ${formatText(
                catalog,
                `education.${gameState.phase.summary.finalEducationStage}`
              )} · ${formatText(catalog, "ui.employmentLabel")}: ${formatEmployment(
                catalog,
                gameState.phase.summary.finalEmployment
              )}`}
            </p>
            <p className={styles.hint}>
              {`${formatText(catalog, "ui.personalCash")}: ${formatUsdCents(
                gameState.phase.summary.finalCashCents
              )} · ${formatText(catalog, "ui.savingsAssets")}: ${formatUsdCents(
                gameState.phase.summary.finalSavingsAssetsCents
              )} · ${formatText(catalog, "ui.personalArrears")}: ${formatUsdCents(
                gameState.phase.summary.finalArrearsCents
              )}`}
            </p>
            <p className={styles.hint}>
              {`${formatText(catalog, "ui.lifeSummaryGoalLabel")}: ${formatText(
                catalog,
                `lifeFocus.${gameState.phase.summary.finalLifeFocus ?? "balanced"}`
              )} · ${formatText(catalog, "ui.lifeSummaryRelationshipsLabel")}: 평생 ${String(
                gameState.phase.summary.relationshipCount
              )}명 (생존 ${String(
                gameState.phase.summary.livingRelationshipCount ??
                  gameState.phase.summary.relationshipCount
              )}명 · 깊은 유대 ${String(
                gameState.phase.summary.closeRelationshipCount ?? 0
              )}명, 고인 포함)`}
            </p>
            {gameState.phase.summary.lifeActionCounts !== undefined && (
              <p className={styles.hint}>
                {`${formatText(catalog, "ui.lifeSummaryExperiencesLabel")}: 채무 조정 ${String(
                  gameState.phase.summary.lifeActionCounts["negotiate-arrears"]
                )}회 · 관계 돌봄 ${String(
                  gameState.phase.summary.lifeActionCounts["nurture-relationship"]
                )}회 · 공동체 ${String(
                  gameState.phase.summary.lifeActionCounts["community-engagement"]
                )}회 · 여유 경험 ${String(
                  gameState.phase.summary.lifeActionCounts["enjoy-surplus-experience"]
                )}회 · 주요 결정 ${String(gameState.phase.summary.resolvedEncounterCount)}건`}
              </p>
            )}
            <div className={styles.buttonRow}>
              <button
                type="button"
                className={cx(styles.button, styles.buttonPrimary)}
                onClick={handleRandomSeed}
              >
                {formatText(catalog, "ui.replayButton")}
              </button>
            </div>
          </>
        )}
      </section>

      <section
        className={cx(styles.card, styles.newLifePanel)}
        aria-label={formatText(catalog, "ui.newLife")}
      >
        <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.newLife")}</h2>
        <div className={styles.formRow}>
          <label htmlFor="seed-input">{formatText(catalog, "ui.seedLabel")}</label>
          <input
            id="seed-input"
            className={styles.input}
            value={seedInput}
            onChange={(e) => {
              setSeedInput(e.target.value);
            }}
          />
          <button type="button" className={styles.button} onClick={handleStartNewLife}>
            {formatText(catalog, "ui.startGame")}
          </button>
          <button type="button" className={styles.button} onClick={handleRandomSeed}>
            {formatText(catalog, "ui.randomSeed")}
          </button>
        </div>
      </section>

      <section
        className={cx(styles.card, styles.savePanel)}
        aria-label={formatText(catalog, "ui.saveSectionTitle")}
      >
        <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.saveSectionTitle")}</h2>
        <div className={styles.formRow}>
          <label htmlFor="slot-input">{formatText(catalog, "ui.slotNameLabel")}</label>
          <input
            id="slot-input"
            className={styles.input}
            value={slotNameInput}
            onChange={(e) => {
              setSlotNameInput(e.target.value);
            }}
          />
          <button
            type="button"
            className={styles.button}
            onClick={() => {
              void handleSaveSlot();
            }}
          >
            {formatText(catalog, "ui.saveButton")}
          </button>
          <button type="button" className={styles.button} onClick={handleExport}>
            {formatText(catalog, "ui.exportButton")}
          </button>
        </div>

        {autosaveSlot !== undefined && (
          <div className={styles.slotItem}>
            <span>
              {`${formatText(catalog, "ui.autosaveTitle")} — ${autosaveSlot.playerName} (${String(
                autosaveSlot.ageYears
              )}세, 시드: ${autosaveSlot.seed})`}
            </span>
            <button
              type="button"
              className={styles.button}
              onClick={() => {
                void handleResumeAutosave();
              }}
            >
              {formatText(catalog, "ui.resumeAutosave")}
            </button>
          </div>
        )}

        {namedSlots.length === 0 ? (
          <p className={styles.hint}>{formatText(catalog, "ui.noSavedSlots")}</p>
        ) : (
          <ul className={styles.slotList}>
            {namedSlots.map((slot) => (
              <li key={slot.slotName} className={styles.slotItem}>
                <span>
                  {`${slot.slotName} — ${slot.playerName} (${String(slot.ageYears)}세, 시드: ${slot.seed})`}
                </span>
                <span className={styles.formRow}>
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => {
                      void handleLoadSlot(slot.slotName);
                    }}
                  >
                    {formatText(catalog, "ui.loadButton")}
                  </button>
                  <button
                    type="button"
                    className={cx(styles.button, styles.buttonDanger)}
                    onClick={() => {
                      void handleDeleteSlot(slot.slotName);
                    }}
                  >
                    {formatText(catalog, "ui.deleteButton")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}

        {exportedText.length > 0 && (
          <textarea
            aria-label={formatText(catalog, "ui.exportButton")}
            className={styles.textarea}
            readOnly
            value={exportedText}
          />
        )}

        <textarea
          aria-label={formatText(catalog, "ui.importButton")}
          className={styles.textarea}
          placeholder="내보낸 JSON 세이브를 여기에 붙여넣으세요"
          value={importText}
          onChange={(e) => {
            setImportText(e.target.value);
          }}
        />
        <div className={styles.buttonRow}>
          <button type="button" className={styles.button} onClick={handleImport}>
            {formatText(catalog, "ui.importButton")}
          </button>
        </div>
      </section>
    </main>
  );
}
