/**
 * Waits until the page is quiet, without a fixed time (AJA-4775).
 *
 * Three conditions are awaited: no network request is in flight, the fonts are loaded and
 * every finite animation has finished. Measure layout, colour and text size after this.
 * An infinitely looping animation's `finished` promise never settles, so only finite ones are awaited.
 */
import type { Page } from '@playwright/test';

export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime))
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
}
