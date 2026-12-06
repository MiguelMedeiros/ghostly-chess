// @vitest-environment happy-dom
// covers: apps.chess
// The game-over card goes away under focus (Rematch, New game, or the contact's invitation taking its place): focus
// goes to what the board shows next, never to the page, where a keyboard or screen reader user would start over.
import { afterEach, describe, expect, it } from "vitest";
import { mount, play, settle, startAlone, startChat } from "./sides.ts";

afterEach(() => {
  for (const root of document.body.children) root.remove();
  document.body.replaceChildren();
});

/** Where focus is, as the browser would say: a focused element inside a hidden card is no longer focused. */
function focusedNow(): Element | null {
  const focused = document.activeElement;
  return !focused || focused === document.body || focused.closest("[hidden]") ? null : focused;
}

describe("the game-over card leaves focus on the page", () => {
  it("after Rematch: focus goes to the board", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const w = mount(sides.white);
    await sides.white.game.resign();
    await settle(sides.white, sides.black);
    const rematch = w.querySelector<HTMLButtonElement>(".over .over-rematch")!;
    rematch.focus();
    rematch.click();
    await settle(sides.white, sides.black);
    expect(w.querySelector<HTMLElement>(".over")!.hidden).toBe(true);
    expect(focusedNow()).toBe(w.querySelector('.board [tabindex="0"]'));
  });

  it("when the contact's rematch takes the card's place: focus goes to the invitation's Accept", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const b = mount(sides.black);
    // Black is on its board when white resigns: the card takes focus as it shows (its heading).
    b.querySelector<HTMLElement>('.board [tabindex="0"]')!.focus();
    await sides.white.game.resign();
    await settle(sides.white, sides.black);
    expect(document.activeElement).toBe(b.querySelector(".over-head"));
    await sides.white.game.rematch();
    await settle(sides.white, sides.black);
    expect(b.querySelector<HTMLElement>(".over")!.hidden).toBe(true);
    expect(focusedNow()).toBe(b.querySelector(".invitation .accept-invite"));
  });

  it("after New game in a chat: focus goes to the new-game panel", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const w = mount(sides.white);
    await sides.white.game.resign();
    await settle(sides.white, sides.black);
    const newGame = w.querySelector<HTMLButtonElement>(".over .over-new")!;
    newGame.focus();
    newGame.click();
    await settle(sides.white, sides.black);
    const setup = w.querySelector<HTMLElement>(".setup")!;
    expect(setup.hidden).toBe(false);
    expect(focusedNow()).toBe(setup.querySelector("button:not([disabled])"));
  });

  it("after New game alone: focus goes to the board", async () => {
    const solo = await startAlone();
    const root = mount(solo);
    await play({ white: solo }, "f2f3", "e7e5", "g2g4", "d8h4");
    expect(root.querySelector<HTMLElement>(".over")!.hidden).toBe(false);
    const newGame = root.querySelector<HTMLButtonElement>(".over .over-new")!;
    newGame.focus();
    newGame.click();
    await settle(solo);
    expect(root.querySelector<HTMLElement>(".over")!.hidden).toBe(true);
    expect(focusedNow()).toBe(root.querySelector('.board [tabindex="0"]'));
  });
});
