import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Focuses an interactive element and activates it via keyboard Enter (no mouse click).
 */
async function pressEnterOn(locator: Locator, page: Page): Promise<void> {
  await locator.focus();
  await expect(locator).toBeFocused();
  await page.keyboard.press("Enter");
}

test.describe("Leonida Life E2E (UX-01, LANG-01, EVT-02, SAVE-01)", () => {
  test("keyboard-only full playthrough, Korean completeness, mid-encounter reload, and replay", async ({
    page
  }) => {
    await page.goto("/");

    // LANG-01: Check Korean UI and zero raw i18n keys or particle placeholders
    await expect(page.getByRole("heading", { name: "Leonida Life" })).toBeVisible();
    const initialBodyText = await page.locator("main").innerText();
    expect(initialBodyText).not.toMatch(/ui\.|encounter\.|error\.|\{[a-zA-Z0-9_]+\}/);
    expect(initialBodyText).not.toMatch(/\(으\)로|을\(를\)|이\(가\)|은\(는\)/);

    // Verify Tab keyboard traversal does not trap focus on initial screen
    await page.keyboard.press("Tab");
    const firstFocusedTag = await page.evaluate(() => document.activeElement?.tagName ?? "");
    expect(["BUTTON", "INPUT", "SELECT"]).toContain(firstFocusedTag);

    // Help toggle via keyboard Enter
    const helpBtn = page.getByRole("button", { name: "도움말" });
    await pressEnterOn(helpBtn, page);
    await expect(page.getByText("플레이 안내")).toBeVisible();
    await pressEnterOn(helpBtn, page);

    // Detail tabs + Escape return via keyboard only (UX-01)
    await pressEnterOn(page.getByRole("button", { name: "세계" }), page);
    await expect(page.getByText("지역 배경 인구(추정)")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "생애 기록" })).toBeVisible();

    // Advance via keyboard until first encounter stops progression
    await pressEnterOn(page.getByRole("button", { name: "다음 선택까지 진행" }), page);
    const firstChoiceBtn = page.locator("button", { hasText: /^1\./ });
    await expect(firstChoiceBtn).toBeVisible();

    // EVT-02: Save mid-encounter into IndexedDB via keyboard, reload, restore, and verify resolved outcome matches
    await pressEnterOn(page.getByRole("button", { name: "현재 상태 저장" }), page);
    const slotItem = page.locator("li", { hasText: "slot-1" });
    await expect(slotItem).toBeVisible();
    const encounterPromptBefore = await page
      .locator("section[aria-label='현재 상황 및 선택'] p")
      .first()
      .innerText();

    // Resolve once directly to capture expected outcome text, then reload slot-1 and verify identical outcome
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    const directLastLogEntry = await page
      .locator("section[aria-label='생애 기록'] li")
      .last()
      .innerText();

    await page.reload();
    await expect(page.locator("li", { hasText: "slot-1" })).toBeVisible();
    await pressEnterOn(page.getByRole("button", { name: "불러오기" }).first(), page);

    const encounterPromptAfter = await page
      .locator("section[aria-label='현재 상황 및 선택'] p")
      .first()
      .innerText();
    expect(encounterPromptAfter).toBe(encounterPromptBefore);

    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    const restoredLastLogEntry = await page
      .locator("section[aria-label='생애 기록'] li")
      .last()
      .innerText();
    expect(restoredLastLogEntry).toBe(directLastLogEntry);

    // SAVE-01: Invalid JSON import via keyboard shows Korean error without removing existing slot
    const importArea = page.getByLabel("JSON 가져오기");
    await importArea.focus();
    await importArea.fill("{corrupt");
    await pressEnterOn(page.getByRole("button", { name: "JSON 가져오기" }), page);
    await expect(page.getByRole("alert")).toContainText("올바르지 않거나");
    await expect(page.locator("li", { hasText: "slot-1" })).toBeVisible();

    // Play through to death using keyboard only (1 + Enter and Enter on advance button)
    for (let stepIdx = 0; stepIdx < 260; stepIdx += 1) {
      const replayVisible = await page
        .getByRole("button", { name: "새 생애 시작하기" })
        .isVisible();
      if (replayVisible) {
        break;
      }
      const choiceVisible = await page.locator("button", { hasText: /^1\./ }).isVisible();
      if (choiceVisible) {
        await page.keyboard.press("1");
        await page.keyboard.press("Enter");
      } else {
        await pressEnterOn(page.getByRole("button", { name: "다음 선택까지 진행" }), page);
      }
    }

    await expect(page.getByRole("heading", { name: "생애 결산" })).toBeVisible();
    const finalBody = await page.locator("main").innerText();
    expect(finalBody).not.toMatch(/ui\.|encounter\.|error\.|\{[a-zA-Z0-9_]+\}/);
    expect(finalBody).not.toMatch(/\(으\)로|을\(를\)|이\(가\)|은\(는\)/);

    // Replay starts a fresh 0-year life via keyboard without deleting slot-1
    await pressEnterOn(page.getByRole("button", { name: "새 생애 시작하기" }), page);
    await expect(page.getByText("0세 0개월")).toBeVisible();
    await expect(page.locator("li", { hasText: "slot-1" })).toBeVisible();
  });

  test("responsive mobile viewport fits without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(overflow).toBe(false);
  });
});
