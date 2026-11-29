// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AUTOSAVE_SLOT_NAME } from "../../src/application/session.js";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import type { ChoiceId } from "../../src/domain/types.js";
import { asCents, asRegionId } from "../../src/domain/types.js";
import { MemorySaveStore, type SaveStore } from "../../src/persistence/storage.js";
import {
  createSaveEnvelope,
  exportSaveJson,
  importSaveJson,
  restoreGameStateFromEnvelope
} from "../../src/persistence/saveEnvelope.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { validateGameState } from "../../src/simulation/invariants.js";
import {
  releaseCharacterOrganizationMembership,
  terminateCharacterEmployment
} from "../../src/simulation/transitions.js";
import { App } from "../../src/ui/App.js";

const world = loadDefaultWorld();

async function startLifeFromTitle(seed?: string): Promise<void> {
  if (seed !== undefined) {
    fireEvent.click(screen.getByText("고급 설정 · 시드"));
    fireEvent.change(screen.getByLabelText("시드"), { target: { value: seed } });
  }
  const startButton = screen.getByRole("button", { name: "새 인생 시작" });
  await waitFor(() => expect(startButton).toBeEnabled());
  fireEvent.click(startButton);
  const previewHeading = await screen.findByRole("heading", { name: "출생 조건 미리보기" });
  await waitFor(() => expect(previewHeading).toHaveFocus());
  fireEvent.click(screen.getByRole("button", { name: "이 삶 시작" }));
  await screen.findByRole("heading", { name: "생애 기록" });
}

async function renderFreshLife(saveStore: SaveStore): Promise<void> {
  render(<App saveStore={saveStore} />);
  await startLifeFromTitle("ui-render-fresh-life");
}

function createEarlyEndedState(seed: string): GameState {
  const initial = initialize(seed, world);
  const death = step(initial, { kind: "advance", maxMonths: 1 }, world);
  if (death.kind !== "accepted" || death.transition.state.phase.kind !== "ended") {
    throw new Error(`Expected ${seed} to reach an early death after one month`);
  }
  return death.transition.state;
}

