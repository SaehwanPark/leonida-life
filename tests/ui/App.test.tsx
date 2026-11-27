// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AUTOSAVE_SLOT_NAME } from "../../src/application/session.js";
import { loadDefaultWorld } from "../../src/content/worldLoader.js";
import type { ChoiceId } from "../../src/domain/types.js";
import { MemorySaveStore, type SaveStore } from "../../src/persistence/storage.js";
import { initialize, step, type GameState } from "../../src/simulation/engine.js";
import { App } from "../../src/ui/App.js";

const world = loadDefaultWorld();

describe("App UI integration (DET-01, SAVE-01, UX-01)", () => {
  it("DET-01: matches UI command trace and rendered state against headless CLI step-by-step", async () => {
    const store = new MemorySaveStore();
    render(<App saveStore={store} />);

    // Start specific deterministic seed via UI
    const seedBox = screen.getByLabelText("시드");
    fireEvent.change(seedBox, { target: { value: "det-01-equiv" } });
    fireEvent.click(screen.getByRole("button", { name: "출생 시작" }));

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

  it("renders Korean UI, keeps named slots isolated from autosave, and handles save errors safely", async () => {
    const store = new MemorySaveStore();
    render(<App saveStore={store} />);

    expect(screen.getByRole("heading", { name: "Leonida Life" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "생애 기록" })).toBeInTheDocument();

    // Detail tab inspection and Escape back to log
    fireEvent.click(screen.getByRole("button", { name: "개인" }));
    expect(screen.getByText(/학력 상태/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("heading", { name: "생애 기록" })).toBeInTheDocument();

    // Advance 12 months triggers autosave without creating a named slot
    fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
    expect(screen.getByText(/1세 0개월/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "자동 저장 이어하기" })).toBeInTheDocument();
    });
    expect(screen.getByText("저장된 슬롯이 없습니다.")).toBeInTheDocument();

    // Explicit manual save creates named slot
    fireEvent.click(screen.getByRole("button", { name: "현재 상태 저장" }));
    await waitFor(() => {
      expect(screen.getByText(/slot-1/)).toBeInTheDocument();
    });

    // Empty slot name rejected without overwriting slot-1
    fireEvent.change(screen.getByLabelText("저장 슬롯 이름"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "현재 상태 저장" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/슬롯 이름/);

    // Reject malformed save import without crashing
    const importBox = screen.getByLabelText("JSON 가져오기");
    fireEvent.change(importBox, { target: { value: "{bad" } });
    fireEvent.click(screen.getByRole("button", { name: "JSON 가져오기" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/올바르지 않거나/);
  });

  it("surfaces storage write failure in error banner instead of crashing", async () => {
    const failingStore: SaveStore = {
      listSlots: () => Promise.resolve([]),
      loadSlot: () => Promise.resolve(undefined),
      deleteSlot: () => Promise.resolve(),
      saveSlot: () => Promise.reject(new Error("Quota exceeded"))
    };
    render(<App saveStore={failingStore} />);
    fireEvent.click(screen.getByRole("button", { name: "현재 상태 저장" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/저장 중 오류/);
    });
  });

  it("D2: filters milestone events cleanly in life log without mutating underlying state", () => {
    const store = new MemorySaveStore();
    render(<App saveStore={store} />);

    fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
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
});
