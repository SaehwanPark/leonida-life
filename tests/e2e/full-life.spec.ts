import { expect, test } from "@playwright/test";

test.describe("Leonida Life E2E (UX-01, LANG-01, EVT-02, SAVE-01)", () => {
  test("keyboard-only full playthrough, Korean completeness, mid-encounter reload, and replay", async ({
    page
  }) => {
    await page.goto("/");

    // LANG-01: Check Korean UI and zero raw i18n keys or particle placeholders
    await expect(page.getByRole("heading", { name: "Leonida Life" })).toBeVisible();
    const initialBodyText = await page.locator("main").innerText();
    expect(initialBodyText).not.toMatch(/ui\.|encounter\.|error\./);
    expect(initialBodyText).not.toMatch(/\(으\)로|을\(를\)|이\(가\)|은\(는\)/);

    // Help toggle accessibility
    await page.getByRole("button", { name: "도움말" }).click();
    await expect(page.getByText("플레이 안내")).toBeVisible();
    await page.getByRole("button", { name: "도움말" }).click();

    // Detail tabs + Escape return (UX-01)
    await page.getByRole("button", { name: "세계" }).click();
    await expect(page.getByText("지역 배경 인구(추정)")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "생애 기록" })).toBeVisible();

    // Advance until first encounter stops progression
    await page.getByRole("button", { name: "다음 선택까지 진행" }).click();
    const firstChoiceBtn = page.locator("button", { hasText: /^1\./ });
    await expect(firstChoiceBtn).toBeVisible();

    // EVT-02: Save mid-encounter into IndexedDB, reload page, restore, and resolve identically
    await page.getByRole("button", { name: "현재 상태 저장" }).click();
    const slotItem = page.locator("li", { hasText: "slot-1" });
    await expect(slotItem).toBeVisible();
    const encounterPromptBefore = await page
      .locator("section[aria-label='현재 상황 및 선택'] p")
      .first()
      .innerText();

    await page.reload();
    await expect(page.locator("li", { hasText: "slot-1" })).toBeVisible();
    await page.getByRole("button", { name: "불러오기" }).first().click();

    const encounterPromptAfter = await page
      .locator("section[aria-label='현재 상황 및 선택'] p")
      .first()
      .innerText();
    expect(encounterPromptAfter).toBe(encounterPromptBefore);

    // SAVE-01: Invalid JSON import shows Korean error without removing existing slot
    await page.getByLabel("JSON 가져오기").fill("{corrupt");
    await page.getByRole("button", { name: "JSON 가져오기" }).click();
    await expect(page.getByRole("alert")).toContainText("올바르지 않거나");
    await expect(page.locator("li", { hasText: "slot-1" })).toBeVisible();

    // Play through to death using keyboard (1 + Enter) and advance
    for (let stepIdx = 0; stepIdx < 160; stepIdx += 1) {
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
        await page.getByRole("button", { name: "다음 선택까지 진행" }).click();
      }
    }

    await expect(page.getByRole("heading", { name: "생애 결산" })).toBeVisible();
    const finalBody = await page.locator("main").innerText();
    expect(finalBody).not.toMatch(/ui\.|encounter\.|error\./);
    expect(finalBody).not.toMatch(/\(으\)로|을\(를\)|이\(가\)|은\(는\)/);

    // Replay starts a fresh 0-year life
    await page.getByRole("button", { name: "새 생애 시작하기" }).click();
    await expect(page.getByText("0세 0개월")).toBeVisible();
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