describe("App UI integration (DET-01, SAVE-01/02, UX-01/02/04)", () => {
  it("DET-01: matches UI command trace and rendered state against headless CLI step-by-step", async () => {
    const store = new MemorySaveStore();
    render(<App saveStore={store} />);
    await startLifeFromTitle("det-01-equiv");

    let cliState: GameState = initialize("det-01-equiv", world);

    // Run an identical trace across UI and CLI
    for (let i = 0; i < 6; i += 1) {
      if (cliState.phase.kind === "ended") {
        break;
      }
      if (cliState.phase.kind === "awaiting-choice") {
        const choiceId: ChoiceId | undefined = cliState.phase.encounter.availableChoiceIds[0];
        expect(choiceId).toBeDefined();
        if (choiceId === undefined) {
          break;
        }
        fireEvent.click(screen.getByRole("button", { name: /^1\./ }));
        const cliRes = step(
          cliState,
          { kind: "choose", encounterId: cliState.phase.encounter.encounterId, choiceId },
          world
        );
        expect(cliRes.kind).toBe("accepted");
        if (cliRes.kind === "accepted") {
          cliState = cliRes.transition.state;
        }
      } else {
        fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
        const cliRes = step(cliState, { kind: "advance", maxMonths: 12 }, world);
        expect(cliRes.kind).toBe("accepted");
        if (cliRes.kind === "accepted") {
          cliState = cliRes.transition.state;
        }
      }
    }

    // Autosave captures the exact UI state and matches CLI state & rendered log
    await waitFor(async () => {
      const saved = await store.loadSlot(AUTOSAVE_SLOT_NAME);
      expect(saved).toBeDefined();
      expect(saved?.envelope.state.currentMonth).toBe(cliState.currentMonth);
    });

    const autosaved = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    expect(autosaved?.envelope.state.lifeLog).toHaveLength(cliState.lifeLog.length);
    expect(autosaved?.envelope.state.rng).toBeDefined();
    const logSection = screen.getByRole("region", { name: "생애 기록" });
    expect(logSection.querySelectorAll("li")).toHaveLength(cliState.lifeLog.length);
  });

  it("UX-02 / SAVE-02: starts at title, preserves a cancelled session, and switches autosave only after confirmation", async () => {
    const store = new MemorySaveStore();
    render(<App saveStore={store} />);

    expect(screen.getByRole("heading", { name: "Leonida Life" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "생애 기록" })).not.toBeInTheDocument();
    await startLifeFromTitle("leonida-001");
    const initialAutosave = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    expect(initialAutosave?.seed).toBe("leonida-001");

    fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
    await waitFor(async () => {
      const saved = await store.loadSlot(AUTOSAVE_SLOT_NAME);
      expect(saved?.envelope.state.currentMonth).not.toBe(initialAutosave?.envelope.state.currentMonth);
    });
    const progressedAutosave = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    expect(progressedAutosave).toBeDefined();

    const currentHeader = document.querySelector("main > header")?.textContent;
    fireEvent.click(screen.getByRole("button", { name: "타이틀" }));
    expect(screen.getByRole("button", { name: "현재 세션으로 돌아가기" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "새 인생 시작" }));
    expect(screen.getByRole("heading", { name: "출생 조건 미리보기" })).toBeInTheDocument();
    expect(screen.getByText(/이어하기 자동 저장이 이 후보로 바뀌고/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "뒤로" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "새 인생 시작" })).toHaveFocus());
    expect(await store.loadSlot(AUTOSAVE_SLOT_NAME)).toEqual(progressedAutosave);
    fireEvent.click(screen.getByRole("button", { name: "현재 세션으로 돌아가기" }));
    expect(document.querySelector("main > header")?.textContent).toBe(currentHeader);

    fireEvent.click(screen.getByRole("button", { name: "타이틀" }));
    fireEvent.click(screen.getByText("고급 설정 · 시드"));
    fireEvent.change(screen.getByLabelText("시드"), { target: { value: "ux-02-replacement" } });
    fireEvent.click(screen.getByRole("button", { name: "새 인생 시작" }));
    fireEvent.click(await screen.findByRole("button", { name: "이 삶 시작" }));
    await screen.findByRole("heading", { name: "생애 기록" });

    const replacedAutosave = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    expect(replacedAutosave?.seed).toBe("ux-02-replacement");
    expect(replacedAutosave?.envelope.state.currentMonth).toBe(
      initialize("ux-02-replacement", world).currentMonth
    );
  });

  it("opens policy and time disclosures without changing the current month or RNG state", async () => {
    const store = new MemorySaveStore();
    await renderFreshLife(store);
    const before = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    expect(before).toBeDefined();

    const policySummary = screen.getByText("생활 방침 조정");
    const progressSummary = screen.getByText("다른 진행 간격 선택");
    fireEvent.focus(policySummary);
    fireEvent.click(policySummary);
    fireEvent.focus(progressSummary);
    fireEvent.click(progressSummary);

    expect(screen.getByLabelText("생활 방침")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1개월 진행" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "다음 선택까지 진행" })).toBeInTheDocument();

    const after = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    expect(after?.envelope.state.currentMonth).toBe(before?.envelope.state.currentMonth);
    expect(after?.envelope.state.rng).toEqual(before?.envelope.state.rng);
  });

  it("generates a fresh default seed after returning from a candidate preview", async () => {
    const random = vi.spyOn(Math, "random");
    random.mockReturnValueOnce(0.2).mockReturnValueOnce(0.3);

    try {
      render(<App saveStore={new MemorySaveStore()} />);
      const startButton = screen.getByRole("button", { name: "새 인생 시작" });
      await waitFor(() => expect(startButton).toBeEnabled());

      fireEvent.click(startButton);
      expect(screen.getByText("시드: leonida-200000-0")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "뒤로" }));

      fireEvent.click(screen.getByRole("button", { name: "새 인생 시작" }));
      expect(screen.getByText("시드: leonida-300000-1")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "이 삶 시작" }));
      await screen.findByRole("heading", { name: "생애 기록" });
    } finally {
      random.mockRestore();
    }
  });

  it("UX-03 / LIFE-01 / DET-01: accepts the exact displayed family candidate and advances deterministically", async () => {
    const store = new MemorySaveStore();
    render(<App saveStore={store} />);
    fireEvent.click(screen.getByText("고급 설정 · 시드"));
    fireEvent.change(screen.getByLabelText("시드"), { target: { value: "leonida-001" } });
    const startButton = screen.getByRole("button", { name: "새 인생 시작" });
    await waitFor(() => expect(startButton).toBeEnabled());
    fireEvent.click(startButton);

    const directCandidate = initialize("leonida-001", world);
    const candidatePlayer = directCandidate.characters[directCandidate.playerId];
    expect(candidatePlayer?.birthContext.kind).toBe("family");
    const facts = screen.getByRole("region", { name: "현재 알려진 출발 조건" });
    expect(facts).toHaveTextContent(candidatePlayer?.name ?? "");
    expect(facts).toHaveTextContent("포트 겔혼");
    expect(facts).toHaveTextContent("원가정");
    expect(facts).toHaveTextContent("아기 포함 5명");
    expect(facts).toHaveTextContent("US$11,040");
    expect(facts).toHaveTextContent("가구 소득은 기준의 45%");
    expect(facts).toHaveTextContent("실제 복지 자격 판정이 아닙니다");
    expect(screen.getByText(/시드: leonida-001/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "이 삶 시작" }));
    await screen.findByRole("heading", { name: "생애 기록" });
    const savedInitial = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    const restoredInitial = restoreGameStateFromEnvelope(savedInitial?.envelope, world);
    expect(restoredInitial.kind).toBe("ok");
    if (restoredInitial.kind === "ok") {
      expect(restoredInitial.state).toEqual(directCandidate);
    }
    expect(savedInitial?.envelope.state.lifeLog[0]?.kind).toBe("born");

    const directProgress = step(directCandidate, { kind: "advance", maxMonths: 12 }, world);
    expect(directProgress.kind).toBe("accepted");
    fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
    await waitFor(async () => {
      const savedProgress = await store.loadSlot(AUTOSAVE_SLOT_NAME);
      expect(savedProgress).toBeDefined();
      const restoredProgress = restoreGameStateFromEnvelope(savedProgress?.envelope, world);
      expect(restoredProgress.kind).toBe("ok");
      if (restoredProgress.kind === "ok" && directProgress.kind === "accepted") {
        expect(restoredProgress.state).toEqual(directProgress.transition.state);
      }
    });
  });

  it("UX-03 / SAVE-02: previews care, rerolls repeatedly without changing the session or saves, and returns", async () => {
    const store = new MemorySaveStore();
    render(<App saveStore={store} />);
    const sessionSeed = "birth-preview-preserved-session";
    await startLifeFromTitle(sessionSeed);
    const currentHeader = document.querySelector("main > header")?.textContent;
    const activeAutosave = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    const namedState = initialize(sessionSeed, world);
    await store.saveSlot("kept-slot", namedState, "2026-11-28T00:00:00.000Z");
    const namedSave = await store.loadSlot("kept-slot");
    const random = vi.spyOn(Math, "random");
    random.mockReturnValueOnce(0.21).mockReturnValueOnce(0.47);

    try {
      fireEvent.click(screen.getByRole("button", { name: "타이틀" }));
      fireEvent.click(screen.getByText("고급 설정 · 시드"));
      fireEvent.change(screen.getByLabelText("시드"), { target: { value: "ux-audit-5" } });
      fireEvent.click(screen.getByRole("button", { name: "새 인생 시작" }));

      const careCandidate = initialize("ux-audit-5", world);
      const candidatePlayer = careCandidate.characters[careCandidate.playerId];
      expect(candidatePlayer?.birthContext.kind).toBe("out-of-home-care");
      const facts = screen.getByRole("region", { name: "현재 알려진 출발 조건" });
      expect(facts).toHaveTextContent("보호양육");
      expect(facts).toHaveTextContent("위탁보호");
      expect(facts).toHaveTextContent("친부모 생존(보호 배치)");
      expect(facts).toHaveTextContent("US$1,240");
      expect(facts).not.toHaveTextContent("연방 빈곤 가이드라인");
      expect(screen.getByText(/부모 사망 여부/)).toBeInTheDocument();
      expect(screen.getByText(/시드: ux-audit-5/)).toBeInTheDocument();

      const rerollButton = screen.getByRole("button", { name: "다시 뽑기" });
      rerollButton.focus();
      fireEvent.click(rerollButton);
      expect(rerollButton).toHaveFocus();
      expect(screen.getByRole("status")).toHaveTextContent("새 출생 후보로 바뀌었습니다.");
      expect(screen.getByText("시드: leonida-210000-0")).toBeInTheDocument();
      const firstRerolledPlayer = initialize("leonida-210000-0", world).characters["char-player"];
      expect(screen.getByRole("region", { name: "현재 알려진 출발 조건" })).toHaveTextContent(
        firstRerolledPlayer?.name ?? ""
      );
      expect(
        firstRerolledPlayer?.birthContext.kind === "out-of-home-care" ||
          (firstRerolledPlayer?.birthContext.kind === "family" &&
            firstRerolledPlayer.birthContext.annualHouseholdIncomeCents <
              firstRerolledPlayer.birthContext.fpgThresholdCents)
      ).toBe(true);

      fireEvent.click(rerollButton);
      expect(rerollButton).toHaveFocus();
      expect(screen.getByText("시드: leonida-470000-1")).toBeInTheDocument();
      const secondRerolledPlayer = initialize("leonida-470000-1", world).characters["char-player"];
      expect(
        secondRerolledPlayer?.birthContext.kind === "out-of-home-care" ||
          (secondRerolledPlayer?.birthContext.kind === "family" &&
            secondRerolledPlayer.birthContext.annualHouseholdIncomeCents <
              secondRerolledPlayer.birthContext.fpgThresholdCents)
      ).toBe(true);
      expect(await store.loadSlot(AUTOSAVE_SLOT_NAME)).toEqual(activeAutosave);
      expect(await store.loadSlot("kept-slot")).toEqual(namedSave);

      fireEvent.click(screen.getByRole("button", { name: "뒤로" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "새 인생 시작" })).toHaveFocus());
      expect(await store.loadSlot(AUTOSAVE_SLOT_NAME)).toEqual(activeAutosave);
      expect(await store.loadSlot("kept-slot")).toEqual(namedSave);
      fireEvent.click(screen.getByRole("button", { name: "현재 세션으로 돌아가기" }));
      expect(document.querySelector("main > header")?.textContent).toBe(currentHeader);

      const restoredSession = restoreGameStateFromEnvelope(activeAutosave?.envelope, world);
      expect(restoredSession.kind).toBe("ok");
      if (restoredSession.kind === "ok") {
        const directContinuation = step(
          restoredSession.state,
          { kind: "advance", maxMonths: 12 },
          world
        );
        expect(directContinuation.kind).toBe("accepted");
        fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
        await waitFor(async () => {
          const savedContinuation = await store.loadSlot(AUTOSAVE_SLOT_NAME);
          const restoredContinuation = restoreGameStateFromEnvelope(
            savedContinuation?.envelope,
            world
          );
          expect(restoredContinuation.kind).toBe("ok");
          if (restoredContinuation.kind === "ok" && directContinuation.kind === "accepted") {
            expect(restoredContinuation.state).toEqual(directContinuation.transition.state);
          }
        });
      }
    } finally {
      random.mockRestore();
    }
  });

  it("renders Korean UI, keeps named slots isolated from autosave, and handles save errors safely", async () => {
    const store = new MemorySaveStore();
    await renderFreshLife(store);

    expect(screen.getByRole("heading", { name: "Leonida Life" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "생애 기록" })).toBeInTheDocument();

    // Detail inspection keeps the log and current action mounted.
    const logRegion = screen.getByRole("region", { name: "생애 기록" });
    const logEntriesBefore = logRegion.querySelectorAll("li").length;
    const characterTab = screen.getByRole("button", { name: "개인" });
    characterTab.focus();
    fireEvent.click(characterTab);
    expect(screen.getByText(/학력 상태/)).toBeInTheDocument();
    expect(logRegion).toBeInTheDocument();
    expect(logRegion.querySelectorAll("li")).toHaveLength(logEntriesBefore);
    expect(screen.getByRole("region", { name: "현재 상황 및 선택" })).toBeInTheDocument();
    screen.getByRole("button", { name: "전체 기록" }).focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("heading", { name: "생애 기록" })).toBeInTheDocument();
    expect(characterTab).toHaveFocus();

    // Advance 12 months triggers autosave without creating a named slot
    fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
    expect(screen.getByText(/1세 0개월/)).toBeInTheDocument();
    await waitFor(async () => {
      expect(await store.loadSlot(AUTOSAVE_SLOT_NAME)).toBeDefined();
    });
    fireEvent.click(screen.getByRole("button", { name: "타이틀" }));
    fireEvent.click(screen.getByRole("button", { name: "저장 관리" }));
    expect(screen.getByText("저장된 슬롯이 없습니다.")).toBeInTheDocument();

    // Explicit manual save creates named slot
    fireEvent.click(screen.getByRole("button", { name: "현재 상태 저장" }));
    await waitFor(() => {
      expect(screen.getByText(/slot-1/)).toBeInTheDocument();
    });

    const namedSlotRow = screen.getByText("slot-1").closest("li");
    expect(namedSlotRow).not.toBeNull();
    if (namedSlotRow !== null) {
      fireEvent.click(within(namedSlotRow).getByRole("button", { name: "삭제" }));
      expect(within(namedSlotRow).getByText(/삭제할까요/)).toBeInTheDocument();
      fireEvent.click(within(namedSlotRow).getByRole("button", { name: "취소" }));
      expect(within(namedSlotRow).getByRole("button", { name: "불러오기" })).toBeInTheDocument();
      fireEvent.click(within(namedSlotRow).getByRole("button", { name: "JSON 내보내기" }));
      const exportField = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "JSON 내보내기" });
      expect(exportField.value).toContain("schemaVersion");
    }

    fireEvent.click(screen.getByRole("button", { name: "현재 상태 저장" }));
    const overwritePrompt = screen.getByRole("group", { name: "저장 슬롯 덮어쓰기 확인" });
    expect(overwritePrompt).toHaveTextContent(/slot-1/);
    fireEvent.click(within(overwritePrompt).getByRole("button", { name: "취소" }));
    expect(screen.getByText("slot-1")).toBeInTheDocument();

    // Empty slot name rejected without overwriting slot-1
    fireEvent.change(screen.getByLabelText("저장 슬롯 이름"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "현재 상태 저장" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/슬롯 이름/);

    // Reject malformed save import without crashing
    const importBox = screen.getByLabelText("JSON 가져오기");
    fireEvent.change(importBox, { target: { value: "{bad" } });
    fireEvent.click(screen.getByRole("button", { name: "JSON 가져오기" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/올바르지 않거나/);

    const autosaved = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    if (autosaved !== undefined) {
      const unsupportedEnvelope = { ...autosaved.envelope, schemaVersion: 999 };
      fireEvent.change(importBox, { target: { value: JSON.stringify(unsupportedEnvelope) } });
      fireEvent.click(screen.getByRole("button", { name: "JSON 가져오기" }));
      expect(screen.getByRole("alert")).toHaveTextContent(/지원하지 않는 세이브 버전/);
      expect(screen.getByText("slot-1")).toBeInTheDocument();
    }
  });

  it("surfaces a named-save write failure and keeps the current session available", async () => {
    const memory = new MemorySaveStore();
    const failingStore: SaveStore = {
      listSlots: () => memory.listSlots(),
      loadSlot: (slotName) => memory.loadSlot(slotName),
      deleteSlot: (slotName) => memory.deleteSlot(slotName),
      saveSlot: (slotName, state, savedAtIso) =>
        slotName === AUTOSAVE_SLOT_NAME
          ? memory.saveSlot(slotName, state, savedAtIso)
          : Promise.reject(new Error("Quota exceeded"))
    };
    render(<App saveStore={failingStore} />);
    await startLifeFromTitle();
    fireEvent.click(screen.getByRole("button", { name: "타이틀" }));
    fireEvent.click(screen.getByRole("button", { name: "저장 관리" }));
    fireEvent.click(screen.getByRole("button", { name: "현재 상태 저장" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/저장 중 오류/);
    });
    fireEvent.click(screen.getByRole("button", { name: "현재 세션으로 돌아가기" }));
    expect(screen.getByRole("heading", { name: "생애 기록" })).toBeInTheDocument();
  });

  it("does not activate or replace a life when the initial autosave fails", async () => {
    const memory = new MemorySaveStore();
    await memory.saveSlot(
      AUTOSAVE_SLOT_NAME,
      initialize("preserved-autosave", world),
      "2026-11-28T00:00:00.000Z"
    );
    const previousAutosave = await memory.loadSlot(AUTOSAVE_SLOT_NAME);
    const failingStore: SaveStore = {
      listSlots: () => memory.listSlots(),
      loadSlot: (slotName) => memory.loadSlot(slotName),
      deleteSlot: (slotName) => memory.deleteSlot(slotName),
      saveSlot: (slotName, state, savedAtIso) =>
        slotName === AUTOSAVE_SLOT_NAME
          ? Promise.reject(new Error("Quota exceeded"))
          : memory.saveSlot(slotName, state, savedAtIso)
    };
    render(<App saveStore={failingStore} />);
    const startButton = screen.getByRole("button", { name: "새 인생 시작" });
    await waitFor(() => expect(startButton).toBeEnabled());
    fireEvent.click(startButton);
    fireEvent.click(await screen.findByRole("button", { name: "이 삶 시작" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/첫 자동 저장에 실패했습니다/);
    });
    expect(await memory.loadSlot(AUTOSAVE_SLOT_NAME)).toEqual(previousAutosave);
    expect(screen.queryByRole("region", { name: "생애 기록" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "출생 조건 미리보기" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "이 삶 시작" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "뒤로" }));
    fireEvent.click(screen.getByRole("button", { name: "저장 관리" }));
    expect(screen.getByRole("heading", { name: "저장 관리" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "자동 저장 이어하기" })).toBeInTheDocument();
  });

  it("UX-04 / LIFE-04 / END-01 / SAVE-02: reviews an early ending through title and candidate preview", async () => {
    const store = new MemorySaveStore();
    const endedState = createEarlyEndedState("ux-audit-131");
    await store.saveSlot(AUTOSAVE_SLOT_NAME, endedState, "2026-11-28T00:00:00.000Z");
    await store.saveSlot("death-record", endedState, "2026-11-28T00:00:00.000Z");
    const savedNamedEnding = await store.loadSlot("death-record");

    const endedStateSnapshot = structuredClone(endedState);
    const rejectedAdvance = step(endedState, { kind: "advance", maxMonths: 1 }, world);
    expect(rejectedAdvance.kind).toBe("rejected");
    if (rejectedAdvance.kind === "rejected") {
      expect(rejectedAdvance.reason).toBe("ended");
    }
    expect(endedState).toEqual(endedStateSnapshot);

    render(<App saveStore={store} />);
    const savedEndingButton = await screen.findByRole("button", { name: "결산 확인" });
    fireEvent.click(savedEndingButton);
    const summary = await screen.findByRole("region", { name: "생애 결산" });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "생애 결산" })).toHaveFocus()
    );
    expect(summary).toHaveTextContent("마야 산토스 — 0세 1개월");
    expect(summary).toHaveTextContent("성인기에 이르기 전 생애가 끝났습니다.");
    expect(summary).not.toHaveTextContent("학력 상태:");
    expect(summary).not.toHaveTextContent("고용 상태:");
    expect(screen.getByRole("complementary", { name: "현재 인물 요약" })).not.toHaveTextContent("고용 상태");
    expect(summary).toHaveTextContent("루카스 산토스");
    expect(summary).toHaveTextContent("가구 공동 현금:");
    expect(summary).toHaveTextContent("개인·가구 미납금 합계:");
    expect(summary).not.toHaveTextContent("개인 미납금:");
    expect(screen.queryByRole("button", { name: "1개월 진행" })).not.toBeInTheDocument();

    const recordDetails = summary.querySelector("details");
    const showRecord = within(summary).getByText("생애 기록 보기");
    fireEvent.click(showRecord);
    expect(recordDetails).toHaveAttribute("open");
    expect(recordDetails).toHaveTextContent("[2008년 3월]");
    expect(recordDetails).toHaveTextContent("태어났다.");
    expect(recordDetails).toHaveTextContent("생을 마감했다.");
    const savedSummaryText = summary.textContent;
    const savedRecordText = recordDetails?.textContent;
    fireEvent.click(showRecord);
    expect(recordDetails).not.toHaveAttribute("open");

    fireEvent.click(screen.getByRole("button", { name: "타이틀로" }));
    fireEvent.click(screen.getByRole("button", { name: "저장 관리" }));
    const namedEndingItem = screen.getByText("death-record").closest("li");
    if (namedEndingItem === null) {
      throw new Error("Expected the named ending save to appear in save management");
    }
    fireEvent.click(within(namedEndingItem).getByRole("button", { name: "불러오기" }));
    const namedEndingSummary = await screen.findByRole("region", { name: "생애 결산" });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "생애 결산" })).toHaveFocus()
    );
    expect(namedEndingSummary.textContent).toBe(savedSummaryText);
    expect(namedEndingSummary.querySelector("details")?.textContent).toBe(savedRecordText);

    fireEvent.click(screen.getByRole("button", { name: "타이틀로" }));
    const currentEndingButton = await screen.findByRole("button", {
      name: "결산과 생애 기록 다시 보기"
    });
    fireEvent.click(currentEndingButton);
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "생애 결산" })).toHaveFocus()
    );

    fireEvent.click(screen.getByRole("button", { name: "타이틀" }));
    fireEvent.click(screen.getByRole("button", { name: "새 인생 시작" }));
    await screen.findByRole("heading", { name: "출생 조건 미리보기" });
    expect(screen.getByText(/현재 결산과 기록은 새 생애를 확정하기 전까지/)).toBeInTheDocument();
    const candidateSeed = screen.getByText(/^시드:/).textContent;
    fireEvent.click(screen.getByRole("button", { name: "현재 결산 다시 보기" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "생애 결산" })).toHaveFocus()
    );
    fireEvent.click(screen.getByRole("button", { name: "출생 후보로 돌아가기" }));
    expect(screen.getByRole("heading", { name: "출생 조건 미리보기" })).toBeInTheDocument();
    expect(screen.getByText(/^시드:/).textContent).toBe(candidateSeed);

    fireEvent.click(screen.getByRole("button", { name: "이 삶 시작" }));
    await screen.findByRole("heading", { name: "생애 기록" });
    const replacementAutosave = await store.loadSlot(AUTOSAVE_SLOT_NAME);
    expect(replacementAutosave?.ended).toBe(false);
    expect(replacementAutosave?.seed).not.toBe("ux-audit-131");
    expect(await store.loadSlot("death-record")).toEqual(savedNamedEnding);
  });

  it("UX-04 / SAVE-02: reviews an ended autosave from birth preview without losing the candidate", async () => {
    const store = new MemorySaveStore();
    const endedState = createEarlyEndedState("ux-audit-131");
    await store.saveSlot(AUTOSAVE_SLOT_NAME, endedState, "2026-11-28T00:00:00.000Z");

    render(<App saveStore={store} />);
    fireEvent.click(await screen.findByRole("button", { name: "새 인생 시작" }));
    await screen.findByRole("heading", { name: "출생 조건 미리보기" });
    expect(screen.getByText(/종료 자동 저장은 새 생애를 확정하면 교체됩니다/)).toBeInTheDocument();
    const candidateSeed = screen.getByText(/^시드:/).textContent;

    fireEvent.click(screen.getByRole("button", { name: "자동 저장 결산 보기" }));
    const summary = await screen.findByRole("region", { name: "생애 결산" });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "생애 결산" })).toHaveFocus()
    );
    expect(summary).toHaveTextContent("마야 산토스 — 0세 1개월");
    fireEvent.click(screen.getByRole("button", { name: "출생 후보로 돌아가기" }));
    await screen.findByRole("heading", { name: "출생 조건 미리보기" });
    expect(screen.getByText(/^시드:/).textContent).toBe(candidateSeed);
  });

  it("D2: filters milestone events cleanly in life log without mutating underlying state", async () => {
    const store = new MemorySaveStore();
    await renderFreshLife(store);

    fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
    fireEvent.click(screen.getByText("생활 방침 조정"));
    const selectEl = screen.getByLabelText("생활 방침");
    fireEvent.change(selectEl, { target: { value: "frugal" } });

    const allCount = screen.getByRole("region", { name: "생애 기록" }).querySelectorAll("li").length;
    fireEvent.click(screen.getByRole("button", { name: "주요 사건만" }));
    const milestoneCount = screen.getByRole("region", { name: "생애 기록" }).querySelectorAll("li").length;
    expect(milestoneCount).toBeLessThan(allCount);
    expect(milestoneCount).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole("button", { name: "전체 기록" }));
    expect(screen.getByRole("region", { name: "생애 기록" }).querySelectorAll("li")).toHaveLength(
      allCount
    );
  });

  it("E3: hides remote deceased/trust details behind unknownRemoteFact until player returns to NPC region", async () => {
    let state = initialize("e3-ui-remote-knowledge", world);
    const birth = state.characters[state.playerId]?.birthMonth;
    if (birth === undefined) {
      return;
    }
    while ((state.currentMonth as number) - (birth as number) < 220) {
      if (state.phase.kind === "awaiting-choice") {
        const c = state.phase.encounter.availableChoiceIds[0];
        if (c === undefined) {
          return;
        }
        const res = step(
          state,
          { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: c },
          world
        );
        if (res.kind !== "accepted") {
          return;
        }
        state = res.transition.state;
      } else {
        const res = step(state, { kind: "advance", maxMonths: 1 }, world);
        if (res.kind !== "accepted") {
          return;
        }
        state = res.transition.state;
      }
      if (state.phase.kind === "ended") {
        return;
      }
    }
    if (state.phase.kind === "awaiting-choice") {
      state = { ...state, phase: { kind: "advancing" } };
    }
    const basePlayer = state.characters[state.playerId];
    if (basePlayer === undefined) {
      return;
    }
    state = {
      ...state,
      characters: {
        ...state.characters,
        [basePlayer.id]: {
          ...basePlayer,
          regionId: asRegionId("port-gellhorn"),
          cashCents: asCents(1000000)
        }
      },
      households: {
        ...state.households,
        [basePlayer.householdId]: {
          ...(state.households[basePlayer.householdId] ?? {
            id: basePlayer.householdId,
            regionId: asRegionId("port-gellhorn"),
            housingTypeKey: "housing.shared.room",
            memberIds: [basePlayer.id],
            guardianIds: [],
            cashCents: asCents(0),
            arrearsCents: asCents(0),
            monthlyIncomeCents: asCents(0),
            monthlyEssentialCostCents: asCents(135000)
          }),
          regionId: asRegionId("port-gellhorn")
        }
      }
    };
    const moveRes = step(
      state,
      { kind: "move-region", toRegionId: asRegionId("vice-city") },
      world
    );
    expect(moveRes.kind).toBe("accepted");
    if (moveRes.kind !== "accepted") {
      return;
    }
    state = moveRes.transition.state;

    const player = state.characters[state.playerId];
    const rel = state.relationships.find((r) => r.fromId === state.playerId);
    const target = rel !== undefined ? state.characters[rel.toId] : undefined;
    if (player === undefined || rel === undefined || target === undefined) {
      return;
    }
    const targetHh = state.households[target.householdId];
    if (targetHh === undefined) {
      return;
    }

    const remoteDeceasedState: GameState = {
      ...state,
      organizations: releaseCharacterOrganizationMembership(target, state.organizations),
      characters: {
        ...state.characters,
        [target.id]: {
          ...target,
          resolution: "archived",
          survival: {
            kind: "deceased",
            deathMonth: state.currentMonth,
            causeKey: "death.cause.aging"
          }
        }
      },
      households: {
        ...state.households,
        [targetHh.id]: {
          ...targetHh,
          guardianIds: targetHh.guardianIds.filter((id) => id !== target.id)
        }
      }
    };
    expect(validateGameState(remoteDeceasedState, world)).toEqual([]);

    const store = new MemorySaveStore();
    await store.saveSlot(AUTOSAVE_SLOT_NAME, remoteDeceasedState, "2026-11-27T00:00:00.000Z");
    render(<App saveStore={store} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "자동 저장 이어하기" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "자동 저장 이어하기" }));
    await waitFor(() => {
      expect(screen.getAllByText(/바이스 시티/).length).toBeGreaterThanOrEqual(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "가구/관계" }));

    expect(screen.getByText(/최근 소식 없음\(타 지역\)/)).toBeInTheDocument();
    expect(screen.queryByText(/·사망/)).not.toBeInTheDocument();

    // Relationship selector must also keep the unobserved remote relative instead of leaking their death
    const relSelect = screen.getByLabelText("돌봄·연락 대상");
    expect(relSelect).toHaveTextContent(target.name);
    fireEvent.change(relSelect, { target: { value: target.id } });
    fireEvent.change(screen.getByLabelText("돌봄·연락 방식"), { target: { value: "gift-support" } });
    const cashBeforeMatch = /개인 현금(US\$[0-9,]+)/.exec(document.body.textContent);
    const cashBeforeText = cashBeforeMatch?.[1] ?? "";
    expect(cashBeforeText).not.toBe("");

    fireEvent.click(screen.getByRole("button", { name: "가까운 이 돌봄·연락" }));

    // Relationships tab immediately reflects newly observed death and hides target from living contacts
    await waitFor(() => {
      expect(screen.getByText(/·사망/)).toBeInTheDocument();
    });
    expect(document.body.textContent).toContain(`개인 현금${cashBeforeText}`);
    expect(
      screen.getByLabelText("돌봄·연락 대상").querySelector(`option[value="${target.id}"]`)
    ).toBeNull();

    // Switch back to life log tab and verify discovery notice
    fireEvent.click(screen.getByRole("button", { name: "생애 기록" }));
    expect(screen.getByRole("region", { name: "생애 기록" })).toHaveTextContent(
      /세상을 떠났다는 소식을 전해 들었다/
    );
  });

  it("E4 UI: lets an unemployed adult pick a specific eligible occupation from the career selector", async () => {
    let state = initialize("playtest-pg-steady", world);
    for (let guard = 0; guard < 240; guard += 1) {
      if (state.phase.kind === "ended") {
        break;
      }
      if (state.phase.kind === "awaiting-choice") {
        const cid = state.phase.encounter.availableChoiceIds[0];
        if (cid === undefined) {
          break;
        }
        const res = step(
          state,
          { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: cid },
          world
        );
        if (res.kind !== "accepted") {
          break;
        }
        state = res.transition.state;
        continue;
      }
      const player = state.characters[state.playerId];
      if (player !== undefined && (state.currentMonth as number) - (player.birthMonth as number) >= 220) {
        break;
      }
      const res = step(state, { kind: "advance", maxMonths: 1 }, world);
      if (res.kind !== "accepted") {
        break;
      }
      state = res.transition.state;
    }

    const basePlayer = state.characters[state.playerId];
    if (basePlayer === undefined) {
      return;
    }
    const termRes = terminateCharacterEmployment(
      basePlayer,
      state.organizations,
      state.currentMonth,
      { kind: "unemployed" }
    );

    const adultUiState: GameState = {
      ...state,
      phase: { kind: "advancing" },
      lastJobSearchMonth: null,
      organizations: termRes.organizations,
      characters: {
        ...state.characters,
        [basePlayer.id]: {
          ...termRes.character,
          incarceratedMonthsRemaining: 0,
          educationStage: "graduated",
          skills: { ...termRes.character.skills, retail: 0.1, mechanics: 0.1 }
        }
      }
    };
    expect(adultUiState.characters[adultUiState.playerId]?.regionId).toBe(
      asRegionId("port-gellhorn")
    );
    expect(validateGameState(adultUiState, world)).toEqual([]);

    const store = new MemorySaveStore();
    await store.saveSlot(AUTOSAVE_SLOT_NAME, adultUiState, "2026-11-28T00:00:00.000Z");
    render(<App saveStore={store} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "자동 저장 이어하기" })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "자동 저장 이어하기" }));

    await waitFor(() => {
      expect(screen.getByLabelText("지원 직종")).toBeInTheDocument();
    });
    const occupationSelect = screen.getByLabelText("지원 직종");
    fireEvent.change(occupationSelect, { target: { value: "port-retail-clerk" } });
    fireEvent.click(screen.getByRole("button", { name: "구직 시도" }));

    const cliRes = step(
      adultUiState,
      {
        kind: "perform-action",
        action: "seek-adult-employment",
        occupationId: "port-retail-clerk"
      },
      world
    );
    expect(cliRes.kind).toBe("accepted");
    if (cliRes.kind !== "accepted") {
      return;
    }

    await waitFor(async () => {
      const saved = await store.loadSlot(AUTOSAVE_SLOT_NAME);
      expect(saved).toBeDefined();
      if (saved === undefined) {
        return;
      }
      const imported = importSaveJson(JSON.stringify(saved.envelope), world);
      expect(imported.kind).toBe("ok");
      if (imported.kind === "ok") {
        expect(imported.state.characters[imported.state.playerId]?.employment).toEqual(
          cliRes.transition.state.characters[cliRes.transition.state.playerId]?.employment
        );
      }
    });
  });

  it.each([
    {
      seed: "ux-audit-10",
      careType: "foster",
      currentHousingKey: "housing.foster.home",
      legacyHousingKey: "housing.foster",
      housingLabel: "위탁 가정 주택",
      carePlacementLabel: "가정 외 보호(위탁보호)",
      guardianLabel: "위탁 보호자"
    },
    {
      seed: "ux-audit-110",
      careType: "kinship",
      currentHousingKey: "housing.kinship.home",
      legacyHousingKey: "housing.kinship",
      housingLabel: "친족 보호 가구",
      carePlacementLabel: "가정 외 보호(친족 보호)",
      guardianLabel: "친족 보호자"
    }
  ] as const)(
    "LANG-01: resumes a prior $careType-care save and renders household details",
    async (testCase) => {
      const start = initialize(testCase.seed, world);
      const advanced = step(start, { kind: "advance", maxMonths: 120 }, world);
      expect(advanced.kind).toBe("accepted");
      if (advanced.kind !== "accepted") {
        return;
      }

      const protectedState = advanced.transition.state;
      const player = protectedState.characters[protectedState.playerId];
      expect(player?.carePlacement.kind).toBe("out-of-home-care");
      if (player === undefined) {
        throw new Error("Expected player in foster-care fixture");
      }
      const household = protectedState.households[player.householdId];
      if (household === undefined) {
        throw new Error("Expected protected household in fixture");
      }
      expect(household.housingTypeKey).toBe(testCase.currentHousingKey);

      const currentEnvelope = createSaveEnvelope(
        protectedState,
        `prior-${testCase.careType}-care`,
        "2026-11-28T00:00:00.000Z"
      );
      const legacyEnvelope = {
        ...currentEnvelope,
        engineVersion: "0.5.14",
        state: {
          ...currentEnvelope.state,
          engineVersion: "0.5.14",
          households: {
            ...currentEnvelope.state.households,
            [household.id]: {
              ...currentEnvelope.state.households[household.id],
              housingTypeKey: testCase.legacyHousingKey
            }
          }
        }
      };
      const imported = importSaveJson(JSON.stringify(legacyEnvelope), world);
      expect(imported.kind).toBe("ok");
      if (imported.kind !== "ok") {
        return;
      }
      expect(imported.state.phase).toEqual(protectedState.phase);

      const store = new MemorySaveStore();
      await store.saveSlot(AUTOSAVE_SLOT_NAME, imported.state, "2026-11-28T00:00:00.000Z");
      render(<App saveStore={store} />);
      const continueButton = await screen.findByRole("button", { name: "자동 저장 이어하기" });
      fireEvent.click(continueButton);

      const householdTab = await screen.findByRole("button", { name: "가구/관계" });
      fireEvent.click(householdTab);
      expect(screen.getByText(testCase.carePlacementLabel)).toBeInTheDocument();
      expect(screen.getByText(testCase.housingLabel)).toBeInTheDocument();
      expect(screen.getByText(new RegExp(`${testCase.guardianLabel}\\(보호자`))).toBeInTheDocument();

      if (protectedState.phase.kind === "awaiting-choice") {
        expect(screen.getByRole("button", { name: /^1\./ })).toBeInTheDocument();
      } else {
        expect(screen.getByRole("button", { name: /개월 진행/ })).toBeInTheDocument();
      }
    }
  );

  it("G2 UI: collapses quiet routine streaks in compact view without mutating state and selects relationship targets", async () => {
    const store = new MemorySaveStore();
    await renderFreshLife(store);

    // Advance and change policy repeatedly so both routine events and resolved encounters compact cleanly
    fireEvent.click(screen.getByText("생활 방침 조정"));
    fireEvent.change(screen.getByLabelText("생활 방침"), { target: { value: "frugal" } });
    fireEvent.change(screen.getByLabelText("활동 방향"), { target: { value: "study" } });
    fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
    const firstChoiceBtn = screen.queryByRole("button", { name: /^1\./ });
    if (firstChoiceBtn !== null) {
      fireEvent.click(firstChoiceBtn);
    }
    const logRegion = screen.getByRole("region", { name: "생애 기록" });
    const allCount = logRegion.querySelectorAll("li").length;

    fireEvent.click(screen.getByRole("button", { name: "조용한 달 요약" }));
    const compactItems = logRegion.querySelectorAll("li");
    expect(compactItems.length).toBeLessThan(allCount);
    expect(logRegion).toHaveTextContent(/일상·방침 기록 .*건을 묶어 표시했다/);

    fireEvent.click(screen.getByRole("button", { name: "전체 기록" }));
    expect(logRegion.querySelectorAll("li")).toHaveLength(allCount);

    // Resume an adult snapshot with living relationships to verify lifeFocus & targetCharacterId UI
    let state = initialize("g2-ui-adult", world);
    for (let guard = 0; guard < 240; guard += 1) {
      if (state.phase.kind === "ended") {
        break;
      }
      if (state.phase.kind === "awaiting-choice") {
        const cid = state.phase.encounter.availableChoiceIds[0];
        if (cid === undefined) {
          break;
        }
        const chosen = step(
          state,
          { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: cid },
          world
        );
        if (chosen.kind !== "accepted") {
          break;
        }
        state = chosen.transition.state;
        continue;
      }
      const p = state.characters[state.playerId];
      if (p !== undefined && (state.currentMonth as number) - (p.birthMonth as number) >= 220) {
        break;
      }
      const adv = step(state, { kind: "advance", maxMonths: 1 }, world);
      if (adv.kind !== "accepted") {
        break;
      }
      state = adv.transition.state;
    }
    const adultReady = state.phase.kind === "awaiting-choice" ? { ...state, phase: { kind: "advancing" as const } } : state;
    const adultJson = exportSaveJson(adultReady, "adult-g2", "2026-11-28T00:00:00.000Z");

    fireEvent.click(screen.getByRole("button", { name: "타이틀" }));
    fireEvent.click(screen.getByRole("button", { name: "저장 관리" }));
    fireEvent.change(screen.getByLabelText("JSON 가져오기"), { target: { value: adultJson } });
    fireEvent.click(screen.getByRole("button", { name: "JSON 가져오기" }));
    await waitFor(() => {
      expect(screen.getByLabelText("삶의 방향")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText("삶의 방향"), { target: { value: "family-care" } });
    expect(screen.getByText(/방향: 가족·돌봄 우선/)).toBeInTheDocument();

    if (screen.queryByLabelText("돌봄·연락 대상") !== null) {
      fireEvent.click(screen.getByRole("button", { name: "가까운 이 돌봄·연락" }));
      await waitFor(() => {
        expect(screen.getByRole("region", { name: "생애 기록" })).toHaveTextContent(
          /유대를 다졌다|신뢰와 관계를 이어갔다/
        );
      });
    }
  });

  it("displays action costs, remaining hours, nurture mode selector, cooldowns, and surplus opportunity-cost feedback", async () => {
    const store = new MemorySaveStore();
    await renderFreshLife(store);
    const world = loadDefaultWorld();
    let state = initialize("ui-h3-action-guidance", world);
    for (let i = 0; i < 260; i += 1) {
      if (state.phase.kind === "ended") {
        break;
      }
      if (state.phase.kind === "awaiting-choice") {
        const cid = state.phase.encounter.availableChoiceIds[0];
        if (cid === undefined) {
          break;
        }
        const chosen = step(
          state,
          { kind: "choose", encounterId: state.phase.encounter.encounterId, choiceId: cid },
          world
        );
        if (chosen.kind !== "accepted") {
          break;
        }
        state = chosen.transition.state;
        continue;
      }
      const p = state.characters[state.playerId];
      if (p !== undefined && (state.currentMonth as number) - (p.birthMonth as number) >= 220) {
        break;
      }
      const adv = step(state, { kind: "advance", maxMonths: 1 }, world);
      if (adv.kind !== "accepted") {
        break;
      }
      state = adv.transition.state;
    }

    const baseState = state.phase.kind === "awaiting-choice" ? { ...state, phase: { kind: "advancing" as const } } : state;
    const basePlayer = baseState.characters[baseState.playerId];
    const baseHousehold = basePlayer !== undefined ? baseState.households[basePlayer.householdId] : undefined;
    if (basePlayer === undefined || baseHousehold === undefined) {
      throw new Error("Expected adult player and household");
    }

    const seededState = {
      ...baseState,
      discretionaryHoursUsedThisMonth: 0,
      characters: {
        ...baseState.characters,
        [basePlayer.id]: {
          ...basePlayer,
          employment: { kind: "unemployed" as const },
          training: null,
          cashCents: asCents(180000),
          savingsAssetsCents: asCents(100000),
          arrearsCents: asCents(20000)
        }
      },
      households: {
        ...baseState.households,
        [baseHousehold.id]: {
          ...baseHousehold,
          cashCents: asCents(80000)
        }
      }
    };
    const saveJson = exportSaveJson(seededState, "ui-h3-seed", "2026-11-28T00:00:00.000Z");

    fireEvent.click(screen.getByRole("button", { name: "타이틀" }));
    fireEvent.click(screen.getByRole("button", { name: "저장 관리" }));
    fireEvent.change(screen.getByLabelText("JSON 가져오기"), { target: { value: saveJson } });
    fireEvent.click(screen.getByRole("button", { name: "JSON 가져오기" }));

    await waitFor(() => {
      expect(screen.getByLabelText("개인 목표 행동 안내")).toBeInTheDocument();
    });

    const guidance = screen.getByLabelText("개인 목표 행동 안내");
    expect(guidance).toHaveTextContent(/돌봄·연락: 10h · US\$0/);
    expect(guidance).toHaveTextContent(/지역사회 활동: 15h · \$0/);
    expect(guidance).toHaveTextContent(/여유 생활·경험: 15h · US\$800/);
    expect(guidance).toHaveTextContent(/기회비용 주의/);

    // Switch nurture mode to gift-support to verify paid cost readout, then back to contact
    fireEvent.change(screen.getByLabelText("돌봄·연락 방식"), { target: { value: "gift-support" } });
    expect(screen.getByLabelText("개인 목표 행동 안내")).toHaveTextContent(/돌봄·연락: 10h · US\$120/);
    fireEvent.change(screen.getByLabelText("돌봄·연락 방식"), { target: { value: "contact" } });

    const beforeRemainingMatch = /현재 여력: (\d+)h/.exec(document.body.textContent);
    const beforeHours = Number(beforeRemainingMatch?.[1] ?? 0);

    fireEvent.click(screen.getByRole("button", { name: "가까운 이 돌봄·연락" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "가까운 이 돌봄·연락" })).toBeDisabled();
    });
    expect(screen.getByLabelText("개인 목표 행동 안내")).toHaveTextContent(/쿨타임 2개월 남음/);
    expect(document.body.textContent).toContain(`현재 여력: ${String(beforeHours - 10)}h`);

    // Enjoy surplus experience deducts $800 from personal cash ($1,800 -> $1,000) without touching household cash ($800)
    fireEvent.click(screen.getByRole("button", { name: "여유 시간·문화·회복 누리기" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "여유 시간·문화·회복 누리기" })).toBeDisabled();
    });
    expect(screen.getByLabelText("개인 목표 행동 안내")).toHaveTextContent(/쿨타임 3개월 남음/);
    expect(document.body.textContent).toContain("US$1,000");
    expect(document.body.textContent).toContain("US$800");
  });
});
