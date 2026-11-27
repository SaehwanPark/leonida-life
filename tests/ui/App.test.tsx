// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MemorySaveStore } from "../../src/persistence/storage.js";
import { App } from "../../src/ui/App.js";

describe("App UI integration (M1 & UX-01)", () => {
  it("renders Korean UI, navigates detail tabs with Escape return, advances, and saves", async () => {
    const store = new MemorySaveStore();
    render(<App saveStore={store} />);

    expect(screen.getByRole("heading", { name: "Leonida Life" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "생애 기록" })).toBeInTheDocument();

    // Detail tab inspection and Escape back to log
    fireEvent.click(screen.getByRole("button", { name: "개인" }));
    expect(screen.getByText(/학력 상태/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("heading", { name: "생애 기록" })).toBeInTheDocument();

    // Advance 12 months
    fireEvent.click(screen.getByRole("button", { name: "12개월 진행" }));
    expect(screen.getByText(/1세 0개월/)).toBeInTheDocument();

    // Save slot
    fireEvent.click(screen.getByRole("button", { name: "현재 상태 저장" }));
    await waitFor(() => {
      expect(screen.getByText(/slot-1/)).toBeInTheDocument();
    });

    // Reject malformed save import without crashing
    const importBox = screen.getByLabelText("JSON 가져오기");
    fireEvent.change(importBox, { target: { value: "{bad" } });
    fireEvent.click(screen.getByRole("button", { name: "JSON 가져오기" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/올바르지 않거나/);
  });
});
