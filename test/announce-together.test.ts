// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { mount, open, play, settle, startChat } from "./sides.ts";

afterEach(() => document.body.replaceChildren());
/** What the live region holds: its lines, or its one text. */
const said = (root: HTMLElement): string[] => {
  const region = root.querySelector<HTMLElement>(".announce")!;
  const lines = [...region.querySelectorAll("p")].map((p) => p.textContent!.trim());
  return lines.length ? lines : [region.textContent!.trim()];
};

describe("what one render says is heard together", () => {
  it("a rematch that starts while the old game is reviewed says the review ended, then the colour and turn", async () => {
    const sides = await startChat();
    const { white, black } = sides;
    await play(sides, "e2e4", "e7e5");
    await white.game.resign();
    await settle(white, black);
    const root = mount(black);
    await black.game.rematch();
    await settle(white, black);
    root.querySelector<HTMLButtonElement>(".nav-prev")!.click();
    expect(said(root)[0]).toMatch(/^Reviewing/);
    await white.game.acceptInvitation();
    await settle(white, black);
    expect(black.game.view().phase).toBe("playing");
    expect(said(root)).toEqual(["Back to the game", "You play white. Your move"]);
  });

  it("a game that opens with the contact's draw offer standing says the colour and turn, then the offer", async () => {
    const sides = await startChat();
    const { white, black } = sides;
    await play(sides, "e2e4", "e7e5");
    await black.game.offerDraw();
    await settle(white, black);
    white.game.stop();
    white.broker.shutdown();
    await settle(black);
    const again = await open(white.broker);
    const root = mount(again);
    await settle(again, black);
    expect(said(root)).toEqual(["You play white. Your move", "Your contact offers a draw"]);
  });
});
