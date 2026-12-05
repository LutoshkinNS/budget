import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PendingRegion } from "../pending-region";

const LABELS = {
  DRAFT: "Комментарий к расходу",
  FIRST: "Первая форма",
  SECOND: "Вторая форма",
  SAVE: "Сохранение расхода",
} as const;
const DRAFT_VALUE = "Кофе после прогулки";
const INERT_SELECTOR = "[inert]";
const BUSY_ATTRIBUTE = "aria-busy";

afterEach(cleanup);

describe("PendingRegion", () => {
  it("keeps the mounted draft through pending and an unsuccessful attempt", () => {
    const form = (
      <label>
        {LABELS.DRAFT}
        <input aria-label={LABELS.DRAFT} defaultValue="" />
      </label>
    );
    const { rerender } = render(
      <PendingRegion pending={false} label={LABELS.SAVE}>
        {form}
      </PendingRegion>,
    );
    const draft = screen.getByRole("textbox", { name: LABELS.DRAFT });
    fireEvent.change(draft, { target: { value: DRAFT_VALUE } });

    rerender(
      <PendingRegion pending label={LABELS.SAVE}>
        {form}
      </PendingRegion>,
    );

    expect(screen.getByLabelText(LABELS.DRAFT)).toBe(draft);
    expect(draft).toHaveProperty("value", DRAFT_VALUE);
    expect(draft.closest(INERT_SELECTOR)).not.toBeNull();
    expect(draft.closest(`[${BUSY_ATTRIBUTE}]`)?.getAttribute(BUSY_ATTRIBUTE)).toBe(
      "true",
    );
    expect(screen.getByRole("status").closest(INERT_SELECTOR)).toBeNull();

    rerender(
      <PendingRegion pending={false} label={LABELS.SAVE}>
        {form}
      </PendingRegion>,
    );

    expect(screen.getByRole("textbox", { name: LABELS.DRAFT })).toBe(draft);
    expect(draft).toHaveProperty("value", DRAFT_VALUE);
    expect(draft.closest(INERT_SELECTOR)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("blocks each region independently while another region can be used", () => {
    const renderForms = (firstPending: boolean, secondPending: boolean) => (
      <>
        <PendingRegion pending={firstPending} label={LABELS.FIRST}>
          <input aria-label={LABELS.FIRST} />
        </PendingRegion>
        <PendingRegion pending={secondPending} label={LABELS.SECOND}>
          <input aria-label={LABELS.SECOND} />
        </PendingRegion>
      </>
    );
    const { rerender } = render(renderForms(true, false));
    const first = screen.getByLabelText(LABELS.FIRST, { selector: "input" });
    const second = screen.getByRole("textbox", { name: LABELS.SECOND });

    expect(first.closest(INERT_SELECTOR)).not.toBeNull();
    expect(second.closest(INERT_SELECTOR)).toBeNull();
    fireEvent.change(second, { target: { value: DRAFT_VALUE } });
    expect(second).toHaveProperty("value", DRAFT_VALUE);

    rerender(renderForms(true, true));
    expect(screen.getAllByRole("status")).toHaveLength(2);
    expect(second.closest(INERT_SELECTOR)).not.toBeNull();

    rerender(renderForms(false, true));
    expect(first.closest(INERT_SELECTOR)).toBeNull();
    expect(second.closest(INERT_SELECTOR)).not.toBeNull();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("does not transfer a departed region pending state to its replacement", () => {
    const { rerender } = render(
      <PendingRegion key={LABELS.FIRST} pending label={LABELS.FIRST}>
        <input aria-label={LABELS.FIRST} defaultValue={DRAFT_VALUE} />
      </PendingRegion>,
    );

    rerender(
      <PendingRegion key={LABELS.SECOND} pending={false} label={LABELS.SECOND}>
        <input aria-label={LABELS.SECOND} defaultValue="" />
      </PendingRegion>,
    );

    expect(screen.queryByLabelText(LABELS.FIRST)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    const replacement = screen.getByRole("textbox", { name: LABELS.SECOND });
    expect(replacement).toHaveProperty("value", "");
    expect(replacement.closest(INERT_SELECTOR)).toBeNull();
  });
});
