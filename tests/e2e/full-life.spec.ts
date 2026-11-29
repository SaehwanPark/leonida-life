import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Focuses an interactive element and activates it via keyboard Enter (no mouse click).
 */
async function pressEnterOn(locator: Locator, page: Page): Promise<void> {
  await locator.focus();
  await expect(locator).toBeFocused();
  await page.keyboard.press("Enter");
}

async function pressEnterOnProgressOption(page: Page, buttonName: string): Promise<void> {
  const disclosure = page.locator("details").filter({ hasText: "다른 진행 간격 선택" });
  const summary = disclosure.locator("summary");
  if ((await disclosure.getAttribute("open")) === null) {
    await pressEnterOn(summary, page);
  }
  await pressEnterOn(page.getByRole("button", { name: buttonName }), page);
}

test.describe("Leonida Life E2E (UX-01/02/03/04, LANG-01, EVT-02, SAVE-01/02)", () => {
  test("keyboard-only title, save management, full playthrough, reload, and replay", async ({
    page
  }) => {
    await page.goto("/");

    // LANG-01: Check Korean UI and zero raw i18n keys or particle placeholders
    await expect(page.getByRole("heading", { name: "Leonida Life" })).toBeVisible();
    const initialBodyText = await page.locator("main").innerText();
    expect(initialBodyText).not.toMatch(/ui\.|encounter\.|error\.|\{[a-zA-Z0-9_]+\}/);
    expect(initialBodyText).not.toMatch(/\(으\)로|을\(를\)|이\(가\)|은\(는\)/);

    // UX-02 / UX-03: the title appears first; inspect an exact birth candidate before accepting it.
    const startLifeButton = page.getByRole("button", { name: "새 인생 시작" });
    await expect(startLifeButton).toBeEnabled();
    await page.keyboard.press("Tab");
    await expect(startLifeButton).toBeFocused();
    const seedSummary = page.locator("summary");
    await page.keyboard.press("Tab");
    await expect(seedSummary).toBeFocused();
    await page.keyboard.press("Enter");
    const seedInput = page.getByLabel("시드");
    await page.keyboard.press("Tab");
    await expect(seedInput).toBeFocused();
    await seedInput.pressSequentially("leonida-001");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(startLifeButton).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "출생 조건 미리보기" })).toBeFocused();
    const candidateFacts = page.getByRole("region", { name: "현재 알려진 출발 조건" });
    await expect(candidateFacts).toContainText("포트 겔혼");
    await expect(candidateFacts).toContainText("원가정");
    await expect(candidateFacts).toContainText("연방 빈곤 가이드라인");
    const acceptCandidateButton = page.getByRole("button", { name: "이 삶 시작" });
    await page.keyboard.press("Tab");
    await expect(acceptCandidateButton).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "생애 기록" })).toBeVisible();
    await expect(page.getByRole("button", { name: "12개월 진행" })).toBeVisible();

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
    await expect(page.getByRole("button", { name: "세계" })).toBeFocused();

    // Advance via keyboard until first encounter stops progression
    await pressEnterOnProgressOption(page, "다음 선택까지 진행");
    await expect(page.getByRole("region", { name: "현재 상황 및 선택" })).toContainText(
      /진행 결과: \d+개월 경과\. 새 선택이 대기해 멈췄습니다\./
    );
    const firstChoiceBtn = page.locator("button", { hasText: /^1\./ });
    await expect(firstChoiceBtn).toBeVisible();

    // EVT-02 / SAVE-02: save a named slot from management, reload to the title, restore it, and compare the outcome.
    await pressEnterOn(page.getByRole("button", { name: "타이틀", exact: true }), page);
    await pressEnterOn(page.getByRole("button", { name: "저장 관리" }), page);
    await pressEnterOn(page.getByRole("button", { name: "현재 상태 저장" }), page);
    const slotItem = page.locator("li", { hasText: "slot-1" });
    await expect(slotItem).toBeVisible();
    await pressEnterOn(page.getByRole("button", { name: "현재 세션으로 돌아가기" }), page);
    const encounterPanel = page.getByRole("region", { name: "현재 상황 및 선택" });
    const encounterPromptBefore = (await encounterPanel.innerText()).replace(
      /^진행 결과:.*\n/m,
      ""
    ).trim();

    // Resolve once directly to capture expected outcome text, then reload slot-1 and verify identical outcome
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    const directLastLogEntry = await page
      .locator("section[aria-label='생애 기록'] li")
      .last()
      .innerText();

    await page.reload();
    await pressEnterOn(page.getByRole("button", { name: "저장 관리" }), page);
    await expect(page.locator("li", { hasText: "slot-1" })).toBeVisible();
    await pressEnterOn(page.getByRole("button", { name: "불러오기" }).first(), page);

    const encounterPromptAfter = (await encounterPanel.innerText()).replace(
      /^진행 결과:.*\n/m,
      ""
    ).trim();
    expect(encounterPromptAfter).toBe(encounterPromptBefore);

    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    const restoredLastLogEntry = await page
      .locator("section[aria-label='생애 기록'] li")
      .last()
      .innerText();
    expect(restoredLastLogEntry).toBe(directLastLogEntry);

    // SAVE-01: Invalid JSON import via keyboard shows Korean error without removing existing slot
    await pressEnterOn(page.getByRole("button", { name: "타이틀", exact: true }), page);
    await pressEnterOn(page.getByRole("button", { name: "저장 관리" }), page);
    const importArea = page.getByLabel("JSON 가져오기");
    await importArea.focus();
    await importArea.fill("{corrupt");
    await pressEnterOn(page.getByRole("button", { name: "JSON 가져오기" }), page);
    await expect(page.getByRole("alert")).toContainText("올바르지 않거나");
    await expect(page.locator("li", { hasText: "slot-1" })).toBeVisible();
    await pressEnterOn(page.getByRole("button", { name: "현재 세션으로 돌아가기" }), page);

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
        await pressEnterOnProgressOption(page, "다음 선택까지 진행");
      }
    }

    const endingHeading = page.getByRole("heading", { name: "생애 결산" });
    await expect(endingHeading).toBeFocused();
    const endingRegion = page.getByRole("region", { name: "생애 결산" });
    await expect(endingRegion).toContainText("기록에서 확인할 수 있는 인연");
    await expect(endingRegion).toContainText("가구 공동 현금");
    await expect(endingRegion).toContainText("개인·가구 미납금 합계");
    await expect(endingRegion).not.toContainText("개인 미납금:");
    await expect(page.getByRole("button", { name: "다음 선택까지 진행" })).toHaveCount(0);
    const summaryRecordToggle = page.getByText("생애 기록 보기", { exact: true });
    await pressEnterOn(summaryRecordToggle, page);
    const endingRecordDetails = page.locator("details[open]");
    await expect(endingRecordDetails).toContainText("생을 마감했다.");
    const endingRecordTextBeforeReload = await endingRecordDetails.innerText();
    await page.keyboard.press("Enter");
    await expect(page.locator("details[open]")).toHaveCount(0);
    const finalBody = await page.locator("main").innerText();
    expect(finalBody).not.toMatch(/ui\.|encounter\.|error\.|\{[a-zA-Z0-9_]+\}/);
    expect(finalBody).not.toMatch(/\(으\)로|을\(를\)|이\(가\)|은\(는\)/);

    // UX-04 / SAVE-02: title and a reloaded ended autosave reopen the same record.
    const endingTextBeforeReload = await endingRegion.innerText();
    await pressEnterOn(page.getByRole("button", { name: "타이틀", exact: true }), page);
    const savedEndingButton = page.getByRole("button", { name: "결산 확인" });
    await expect(savedEndingButton).toBeVisible();
    await expect(page.getByRole("button", { name: "결산과 생애 기록 다시 보기" })).toBeVisible();
    await page.reload();
    await pressEnterOn(page.getByRole("button", { name: "결산 확인" }), page);
    await expect(endingHeading).toBeFocused();
    await expect(page.locator("details[open]")).toHaveCount(0);
    expect(await endingRegion.innerText()).toBe(endingTextBeforeReload);
    await pressEnterOn(page.getByText("생애 기록 보기", { exact: true }), page);
    const restoredEndingRecordDetails = page.locator("details[open]");
    await expect(restoredEndingRecordDetails).toContainText("생을 마감했다.");
    expect(await restoredEndingRecordDetails.innerText()).toBe(endingRecordTextBeforeReload);
    await page.keyboard.press("Enter");

    await pressEnterOn(page.getByRole("button", { name: "타이틀로" }), page);
    await pressEnterOn(page.getByRole("button", { name: "결산과 생애 기록 다시 보기" }), page);
    await expect(endingHeading).toBeFocused();

    // Replay starts a fresh 0-year life via keyboard without deleting slot-1
    await pressEnterOn(page.getByRole("button", { name: "새 생애 시작하기" }), page);
    await expect(page.getByRole("heading", { name: "출생 조건 미리보기" })).toBeFocused();
    await expect(page.getByText(/현재 결산과 기록은 새 생애를 확정하기 전까지/)).toBeVisible();
    await pressEnterOn(page.getByRole("button", { name: "현재 결산 다시 보기" }), page);
    await expect(endingHeading).toBeFocused();
    await pressEnterOn(page.getByRole("button", { name: "출생 후보로 돌아가기" }), page);
    await pressEnterOn(page.getByRole("button", { name: "이 삶 시작" }), page);
    await expect(page.getByText("0세 0개월")).toBeVisible();
    await expect(page.getByText(/^진행 결과:/)).toHaveCount(0);
    await pressEnterOn(page.getByRole("button", { name: "타이틀", exact: true }), page);
    await pressEnterOn(page.getByRole("button", { name: "저장 관리" }), page);
    await expect(page.locator("li", { hasText: "slot-1" })).toBeVisible();
    await pressEnterOn(page.getByRole("button", { name: "현재 세션으로 돌아가기" }), page);
  });

  test("keyboard-only early death summarizes lived months and reopens from title and birth preview", async ({
    page
  }) => {
    await page.goto("/");
    const startLifeButton = page.getByRole("button", { name: "새 인생 시작" });
    await pressEnterOn(page.locator("summary").filter({ hasText: "고급 설정 · 시드" }), page);
    await page.getByLabel("시드").fill("ux-audit-131");
    await pressEnterOn(startLifeButton, page);
    await expect(page.getByRole("heading", { name: "출생 조건 미리보기" })).toBeFocused();
    await pressEnterOn(page.getByRole("button", { name: "이 삶 시작" }), page);
    await pressEnterOn(page.getByRole("button", { name: "12개월 진행" }), page);
    await expect(page.getByText("진행 결과: 1개월 경과. 생애가 끝나 멈췄습니다.")).toBeVisible();

    const endingHeading = page.getByRole("heading", { name: "생애 결산" });
    await expect(endingHeading).toBeFocused();
    const summary = page.getByRole("region", { name: "생애 결산" });
    await expect(summary).toContainText("0세 1개월");
    await expect(summary).toContainText("성인기에 이르기 전 생애가 끝났습니다.");
    await expect(summary).toContainText("루카스 산토스");
    await expect(summary).not.toContainText("학력 상태:");
    await expect(summary).not.toContainText("고용 상태:");
    await expect(page.getByRole("complementary", { name: "현재 인물 요약" })).not.toContainText("고용 상태");

    const recordToggle = page.getByText("생애 기록 보기", { exact: true });
    await pressEnterOn(recordToggle, page);
    await expect(page.locator("details[open]")).toContainText("태어났다.");
    await expect(page.locator("details[open]")).toContainText("생을 마감했다.");
    await page.keyboard.press("Enter");
    await pressEnterOn(page.getByRole("button", { name: "타이틀로" }), page);
    await pressEnterOn(page.getByRole("button", { name: "결산과 생애 기록 다시 보기" }), page);
    await expect(endingHeading).toBeFocused();

    await pressEnterOn(page.getByRole("button", { name: "새 생애 시작하기" }), page);
    await expect(page.getByRole("button", { name: "현재 결산 다시 보기" })).toBeVisible();
    await pressEnterOn(page.getByRole("button", { name: "현재 결산 다시 보기" }), page);
    await expect(endingHeading).toBeFocused();
    await pressEnterOn(page.getByRole("button", { name: "출생 후보로 돌아가기" }), page);
    await pressEnterOn(page.getByRole("button", { name: "뒤로" }), page);
    await expect(startLifeButton).toBeFocused();
  });

  test("keyboard-only care birth preview can be rerolled and returned without starting", async ({
    page
  }) => {
    await page.goto("/");
    const startLifeButton = page.getByRole("button", { name: "새 인생 시작" });
    await expect(startLifeButton).toBeEnabled();
    await page.keyboard.press("Tab");
    await expect(startLifeButton).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("summary")).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    const seedInput = page.getByLabel("시드");
    await expect(seedInput).toBeFocused();
    await seedInput.fill("ux-audit-5");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(startLifeButton).toBeFocused();
    await page.keyboard.press("Enter");

    const candidateFacts = page.getByRole("region", { name: "현재 알려진 출발 조건" });
    await expect(candidateFacts).toContainText("보호양육");
    await expect(candidateFacts).toContainText("위탁보호");
    await expect(candidateFacts).toContainText("부모 사망 여부");
    await expect(candidateFacts).not.toContainText("연방 빈곤 가이드라인");

    const rerollButton = page.getByRole("button", { name: "다시 뽑기" });
    await pressEnterOn(rerollButton, page);
    await expect(rerollButton).toBeFocused();
    await expect(page.getByRole("status")).toHaveText("새 출생 후보로 바뀌었습니다.");
    await expect(page.getByText(/^시드: leonida-/)).toBeVisible();

    await page.keyboard.press("Tab");
    const backButton = page.getByRole("button", { name: "뒤로" });
    await expect(backButton).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(startLifeButton).toBeFocused();
    await expect(page.getByRole("region", { name: "생애 기록" })).not.toBeVisible();
  });

  test("responsive panels keep choices and log available at desktop and narrow viewports", async ({
    page
  }) => {
    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 390, height: 844 },
      { width: 320, height: 844 },
      // 390×844 at 200% browser zoom has an approximately 195×422 CSS viewport.
      { width: 195, height: 422 }
    ]) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const startLifeButton = page.getByRole("button", { name: "새 인생 시작" });
      await expect(startLifeButton).toBeEnabled();
      await pressEnterOn(startLifeButton, page);
      await pressEnterOn(page.getByRole("button", { name: "이 삶 시작" }), page);
      await pressEnterOnProgressOption(page, "다음 선택까지 진행");

      const firstChoice = page.locator("button[data-choice-idx='0']");
      const choiceBox = await firstChoice.boundingBox();
      expect(choiceBox).not.toBeNull();
      if (choiceBox !== null && viewport.width >= 320) {
        expect(choiceBox.y).toBeGreaterThanOrEqual(0);
        expect(choiceBox.y + choiceBox.height).toBeLessThanOrEqual(viewport.height);
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      }
      await expect(firstChoice).toBeVisible();
      await expect(page.getByRole("heading", { name: "생애 기록" })).toBeVisible();
      await expect(page.locator("section[aria-label='현재 상황 및 선택']")).toHaveAttribute(
        "aria-live",
        "polite"
      );
      await expect(page.locator("section[aria-label='생애 기록']")).toHaveAttribute(
        "aria-live",
        "polite"
      );

      const dateBefore = await page.locator("header").innerText();
      const logList = page.locator("section[aria-label='생애 기록'] ul");
      const scrollBefore = await logList.evaluate((element) => {
        // The audited first encounter has a short log, so force the existing scroll container
        // to overflow and verify that a detail-panel render does not replace it.
        element.style.maxHeight = "96px";
        element.scrollTop = 120;
        return element.scrollTop;
      });
      expect(scrollBefore).toBeGreaterThan(0);
      const choiceTextBefore = await firstChoice.innerText();

      const householdTab = page.getByRole("button", { name: "가구/관계" });
      await pressEnterOn(householdTab, page);
      await expect(page.getByRole("region", { name: "가구/관계" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "생애 기록" })).toBeVisible();
      await expect(firstChoice).toBeVisible();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "전체 기록" })).toBeFocused();
      await page.keyboard.press("2");
      expect(await firstChoice.innerText()).toBe(choiceTextBefore);
      await expect(firstChoice).toHaveClass(/choiceButtonSelected/);
      await expect(page.locator("button[data-choice-idx='1']")).not.toHaveClass(
        /choiceButtonSelected/
      );
      expect(await page.locator("header").innerText()).toBe(dateBefore);
      expect(await logList.evaluate((element) => element.scrollTop)).toBe(scrollBefore);

      await page.keyboard.press("Escape");
      await expect(householdTab).toBeFocused();
      await expect(page.getByRole("region", { name: "가구/관계" })).toHaveCount(0);
      await expect(firstChoice).toBeVisible();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      );
      expect(overflow).toBe(false);
    }
  });
});
