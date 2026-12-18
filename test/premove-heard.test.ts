// @vitest-environment happy-dom
// covers: apps.chess
// A premove as a screen reader hears it. The reader takes the live region's text once the task that changed it ends,
// so a premove played on the contact's move must leave both moves in the region, the contact's first; one dropped as
// illegal on arrival is said, once, with the contact's move.
import { afterEach, describe, expect, it } from "vitest";
import { mount, play, settle, sq, startChat, tick } from "./sides.ts";

afterEach(() => document.body.replaceChildren());

/**
 * What a screen reader hears from the page's polite live region: its lines at the end of each macrotask in which it
 * changed (a stand-in for the accessibility tree, which is updated between tasks).
 */
function listen(root: HTMLElement): { heard: () => string[][]; stop: () => void } {
  const live = root.querySelector<HTMLElement>(".announce")!;
  expect(live.getAttribute("aria-live")).toBe("polite");
  const read = (): string[] => {
    const lines = [...live.querySelectorAll("p")].map((p) => p.textContent!.trim());
    return lines.length ? lines : [live.textContent!.trim()];
  };
  const heard: string[][] = [];
  let changed = false;
  const watch = new MutationObserver(() => (changed = true));
  watch.observe(live, { childList: true, characterData: true, subtree: true });
  let on = true;
  const task = () => {
    if (changed) heard.push(read());
    changed = false;
    if (on) setTimeout(task, 0);
  };
  setTimeout(task, 0);
  return {
    heard: () => heard,
    stop: () => {
      on = false;
      watch.disconnect();
    },
  };
}

describe("a premove, heard", () => {
  it("played on the contact's move: both moves are heard, the contact's first", async () => {
    const { white, black } = await startChat();
    const root = mount(white);
    await play({ white, black }, "e2e4");
    sq(root, "g1").click();
    sq(root, "f3").click();
    expect(sq(root, "f3").getAttribute("aria-label")).toContain("premove");
    const ear = listen(root);
    await tick();
    expect(await black.game.move("e7", "e5")).toBe(true);
    await settle(white, black);
    await tick();
    ear.stop();
    expect(white.game.view().plies).toBe(3);
    expect(ear.heard()).toEqual([["Your contact: pawn to e5", "You: knight to f3"]]);
  });

  it("illegal on arrival: the contact's move, then the cancelled premove, heard once", async () => {
    const { white, black } = await startChat();
    const root = mount(white);
    await play({ white, black }, "e2e4", "e7e5", "g1f3", "b8c6", "f1c4");
    // The queen through its own d2 pawn: a target on an empty board, never legal here.
    sq(root, "d1").click();
    sq(root, "d3").click();
    expect(sq(root, "d3").getAttribute("aria-label")).toContain("premove");
    const ear = listen(root);
    await tick();
    expect(await black.game.move("g8", "f6")).toBe(true);
    await settle(white, black);
    await tick();
    ear.stop();
    expect(white.game.view().plies).toBe(6);
    expect(sq(root, "d3").getAttribute("aria-label")).not.toContain("premove");
    expect(ear.heard()).toEqual([["Your contact: knight to f6", "Premove cancelled: d1 to d3 is not legal now"]]);
    expect(white.notices).toEqual([]);
  });

  it("dropped by a takeback, not illegal: nothing is said about a premove", async () => {
    const { white, black } = await startChat();
    const root = mount(white);
    await play({ white, black }, "e2e4");
    sq(root, "g1").click();
    sq(root, "f3").click();
    const ear = listen(root);
    await white.game.takeback();
    await settle(white, black);
    await black.game.answerTakeback(true);
    await settle(white, black);
    await tick();
    ear.stop();
    expect(ear.heard().flat().join(" | ")).not.toMatch(/premove/i);
  });
});
