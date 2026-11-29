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
  asMonthIndex,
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
import { getBirthPreviewFacts } from "./birthPreview.js";
import { getLifeSummaryRelationships } from "./lifeSummary.js";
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
import {
  getAdditionalProgressOptions,
  getProgressStopReason,
  getRecommendedProgressMonths,
  type ProgressDurationMonths,
  type ProgressStopReason
} from "./timeProgression.js";
import styles from "./App.module.css";

type AppProps = Readonly<{
  saveStore?: SaveStore;
}>;

type ViewTab = "log" | "character" | "household" | "finance" | "world";
type AppView = "title" | "birth-preview" | "game" | "saves";

function cx(...parts: readonly (string | false | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === "string" && part.length > 0).join(" ");
}

function isObjectRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function createRandomSeed(sequence: number): string {
  return `leonida-${String(Math.floor(Math.random() * 1_000_000))}-${String(sequence)}`;
}

export function App({ saveStore }: AppProps) {
  const controller: SessionController = useMemo(() => {
    const world = loadDefaultWorld();
    const store = saveStore ?? createBrowserSaveStore();
    return createSessionController(world, store);
  }, [saveStore]);

  const { catalog } = controller.world;
  const [seedInput, setSeedInput] = useState("");
  const [hasCustomSeedInput, setHasCustomSeedInput] = useState(false);
  const [gameState, setGameState] = useState<GameState>(() =>
    controller.startNewLife("leonida-001")
  );
  const [view, setView] = useState<AppView>("title");
  const [hasActiveSession, setHasActiveSession] = useState(false);
  const [activeTab, setActiveTab] = useState<ViewTab>("log");
  const [logFilter, setLogFilter] = useState<"all" | "compact" | "milestones">("all");
  const [selectedChoiceIdx, setSelectedChoiceIdx] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showSaveRecovery, setShowSaveRecovery] = useState(false);
  const [slotNameInput, setSlotNameInput] = useState("slot-1");
  const [savedSlots, setSavedSlots] = useState<readonly SaveSlotRecord[]>([]);
  const [saveListStatus, setSaveListStatus] = useState<"loading" | "ready" | "error">("loading");
  const [birthPreviewState, setBirthPreviewState] = useState<GameState | null>(null);
  const [birthPreviewAnnouncement, setBirthPreviewAnnouncement] = useState("");
  const [isStartingNewLife, setIsStartingNewLife] = useState(false);
  const [isLoadingSave, setIsLoadingSave] = useState(false);
  const [pendingDeleteSlotName, setPendingDeleteSlotName] = useState<string | null>(null);
  const [pendingOverwriteSlotName, setPendingOverwriteSlotName] = useState<string | null>(null);
  const [importText, setImportText] = useState("");
  const [exportedText, setExportedText] = useState("");
  const [showHelp, setShowHelp] = useState(false);
  const [selectedOccupationId, setSelectedOccupationId] = useState("auto");
  const [selectedRelTargetId, setSelectedRelTargetId] = useState("auto");
  const [selectedNurtureMode, setSelectedNurtureMode] = useState<NurtureMode>("contact");
  const [timeProgressMessage, setTimeProgressMessage] = useState<string | null>(null);
  const loadSeqRef = useRef(0);
  const pendingAutosaveRef = useRef<Promise<SaveSlotRecord> | null>(null);
  const randomSeedSequenceRef = useRef(0);
  const detailTabRef = useRef<HTMLButtonElement | null>(null);
  const viewHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const lifeSummaryHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const newLifeStartButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousViewRef = useRef(view);
  const previousPhaseKindRef = useRef(gameState.phase.kind);
  const focusNewLifeStartOnTitleRef = useRef(false);

  const autosaveSlot = savedSlots.find((s) => s.slotName === AUTOSAVE_SLOT_NAME);
  const namedSlots = savedSlots.filter((s) => s.slotName !== AUTOSAVE_SLOT_NAME);

  const refreshSlots = useCallback(async () => {
    try {
      const slots = await controller.listSaves();
      setSavedSlots(slots);
      setSaveListStatus("ready");
    } catch {
      setSaveListStatus("error");
      setErrorMessage(formatText(catalog, "error.loadFailed"));
      setShowSaveRecovery(true);
    }
  }, [catalog, controller]);

  useEffect(() => {
    void refreshSlots();
  }, [refreshSlots]);

  useEffect(() => {
    const viewChanged = previousViewRef.current !== view;
    const deathJustOccurred =
      gameState.phase.kind === "ended" && previousPhaseKindRef.current !== "ended";
    const shouldFocusLifeSummary =
      view === "game" &&
      gameState.phase.kind === "ended" &&
      (viewChanged || deathJustOccurred);
    if (shouldFocusLifeSummary) {
      lifeSummaryHeadingRef.current?.focus();
    } else if (viewChanged) {
      if (view === "title" && focusNewLifeStartOnTitleRef.current) {
        newLifeStartButtonRef.current?.focus();
        focusNewLifeStartOnTitleRef.current = false;
      } else {
        viewHeadingRef.current?.focus();
      }
    }
    previousViewRef.current = view;
    previousPhaseKindRef.current = gameState.phase.kind;
  }, [gameState.phase.kind, view]);

  const nextRandomSeed = useCallback(() => {
    const sequence = randomSeedSequenceRef.current;
    randomSeedSequenceRef.current += 1;
    return createRandomSeed(sequence);
  }, []);

  const dispatchCommand = useCallback(
    (command: Command) => {
      const result = controller.dispatch(gameState, command);
      if (result.kind === "rejected") {
        setErrorMessage(formatCommandError(catalog, result.reason));
        setShowSaveRecovery(false);
        return;
      }
      const nextState = result.transition.state;
      if (command.kind === "advance") {
        const elapsedMonths = nextState.currentMonth - gameState.currentMonth;
        const stopReason = getProgressStopReason(
          nextState.phase.kind,
          elapsedMonths,
          command.maxMonths
        );
        const stopReasonKeys: Record<ProgressStopReason, string> = {
          choice: "ui.progressStoppedForChoice",
          death: "ui.progressStoppedForDeath",
          duration: "ui.progressDurationComplete",
          limit: "ui.progressReachedLimit"
        };
        setTimeProgressMessage(
          formatText(catalog, "ui.progressResult", {
            months: elapsedMonths,
            reason: formatText(catalog, stopReasonKeys[stopReason])
          })
        );
      } else {
        setTimeProgressMessage(null);
      }
      setErrorMessage(null);
      setShowSaveRecovery(false);
      setGameState(nextState);
      setSelectedChoiceIdx(0);
      // Autosave at stable decision boundaries & immediately after choices
      const pendingSave = controller.saveAutosave(nextState);
      pendingAutosaveRef.current = pendingSave;
      void pendingSave
        .then(() => refreshSlots())
        .catch(() => {
          setErrorMessage(formatText(catalog, "error.saveFailed"));
          setShowSaveRecovery(true);
        })
        .finally(() => {
          if (pendingAutosaveRef.current === pendingSave) {
            pendingAutosaveRef.current = null;
          }
        });
    },
    [catalog, controller, gameState, refreshSlots]
  );

  const handleRequestNewLife = useCallback((candidateSeed?: string) => {
    const requestedSeed = candidateSeed ?? (hasCustomSeedInput ? seedInput : nextRandomSeed());
    const trimmed = requestedSeed.trim();
    if (saveListStatus !== "ready") {
      setErrorMessage(
        formatText(
          catalog,
          saveListStatus === "loading" ? "error.savesChecking" : "error.savesUnavailable"
        )
      );
      setShowSaveRecovery(true);
      return;
    }
    if (trimmed.length === 0) {
      setErrorMessage(formatText(catalog, "error.invalidSeed"));
      setShowSaveRecovery(false);
      return;
    }
    loadSeqRef.current += 1;
    setErrorMessage(null);
    setShowSaveRecovery(false);
    setSeedInput(trimmed);
    setBirthPreviewAnnouncement(formatText(catalog, "ui.birthPreviewReady"));
    setBirthPreviewState(controller.startNewLife(trimmed));
    setView("birth-preview");
  }, [catalog, controller, hasCustomSeedInput, nextRandomSeed, saveListStatus, seedInput]);

  const handleRandomSeed = useCallback(() => {
    const randomSeed = nextRandomSeed();
    setHasCustomSeedInput(false);
    setSeedInput(randomSeed);
    handleRequestNewLife(randomSeed);
  }, [handleRequestNewLife, nextRandomSeed]);

  const handleReplay = () => {
    const randomSeed = nextRandomSeed();
    setHasCustomSeedInput(false);
    setSeedInput(randomSeed);
    handleRequestNewLife(randomSeed);
  };

  const handleRerollBirthPreview = () => {
    if (birthPreviewState === null || isStartingNewLife) {
      return;
    }
    const seed = nextRandomSeed();
    setSeedInput(seed);
    setHasCustomSeedInput(false);
    setBirthPreviewState(controller.startNewLife(seed));
    setBirthPreviewAnnouncement(formatText(catalog, "ui.birthPreviewRerolled"));
    setErrorMessage(null);
    setShowSaveRecovery(false);
  };

  const handleAcceptBirthPreview = async () => {
    if (birthPreviewState === null || isStartingNewLife) {
      return;
    }
    const requestSequence = ++loadSeqRef.current;
    const nextState = birthPreviewState;
    setIsStartingNewLife(true);
    setErrorMessage(null);
    setShowSaveRecovery(false);
    try {
      // Persist the new initial state before it replaces the session or autosave target.
      await controller.saveAutosave(nextState);
      if (requestSequence !== loadSeqRef.current) {
        return;
      }
      setGameState(nextState);
      setTimeProgressMessage(null);
      setHasActiveSession(true);
      setSelectedChoiceIdx(0);
      setActiveTab("log");
      setBirthPreviewState(null);
      setBirthPreviewAnnouncement("");
      setView("game");
      await refreshSlots();
    } catch {
      if (requestSequence === loadSeqRef.current) {
        setErrorMessage(formatText(catalog, "error.newLifeSaveFailed"));
        setShowSaveRecovery(true);
      }
    } finally {
      if (requestSequence === loadSeqRef.current) {
        setIsStartingNewLife(false);
      }
    }
  };

  const handleReturnToTitle = () => {
    loadSeqRef.current += 1;
    setErrorMessage(null);
    setShowSaveRecovery(false);
    setBirthPreviewState(null);
    setBirthPreviewAnnouncement("");
    setView("title");
  };

  const handleOpenSaveManagement = () => {
    setBirthPreviewState(null);
    setBirthPreviewAnnouncement("");
    setView("saves");
  };

  const handleReturnToSession = () => {
    setBirthPreviewState(null);
    setBirthPreviewAnnouncement("");
    setView("game");
  };

  const handleReviewCurrentEnding = () => {
    if (gameState.phase.kind !== "ended") {
      return;
    }
    setActiveTab("log");
    setView("game");
  };

  const handleReturnToBirthPreview = () => {
    if (birthPreviewState !== null) {
      setView("birth-preview");
    }
  };

  const handleBackFromBirthPreview = () => {
    focusNewLifeStartOnTitleRef.current = true;
    handleReturnToTitle();
  };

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
  const recommendedProgressMonths = getRecommendedProgressMonths(ageYears);
  const additionalProgressOptions = getAdditionalProgressOptions(ageYears);
  const formatProgressButtonLabel = (months: ProgressDurationMonths): string =>
    months === 120
      ? formatText(catalog, "ui.advanceToChoice")
      : formatText(catalog, "ui.advanceMonths", { months });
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

  const saveNamedSlot = async (slotName: string) => {
    try {
      await controller.saveToSlot(slotName, gameState);
      setErrorMessage(null);
      setShowSaveRecovery(false);
      setPendingOverwriteSlotName(null);
      await refreshSlots();
    } catch {
      setErrorMessage(formatText(catalog, "error.saveFailed"));
      setShowSaveRecovery(true);
    }
  };

  const handleSaveSlot = async () => {
    const slotName = slotNameInput.trim();
    if (slotName.length === 0 || slotName === AUTOSAVE_SLOT_NAME) {
      setErrorMessage(formatText(catalog, "error.emptySlotName"));
      setShowSaveRecovery(false);
      return;
    }
    if (!hasActiveSession) {
      setErrorMessage(formatText(catalog, "error.noActiveSessionToSave"));
      setShowSaveRecovery(false);
      return;
    }
    if (namedSlots.some((slot) => slot.slotName === slotName)) {
      setErrorMessage(null);
      setPendingOverwriteSlotName(slotName);
      return;
    }
    await saveNamedSlot(slotName);
  };

  const handleConfirmOverwrite = async () => {
    if (pendingOverwriteSlotName !== null) {
      await saveNamedSlot(pendingOverwriteSlotName);
    }
  };

  const activateRestoredState = async (
    state: GameState,
    requestSequence: number,
    persistAsAutosave: boolean,
    preserveBirthPreview = false
  ) => {
    try {
      if (persistAsAutosave) {
        // A selected save becomes the next continue target only after its write succeeds.
        await controller.saveAutosave(state);
      }
      if (requestSequence !== loadSeqRef.current) {
        return;
      }
      setErrorMessage(null);
      setShowSaveRecovery(false);
      setGameState(state);
      setTimeProgressMessage(null);
      setHasActiveSession(true);
      setSelectedChoiceIdx(0);
      setActiveTab("log");
      if (!preserveBirthPreview) {
        setBirthPreviewState(null);
        setBirthPreviewAnnouncement("");
      }
      setView("game");
      if (persistAsAutosave) {
        await refreshSlots();
      }
    } catch {
      if (requestSequence === loadSeqRef.current) {
        setErrorMessage(formatText(catalog, "error.activateSaveFailed"));
        setShowSaveRecovery(true);
      }
    }
  };

  const applyImportedSaveResult = async (
    res: Awaited<ReturnType<SessionController["loadFromSlot"]>>,
    requestSequence: number,
    persistAsAutosave: boolean,
    preserveBirthPreview = false
  ) => {
    if (res === undefined) {
      setErrorMessage(formatText(catalog, "error.saveNotFound"));
      setShowSaveRecovery(true);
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
      setShowSaveRecovery(true);
      return;
    }
    await activateRestoredState(res.state, requestSequence, persistAsAutosave, preserveBirthPreview);
  };

  const handleLoadSlot = async (slotName: string) => {
    const reqSeq = ++loadSeqRef.current;
    setIsLoadingSave(true);
    try {
      const res = await controller.loadFromSlot(slotName);
      if (reqSeq !== loadSeqRef.current) {
        return;
      }
      await applyImportedSaveResult(res, reqSeq, true);
    } catch {
      setErrorMessage(formatText(catalog, "error.loadFailed"));
      setShowSaveRecovery(true);
    } finally {
      setIsLoadingSave(false);
    }
  };

  const handleResumeAutosave = async () => {
    const reqSeq = ++loadSeqRef.current;
    setIsLoadingSave(true);
    try {
      const pendingSave = pendingAutosaveRef.current;
      if (pendingSave !== null) {
        try {
          await pendingSave;
        } catch {
          setErrorMessage(formatText(catalog, "error.saveFailed"));
          setShowSaveRecovery(true);
          return;
        }
      }
      const res = await controller.loadAutosave();
      if (reqSeq !== loadSeqRef.current) {
        return;
      }
      await applyImportedSaveResult(res, reqSeq, false);
    } catch {
      setErrorMessage(formatText(catalog, "error.loadFailed"));
      setShowSaveRecovery(true);
    } finally {
      setIsLoadingSave(false);
    }
  };

  const handleReviewEndedAutosave = async () => {
    if (isLoadingSave) {
      return;
    }
    const requestSequence = ++loadSeqRef.current;
    setIsLoadingSave(true);
    try {
      const result = await controller.loadAutosave();
      if (requestSequence !== loadSeqRef.current) {
        return;
      }
      if (result?.kind === "ok" && result.state.phase.kind !== "ended") {
        setErrorMessage(formatText(catalog, "error.saveNotEnded"));
        setShowSaveRecovery(false);
        return;
      }
      await applyImportedSaveResult(result, requestSequence, false, true);
    } catch {
      setErrorMessage(formatText(catalog, "error.loadFailed"));
      setShowSaveRecovery(true);
    } finally {
      setIsLoadingSave(false);
    }
  };

  const handleDeleteSlot = async (slotName: string) => {
    try {
      await controller.deleteSlot(slotName);
      setPendingDeleteSlotName(null);
      await refreshSlots();
    } catch {
      setErrorMessage(formatText(catalog, "error.saveFailed"));
      setShowSaveRecovery(true);
    }
  };

  const handleRequestDeleteSlot = (slotName: string) => {
    setPendingDeleteSlotName(slotName);
    setPendingOverwriteSlotName(null);
  };

  const handleExportCurrent = () => {
    const slotName = slotNameInput.trim() || "slot-1";
    setExportedText(controller.exportJson(gameState, slotName));
  };

  const handleExportSavedSlot = (slot: SaveSlotRecord) => {
    const record: unknown = slot;
    const envelope = isObjectRecord(record) ? record["envelope"] : undefined;
    if (!isObjectRecord(envelope)) {
      setErrorMessage(formatText(catalog, "error.invalidSaveFile"));
      setShowSaveRecovery(true);
      return;
    }
    const json = JSON.stringify(envelope, null, 2);
    setExportedText(json);
    const slotName = isObjectRecord(record) ? record["slotName"] : undefined;
    setSlotNameInput(typeof slotName === "string" && slotName !== AUTOSAVE_SLOT_NAME ? slotName : "slot-1");
  };

  const handleImport = async () => {
    const reqSeq = ++loadSeqRef.current;
    const res = controller.importJson(importText);
    setIsLoadingSave(true);
    try {
      await applyImportedSaveResult(res, reqSeq, true);
    } finally {
      setIsLoadingSave(false);
    }
  };

  const currentRegionDef =
    player !== undefined ? controller.world.regionsById.get(player.regionId) : undefined;
  const currentRegionState =
    player !== undefined ? gameState.worldRegions[player.regionId] : undefined;
  const availableRoutes =
    player !== undefined ? (controller.world.routesFromRegion.get(player.regionId) ?? []) : [];

  const slotSummary = (slot: SaveSlotRecord) => {
    const record: unknown = slot;
    const envelope = isObjectRecord(record) ? record["envelope"] : undefined;
    const state = isObjectRecord(envelope) ? envelope["state"] : undefined;
    const savedMonth = isObjectRecord(state) ? state["currentMonth"] : undefined;
    const dateLabel =
      typeof savedMonth === "number" && Number.isInteger(savedMonth) && savedMonth >= 0
        ? formatCalendarMonth(asMonthIndex(savedMonth))
        : formatText(catalog, "ui.unknownSavedDate");
    const playerName = isObjectRecord(record) && typeof record["playerName"] === "string"
      ? record["playerName"]
      : formatText(catalog, "ui.unknownSavedName");
    const age = isObjectRecord(record) && typeof record["ageYears"] === "number"
      ? `${String(record["ageYears"])}세`
      : "나이 확인 불가";
    const ended = isObjectRecord(record) && record["ended"] === true;
    return `${playerName} · ${age} · ${dateLabel}${ended ? " · 생애 종료" : ""}`;
  };

  const errorBanner =
    errorMessage === null ? null : (
      <div role="alert" className={cx(styles.errorBanner, styles.menuAlert)}>
        <span>{errorMessage}</span>
      </div>
    );

  const birthPreviewFacts =
    birthPreviewState === null ? undefined : getBirthPreviewFacts(birthPreviewState);
  const lifeSummaryRelationships =
    gameState.phase.kind === "ended" ? getLifeSummaryRelationships(gameState) : [];
  const lifeSummary = gameState.phase.kind === "ended" ? gameState.phase.summary : null;
  const lifeSummaryMilestones =
    lifeSummary === null ? [] : gameState.lifeLog.filter(isMilestoneEvent);
  const lifeSummaryBirthEvent =
    lifeSummary === null
      ? undefined
      : gameState.lifeLog.find((event) => event.kind === "born");
  const birthPreviewMonthlyMargin =
    birthPreviewFacts === undefined
      ? 0
      : (birthPreviewFacts.monthlyIncomeCents as number) -
        (birthPreviewFacts.monthlyEssentialCostCents as number);

  if (view === "birth-preview") {
    if (birthPreviewFacts === undefined) {
      return (
        <main className={styles.menuShell}>
          <header className={styles.menuHeader}>
            <h1 ref={viewHeadingRef} tabIndex={-1} className={styles.title}>
              {formatText(catalog, "ui.birthPreviewTitle")}
            </h1>
          </header>
          <div role="alert" className={cx(styles.errorBanner, styles.menuAlert)}>
            <span>{formatText(catalog, "ui.birthPreviewUnavailable")}</span>
            <button type="button" className={styles.button} onClick={handleBackFromBirthPreview}>
              {formatText(catalog, "ui.birthPreviewBack")}
            </button>
          </div>
        </main>
      );
    }
    const birthContext = birthPreviewFacts.birthContext;
    const monthlyMarginCents = asCents(Math.abs(birthPreviewMonthlyMargin));
    return (
      <main className={styles.menuShell}>
        <header className={styles.menuHeader}>
          <h1 ref={viewHeadingRef} tabIndex={-1} className={styles.title}>
            {formatText(catalog, "ui.birthPreviewTitle")}
          </h1>
          <p className={styles.subtitle}>{formatText(catalog, "ui.birthPreviewIntro")}</p>
        </header>

        {errorBanner}

        <section className={cx(styles.card, styles.birthPreviewCard)} aria-label={formatText(catalog, "ui.birthPreviewKnownTitle")}>
          <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.birthPreviewKnownTitle")}</h2>
          <p className={styles.hint}>{formatText(catalog, "ui.birthPreviewFactsNote")}</p>
          <dl className={styles.birthPreviewFacts}>
            <div>
              <dt>{formatText(catalog, "ui.birthPreviewName")}</dt>
              <dd>{birthPreviewFacts.playerName}</dd>
            </div>
            <div>
              <dt>{formatText(catalog, "ui.birthPreviewBirthDate")}</dt>
              <dd>{formatCalendarMonth(birthPreviewFacts.birthMonth)}</dd>
            </div>
            <div>
              <dt>{formatText(catalog, "ui.birthPreviewRegion")}</dt>
              <dd>{formatRegionName(controller.world, birthPreviewFacts.regionId)}</dd>
            </div>
            <div>
              <dt>{formatText(catalog, "ui.birthPreviewPath")}</dt>
              <dd>
                {birthContext.kind === "family"
                  ? formatText(catalog, "ui.birthPreviewFamily")
                  : birthContext.kind === "out-of-home-care"
                    ? formatText(catalog, "ui.birthPreviewCare")
                    : formatText(catalog, "ui.birthPreviewGeneralPopulation")}
              </dd>
            </div>
            <div>
              <dt>{formatText(catalog, "ui.birthPreviewHouseholdSize")}</dt>
              <dd>{formatText(catalog, "ui.birthPreviewHouseholdSizeValue", { count: birthPreviewFacts.householdSize })}</dd>
            </div>
            {birthContext.kind === "family" && (
              <>
                <div>
                  <dt>{formatText(catalog, "ui.birthPreviewAnnualIncome")}</dt>
                  <dd>{formatUsdCents(birthContext.annualHouseholdIncomeCents)}</dd>
                </div>
                <div>
                  <dt>{formatText(catalog, "ui.birthPreviewFpg")}</dt>
                  <dd>
                    {formatText(catalog, "ui.birthPreviewFpgValue", {
                      year: birthContext.fpgYear,
                      threshold: formatUsdCents(birthContext.fpgThresholdCents),
                      percent: Math.round(
                        ((birthContext.annualHouseholdIncomeCents as number) /
                          (birthContext.fpgThresholdCents as number)) *
                          100
                      )
                    })}
                  </dd>
                </div>
              </>
            )}
            {birthContext.kind === "out-of-home-care" && (
              <>
                <div>
                  <dt>{formatText(catalog, "ui.birthPreviewCareType")}</dt>
                  <dd>{formatText(catalog, `care.type.${birthContext.careType}`)}</dd>
                </div>
                <div>
                  <dt>{formatText(catalog, "ui.birthPreviewOrphanStatus")}</dt>
                  <dd>{formatText(catalog, `orphan.status.${birthContext.orphanStatus}`)}</dd>
                </div>
              </>
            )}
            <div>
              <dt>{formatText(catalog, "ui.birthPreviewHousing")}</dt>
              <dd>{formatText(catalog, birthPreviewFacts.housingTypeKey)}</dd>
            </div>
            <div>
              <dt>{formatText(catalog, "ui.birthPreviewHouseholdCash")}</dt>
              <dd>{formatUsdCents(birthPreviewFacts.householdCashCents)}</dd>
            </div>
            <div>
              <dt>{formatText(catalog, "ui.birthPreviewMonthlyIncome")}</dt>
              <dd>{formatUsdCents(birthPreviewFacts.monthlyIncomeCents)}</dd>
            </div>
            <div>
              <dt>{formatText(catalog, "ui.birthPreviewMonthlyCosts")}</dt>
              <dd>{formatUsdCents(birthPreviewFacts.monthlyEssentialCostCents)}</dd>
            </div>
          </dl>
          {birthContext.kind === "family" && (
            <p className={styles.hint}>{formatText(catalog, "ui.birthPreviewFpgNote")}</p>
          )}
        </section>

        <section className={cx(styles.card, styles.birthPreviewCard)} aria-label={formatText(catalog, "ui.birthPreviewEffectsTitle")}>
          <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.birthPreviewEffectsTitle")}</h2>
          <ul className={styles.birthPreviewEffects}>
            <li>
              {formatText(
                catalog,
                birthPreviewMonthlyMargin > 0
                  ? "ui.birthPreviewBudgetSurplus"
                  : birthPreviewMonthlyMargin < 0
                    ? "ui.birthPreviewBudgetShortfall"
                    : "ui.birthPreviewBudgetEven",
                { amount: formatUsdCents(monthlyMarginCents) }
              )}
            </li>
            <li>{formatText(catalog, "ui.birthPreviewAgencyEffect")}</li>
          </ul>
          <p className={styles.hint}>{formatText(catalog, "ui.birthPreviewScoreNote")}</p>
        </section>

        <section className={cx(styles.card, styles.birthPreviewCard)} aria-label={formatText(catalog, "ui.birthPreviewAcceptTitle")}>
          <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.birthPreviewAcceptTitle")}</h2>
          <p className={styles.hint}>
            {hasActiveSession && gameState.phase.kind === "ended"
              ? formatText(catalog, "ui.birthPreviewEndedRecordRetention")
              : !hasActiveSession && autosaveSlot?.ended === true
                ? formatText(catalog, "ui.birthPreviewEndedAutosaveRetention")
                : hasActiveSession || autosaveSlot !== undefined
                  ? formatText(catalog, "ui.birthPreviewReplaceAutosave")
                  : formatText(catalog, "ui.birthPreviewFirstLife")}
          </p>
          <p className={styles.hint}>{`${formatText(catalog, "ui.seedLabel")}: ${birthPreviewFacts.seed}`}</p>
          <p className={styles.statusMessage} role="status" aria-live="polite">
            {isStartingNewLife
              ? formatText(catalog, "ui.savingInitialLife")
              : birthPreviewAnnouncement}
          </p>
          <div className={styles.buttonRow}>
            <button
              type="button"
              className={cx(styles.button, styles.buttonPrimary)}
              disabled={isStartingNewLife || isLoadingSave}
              onClick={() => void handleAcceptBirthPreview()}
            >
              {formatText(catalog, "ui.birthPreviewStart")}
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={isStartingNewLife || isLoadingSave}
              onClick={handleRerollBirthPreview}
            >
              {formatText(catalog, "ui.birthPreviewReroll")}
            </button>
            <button
              type="button"
              className={styles.button}
              disabled={isStartingNewLife || isLoadingSave}
              onClick={handleBackFromBirthPreview}
            >
              {formatText(catalog, "ui.birthPreviewBack")}
            </button>
            {hasActiveSession && gameState.phase.kind === "ended" && (
              <button
                type="button"
                className={styles.button}
                disabled={isStartingNewLife || isLoadingSave}
                onClick={handleReviewCurrentEnding}
              >
                {formatText(catalog, "ui.birthPreviewReviewEnding")}
              </button>
            )}
            {!hasActiveSession && autosaveSlot?.ended === true && (
              <button
                type="button"
                className={styles.button}
                disabled={isStartingNewLife || isLoadingSave}
                onClick={() => void handleReviewEndedAutosave()}
              >
                {formatText(catalog, "ui.birthPreviewReviewAutosave")}
              </button>
            )}
          </div>
        </section>
      </main>
    );
  }

  if (view === "title") {
    return (
      <main className={styles.menuShell}>
        <header className={styles.menuHeader}>
          <h1 ref={viewHeadingRef} tabIndex={-1} className={styles.title}>
            {formatText(catalog, "app.title")}
          </h1>
          <p className={styles.subtitle}>{formatText(catalog, "app.subtitle")}</p>
        </header>

        {errorBanner}

        <div className={styles.menuActionGrid}>
          <section className={cx(styles.card, styles.menuCard)} aria-label={formatText(catalog, "ui.newLife")}>
            <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.newLife")}</h2>
            <p className={styles.hint}>{formatText(catalog, "ui.titleStartDescription")}</p>
            <form
              className={styles.menuForm}
              onSubmit={(event) => {
                event.preventDefault();
                handleRequestNewLife();
              }}
            >
              <button
                type="submit"
                ref={newLifeStartButtonRef}
                className={cx(styles.button, styles.buttonPrimary)}
                disabled={saveListStatus !== "ready" || isStartingNewLife || isLoadingSave}
              >
                {formatText(catalog, "ui.startNewLife")}
              </button>
              <details className={styles.seedDetails}>
                <summary>{formatText(catalog, "ui.seedOptions")}</summary>
                <div className={styles.formRow}>
                  <label htmlFor="seed-input">{formatText(catalog, "ui.seedLabel")}</label>
                  <input
                    id="seed-input"
                    className={styles.input}
                    value={seedInput}
                    placeholder={formatText(catalog, "ui.seedPlaceholder")}
                    disabled={isStartingNewLife || isLoadingSave}
                    onChange={(event) => {
                      setSeedInput(event.target.value);
                      setHasCustomSeedInput(true);
                    }}
                  />
                  <button
                    type="button"
                    className={styles.button}
                    disabled={isStartingNewLife || isLoadingSave}
                    onClick={handleRandomSeed}
                  >
                    {formatText(catalog, "ui.randomSeed")}
                  </button>
                </div>
              </details>
            </form>

          </section>

          <section className={cx(styles.card, styles.menuCard)} aria-label={formatText(catalog, "ui.continueLife")}>
            <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.continueLife")}</h2>
            {hasActiveSession && (
              <div className={styles.menuSaveItem}>
                <span>
                  {formatText(
                    catalog,
                    gameState.phase.kind === "ended"
                      ? "ui.endedLifeSessionAvailable"
                      : "ui.currentSessionKept"
                  )}
                </span>
                <button
                  type="button"
                  className={cx(styles.button, styles.buttonPrimary)}
                  disabled={isStartingNewLife || isLoadingSave}
                  onClick={
                    gameState.phase.kind === "ended"
                      ? handleReviewCurrentEnding
                      : handleReturnToSession
                  }
                >
                  {formatText(
                    catalog,
                    gameState.phase.kind === "ended"
                      ? "ui.reviewLifeSummary"
                      : "ui.returnCurrentSession"
                  )}
                </button>
              </div>
            )}
            {saveListStatus === "loading" && (
              <p className={styles.hint}>{formatText(catalog, "ui.checkingSavedLives")}</p>
            )}
            {isLoadingSave && <p className={styles.hint} role="status">{formatText(catalog, "ui.loadingSelectedSave")}</p>}
            {saveListStatus === "error" && (
              <div className={styles.menuSaveItem}>
                <p className={styles.hint}>{formatText(catalog, "ui.savedLivesUnavailable")}</p>
                <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => void refreshSlots()}>
                  {formatText(catalog, "ui.retrySavedLives")}
                </button>
              </div>
            )}
            {saveListStatus === "ready" && autosaveSlot !== undefined && (
              <div className={styles.menuSaveItem}>
                <span>{slotSummary(autosaveSlot)}</span>
                <button
                  type="button"
                  className={cx(styles.button, styles.buttonPrimary)}
                  disabled={isStartingNewLife || isLoadingSave}
                  onClick={() => void handleResumeAutosave()}
                >
                  {formatText(
                    catalog,
                    autosaveSlot.ended ? "ui.reviewSavedEnding" : "ui.resumeAutosave"
                  )}
                </button>
              </div>
            )}
            {saveListStatus === "ready" && autosaveSlot === undefined && !hasActiveSession && (
              <p className={styles.hint}>{formatText(catalog, "ui.noAutosaveToContinue")}</p>
            )}
            <button
              type="button"
              className={styles.button}
              disabled={isStartingNewLife || isLoadingSave}
              onClick={handleOpenSaveManagement}
            >
              {formatText(catalog, "ui.openSaveManagement")}
            </button>
          </section>
        </div>
      </main>
    );
  }

  if (view === "saves") {
    return (
      <main className={styles.menuShell}>
        <header className={styles.menuHeader}>
          <div className={styles.titleRow}>
            <h1 ref={viewHeadingRef} tabIndex={-1} className={styles.title}>
              {formatText(catalog, "ui.saveManagementTitle")}
            </h1>
            <div className={styles.formRow}>
              {hasActiveSession && (
                <button type="button" className={styles.button} disabled={isLoadingSave} onClick={handleReturnToSession}>
                  {formatText(catalog, "ui.returnCurrentSession")}
                </button>
              )}
              <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => { setView("title"); }}>
                {formatText(catalog, "ui.backToTitle")}
              </button>
            </div>
          </div>
          <p className={styles.subtitle}>{formatText(catalog, "ui.saveManagementDescription")}</p>
        </header>

        {errorBanner}

        {saveListStatus === "error" && (
          <div className={cx(styles.card, styles.menuCard)}>
            <p className={styles.hint}>{formatText(catalog, "ui.savedLivesUnavailable")}</p>
            <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => void refreshSlots()}>
              {formatText(catalog, "ui.retrySavedLives")}
            </button>
          </div>
        )}

        {hasActiveSession && (
          <section className={cx(styles.card, styles.menuCard)} aria-label={formatText(catalog, "ui.currentSessionSave")}>
            <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.currentSessionSave")}</h2>
            <div className={styles.formRow}>
              <label htmlFor="slot-input">{formatText(catalog, "ui.slotNameLabel")}</label>
              <input
                id="slot-input"
                className={styles.input}
                value={slotNameInput}
                onChange={(event) => { setSlotNameInput(event.target.value); }}
              />
              <button
                type="button"
                className={styles.button}
                disabled={saveListStatus !== "ready" || isLoadingSave}
                onClick={() => void handleSaveSlot()}
              >
                {formatText(catalog, "ui.saveButton")}
              </button>
              <button type="button" className={styles.button} onClick={handleExportCurrent}>
                {formatText(catalog, "ui.exportButton")}
              </button>
            </div>
            {pendingOverwriteSlotName !== null && (
              <div className={styles.confirmPanel} role="group" aria-label={formatText(catalog, "ui.confirmOverwriteTitle")}>
                <p className={styles.hint}>{formatText(catalog, "ui.confirmOverwriteBody", { slotName: pendingOverwriteSlotName })}</p>
                <div className={styles.buttonRow}>
                  <button
                    type="button"
                    className={cx(styles.button, styles.buttonPrimary)}
                    disabled={isLoadingSave}
                    onClick={() => void handleConfirmOverwrite()}
                  >
                    {formatText(catalog, "ui.confirmOverwrite")}
                  </button>
                  <button
                    type="button"
                    className={styles.button}
                    disabled={isLoadingSave}
                    onClick={() => { setPendingOverwriteSlotName(null); }}
                  >
                    {formatText(catalog, "ui.cancelOverwrite")}
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        <section className={cx(styles.card, styles.menuCard)} aria-label={formatText(catalog, "ui.savedLivesTitle")}>
          <div className={styles.titleRow}>
            <h2 className={styles.sectionTitle}>{formatText(catalog, "ui.savedLivesTitle")}</h2>
            {saveListStatus === "loading" && <span className={styles.hint}>{formatText(catalog, "ui.loadingSavedLives")}</span>}
            {isLoadingSave && <span className={styles.hint} role="status">{formatText(catalog, "ui.loadingSelectedSave")}</span>}
          </div>

          {autosaveSlot !== undefined && (
            <div className={styles.slotManageItem}>
              <div>
                <strong>{formatText(catalog, "ui.autosaveTitle")}</strong>
                <p className={styles.hint}>{slotSummary(autosaveSlot)}</p>
              </div>
              <div className={styles.formRow}>
                <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => void handleResumeAutosave()}>
                  {formatText(
                    catalog,
                    autosaveSlot.ended ? "ui.reviewSavedEnding" : "ui.resumeAutosave"
                  )}
                </button>
                <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => { handleExportSavedSlot(autosaveSlot); }}>
                  {formatText(catalog, "ui.exportButton")}
                </button>
                <button type="button" className={cx(styles.button, styles.buttonDanger)} disabled={isLoadingSave} onClick={() => { handleRequestDeleteSlot(AUTOSAVE_SLOT_NAME); }}>
                  {formatText(catalog, "ui.deleteButton")}
                </button>
              </div>
              {pendingDeleteSlotName === AUTOSAVE_SLOT_NAME && (
                <div className={styles.confirmPanel} role="group" aria-label={formatText(catalog, "ui.confirmDeleteTitle")}>
                  <p className={styles.hint}>{formatText(catalog, "ui.confirmDeleteBody", { slotName: formatText(catalog, "ui.autosaveTitle") })}</p>
                  <div className={styles.buttonRow}>
                    <button type="button" className={cx(styles.button, styles.buttonDanger)} disabled={isLoadingSave} onClick={() => void handleDeleteSlot(AUTOSAVE_SLOT_NAME)}>
                      {formatText(catalog, "ui.confirmDelete")}
                    </button>
                    <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => { setPendingDeleteSlotName(null); }}>
                      {formatText(catalog, "ui.cancelDelete")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {namedSlots.length === 0 ? (
            <p className={styles.hint}>{formatText(catalog, "ui.noSavedSlots")}</p>
          ) : (
            <ul className={styles.slotList}>
              {namedSlots.map((slot) => (
                <li key={slot.slotName} className={styles.slotManageItem}>
                  <div>
                    <strong>{slot.slotName}</strong>
                    <p className={styles.hint}>{slotSummary(slot)}</p>
                  </div>
                  <div className={styles.formRow}>
                    <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => void handleLoadSlot(slot.slotName)}>
                      {formatText(catalog, "ui.loadButton")}
                    </button>
                    <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => { handleExportSavedSlot(slot); }}>
                      {formatText(catalog, "ui.exportButton")}
                    </button>
                    <button type="button" className={cx(styles.button, styles.buttonDanger)} disabled={isLoadingSave} onClick={() => { handleRequestDeleteSlot(slot.slotName); }}>
                      {formatText(catalog, "ui.deleteButton")}
                    </button>
                  </div>
                  {pendingDeleteSlotName === slot.slotName && (
                    <div className={styles.confirmPanel} role="group" aria-label={formatText(catalog, "ui.confirmDeleteTitle")}>
                      <p className={styles.hint}>{formatText(catalog, "ui.confirmDeleteBody", { slotName: slot.slotName })}</p>
                      <div className={styles.buttonRow}>
                        <button type="button" className={cx(styles.button, styles.buttonDanger)} disabled={isLoadingSave} onClick={() => void handleDeleteSlot(slot.slotName)}>
                          {formatText(catalog, "ui.confirmDelete")}
                        </button>
                        <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => { setPendingDeleteSlotName(null); }}>
                          {formatText(catalog, "ui.cancelDelete")}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {exportedText.length > 0 && (
          <section className={cx(styles.card, styles.menuCard)} aria-label={formatText(catalog, "ui.exportButton")}>
            <label htmlFor="export-text">{formatText(catalog, "ui.exportButton")}</label>
            <textarea id="export-text" className={styles.textarea} readOnly value={exportedText} />
          </section>
        )}

        <section className={cx(styles.card, styles.menuCard)} aria-label={formatText(catalog, "ui.restoreFromBackup")}>
          <label htmlFor="import-text">{formatText(catalog, "ui.importButton")}</label>
          <textarea
            id="import-text"
            className={styles.textarea}
            placeholder={formatText(catalog, "ui.importPlaceholder")}
            value={importText}
            onChange={(event) => { setImportText(event.target.value); }}
          />
          <div className={styles.buttonRow}>
            <button type="button" className={styles.button} disabled={isLoadingSave} onClick={() => void handleImport()}>
              {formatText(catalog, "ui.importButton")}
            </button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <h1 ref={viewHeadingRef} tabIndex={-1} className={styles.title}>
            {formatText(catalog, "app.title")}
          </h1>
          <div className={styles.formRow}>
            <span>{formatCalendarMonth(gameState.currentMonth)}</span>
            <button type="button" className={styles.button} onClick={handleReturnToTitle}>
              {formatText(catalog, "ui.backToTitle")}
            </button>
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
            {(gameState.phase.kind !== "ended" || gameState.phase.summary.reachedAdulthood) && (
              <div className={styles.statusItem}>
                <span className={styles.statusLabel}>{formatText(catalog, "ui.employmentLabel")}</span>
                <span className={styles.statusValue}>{formatEmployment(catalog, player.employment)}</span>
              </div>
            )}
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
          <span>{errorMessage}</span>
          {showSaveRecovery && (
            <button type="button" className={styles.button} onClick={() => { setView("saves"); }}>
              {formatText(catalog, "ui.openSaveManagement")}
            </button>
          )}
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
        {timeProgressMessage !== null && (
          <p role="status" className={styles.statusMessage}>
            {timeProgressMessage}
          </p>
        )}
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
            <p className={styles.hint}>
              {formatText(catalog, "ui.progressRecommendation", {
                months: recommendedProgressMonths
              })}
            </p>
            <div className={styles.buttonRow}>
              <button
                type="button"
                className={cx(styles.button, styles.buttonPrimary)}
                onClick={() => {
                  dispatchCommand({
                    kind: "advance",
                    maxMonths: recommendedProgressMonths
                  });
                }}
              >
                {formatProgressButtonLabel(recommendedProgressMonths)}
              </button>
            </div>
            <details className={styles.actionDisclosure}>
              <summary>{formatText(catalog, "ui.progressOptions")}</summary>
              <div className={styles.actionDisclosureContent}>
                <div className={styles.buttonRow}>
                  {additionalProgressOptions.map((months) => (
                    <button
                      key={months}
                      type="button"
                      className={styles.button}
                      onClick={() => {
                        dispatchCommand({ kind: "advance", maxMonths: months });
                      }}
                    >
                      {formatProgressButtonLabel(months)}
                    </button>
                  ))}
                </div>
              </div>
            </details>
            <details className={styles.actionDisclosure}>
              <summary>{formatText(catalog, "ui.policyOptions")}</summary>
              <div className={styles.actionDisclosureContent}>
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
              </div>
            </details>
            <div className={styles.buttonRow}>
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
            </div>
              {ageYears >= 18 && (player?.incarceratedMonthsRemaining ?? 0) === 0 && (
                <details className={styles.actionDisclosure}>
                  <summary>{formatText(catalog, "ui.additionalAdultActions")}</summary>
                  <div className={styles.actionDisclosureContent}>
                    <h3 className={styles.actionGroupTitle}>
                      {formatText(catalog, "ui.financialHousingActions")}
                    </h3>
                    <div className={styles.buttonRow}>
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
                    </div>
                    <h3 className={styles.actionGroupTitle}>
                      {formatText(catalog, "ui.relationshipExperienceActions")}
                    </h3>
                    <div className={styles.buttonRow}>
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
                    </div>
                  </div>
                </details>
              )}
            {adultTimeBudget !== null && adultActionAvailability !== null && player !== undefined && (
              <details className={styles.actionDisclosure}>
                <summary>{formatText(catalog, "ui.actionAvailabilityDetails")}</summary>
                <div className={styles.actionDisclosureContent}>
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
                </div>
              </details>
            )}
          </>
        )}

        {lifeSummary !== null && (
          <section className={styles.lifeSummary} aria-label={formatText(catalog, "ui.lifeSummaryTitle")}>
            <h2
              ref={lifeSummaryHeadingRef}
              tabIndex={-1}
              className={cx(styles.sectionTitle, styles.lifeSummaryHeading)}
            >
              {formatText(catalog, "ui.lifeSummaryTitle")}
            </h2>
            <p className={styles.encounterBody}>
              {`${lifeSummary.playerName} — ${formatAge(
                catalog,
                lifeSummary.ageMonthsAtDeath
              )} (${formatText(catalog, lifeSummary.causeKey)})`}
            </p>
            <p className={styles.hint}>
              {`${formatText(catalog, "ui.lifeSummaryBornLabel")}: ${formatCalendarMonth(
                lifeSummary.birthMonth
              )} · ${formatText(catalog, "ui.lifeSummaryRegionLabel")}: ${formatRegionName(
                controller.world,
                lifeSummary.regionId
              )}`}
            </p>
            {lifeSummaryBirthEvent !== undefined && (
              <>
                <p className={styles.hint}>
                  {formatDomainEvent(
                    lifeSummaryBirthEvent,
                    lifeSummary.birthMonth,
                    controller.world
                  )}
                </p>
                {lifeSummaryBirthEvent.birthContext.kind === "family" && (
                  <p className={styles.hint}>
                    {formatText(catalog, "ui.birthPreviewFpgNote")}
                  </p>
                )}
              </>
            )}
            {lifeSummary.reachedAdulthood ? (
              <p className={styles.hint}>
                {`${formatText(catalog, "ui.educationLabel")}: ${formatText(
                  catalog,
                  `education.${lifeSummary.finalEducationStage}`
                )} · ${formatText(catalog, "ui.employmentLabel")}: ${formatEmployment(
                  catalog,
                  lifeSummary.finalEmployment
                )}`}
              </p>
            ) : (
              <p className={styles.hint}>{formatText(catalog, "ui.lifeSummaryBeforeAdulthood")}</p>
            )}
            <p className={styles.hint}>
              {`${formatText(catalog, "ui.personalCash")}: ${formatUsdCents(
                lifeSummary.finalCashCents
              )} · ${formatText(catalog, "ui.savingsAssets")}: ${formatUsdCents(
                lifeSummary.finalSavingsAssetsCents
              )} · ${formatText(catalog, "ui.lifeSummaryPersonalDebtRemaining")}: ${formatUsdCents(
                lifeSummary.finalDebtRemainingCents
              )}`}
            </p>
            <p className={styles.hint}>
              {`${formatText(catalog, "ui.lifeSummaryHouseholdCash")}: ${formatUsdCents(
                lifeSummary.finalHouseholdCashCents
              )} · ${formatText(catalog, "ui.lifeSummaryCombinedArrears")}: ${formatUsdCents(
                lifeSummary.finalArrearsCents
              )}`}
            </p>
            <p className={styles.hint}>
              {`${formatText(catalog, "ui.lifeSummaryRelationshipsLabel")}: 평생 ${String(
                lifeSummary.relationshipCount
              )}명 (생존 ${String(
                lifeSummary.livingRelationshipCount ??
                  lifeSummary.relationshipCount
              )}명 · 깊은 유대 ${String(
                lifeSummary.closeRelationshipCount ?? 0
              )}명, 고인 포함)`}
            </p>
            <section className={styles.lifeSummaryPeople} aria-label={formatText(catalog, "ui.lifeSummaryKnownPeopleTitle")}>
              <h3 className={styles.sectionTitle}>{formatText(catalog, "ui.lifeSummaryKnownPeopleTitle")}</h3>
              {lifeSummaryRelationships.length === 0 ? (
                <p className={styles.hint}>{formatText(catalog, "ui.lifeSummaryNoKnownPeople")}</p>
              ) : (
                <ul className={styles.lifeSummaryPeopleList}>
                  {lifeSummaryRelationships.map((relationship) => (
                    <li key={relationship.id}>
                      <strong>{relationship.name}</strong>
                      {` · ${formatText(catalog, `relationship.${relationship.kind}`)}`}
                      {relationship.knownDeceased &&
                        ` · ${formatText(catalog, "ui.lifeSummaryKnownDeceased")}`}
                      {relationship.isRemoteUnobserved
                        ? ` · ${formatText(catalog, "ui.unknownRemoteFact")}`
                        : ` · ${formatText(catalog, "ui.lifeSummaryBondStatus", {
                            closeness: Math.round((relationship.closeness ?? 0) * 100),
                            trust: Math.round((relationship.trust ?? 0) * 100)
                          })}`}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {lifeSummary.reachedAdulthood && (
              <>
                <p className={styles.hint}>
                  {`${formatText(catalog, "ui.lifeSummaryGoalLabel")}: ${formatText(
                    catalog,
                    `lifeFocus.${lifeSummary.finalLifeFocus ?? "balanced"}`
                  )}`}
                </p>
                {lifeSummary.lifeActionCounts !== undefined && (
                  <p className={styles.hint}>
                    {`${formatText(catalog, "ui.lifeSummaryExperiencesLabel")}: 채무 조정 ${String(
                      lifeSummary.lifeActionCounts["negotiate-arrears"]
                    )}회 · 관계 돌봄 ${String(
                      lifeSummary.lifeActionCounts["nurture-relationship"]
                    )}회 · 공동체 ${String(
                      lifeSummary.lifeActionCounts["community-engagement"]
                    )}회 · 여유 경험 ${String(
                      lifeSummary.lifeActionCounts["enjoy-surplus-experience"]
                    )}회 · 주요 결정 ${String(lifeSummary.resolvedEncounterCount)}건`}
                  </p>
                )}
              </>
            )}
            <details className={styles.lifeSummaryRecords}>
              <summary>{formatText(catalog, "ui.lifeSummaryViewRecord")}</summary>
              <p className={styles.hint}>{formatText(catalog, "ui.lifeSummaryRecordNote")}</p>
              {lifeSummaryMilestones.length === 0 ? (
                <p className={styles.hint}>{formatText(catalog, "ui.lifeSummaryNoMilestones")}</p>
              ) : (
                <ol className={styles.lifeSummaryRecordList}>
                  {lifeSummaryMilestones.map((event, index) => (
                    <li key={`${event.kind}-${String(event.month)}-${String(index)}`}>
                      {formatDomainEvent(
                        event,
                        lifeSummary.birthMonth,
                        controller.world
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </details>
            <div className={styles.buttonRow}>
              {birthPreviewState !== null && (
                <button type="button" className={styles.button} onClick={handleReturnToBirthPreview}>
                  {formatText(catalog, "ui.lifeSummaryReturnToCandidate")}
                </button>
              )}
              <button type="button" className={styles.button} onClick={handleReturnToTitle}>
                {formatText(catalog, "ui.lifeSummaryBackToTitle")}
              </button>
              <button
                type="button"
                className={cx(styles.button, styles.buttonPrimary)}
                onClick={handleReplay}
              >
                {formatText(catalog, "ui.replayButton")}
              </button>
            </div>
          </section>
        )}
      </section>

    </main>
  );
}
