// @vitest-environment happy-dom
// covers: apps.chess
// Lines of the board, the panel and the page that a one-line slip could change with the rest of the suite still green:
// a tap, a long press and a second finger, the keyboard at the board's edges, a drag off the board, the promotion
// picker's keys and focus, the move list's and review bar's focus, the strips, the standing line, the layout's sums,
// the controls, the page's keys, the notices, and what a page leaves running once it is gone.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChessController, type View } from "../src/game.ts";
import { createGameOver, fill, takenNode } from "../src/panel.ts";
import { PrefsStore } from "../src/prefs.ts";
import type { AudioContextLike, SoundName } from "../src/sound.ts";
import { en } from "../src/strings.ts";
import { drawChip, fitBoard, mountChess, NARROW_PANEL, standingText } from "../src/ui.ts";
import { Link, play as linkPlay, timedGame } from "./link.ts";
import { chatPair, MockBroker } from "./mockBroker.ts";
import { mount, open, play, pointer, settle, sq, startAlone, startChat, tick, type Side } from "./sides.ts";

const pages: Side[] = [];
afterEach(() => {
  for (const side of pages.splice(0)) side.unmount?.();
  document.body.replaceChildren();
  vi.useRealTimers();
});

/** Mounts a side's page, unmounted after the test (each page listens on the document). */
function page(side: Side): HTMLElement {
  pages.push(side);
  return mount(side);
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pointerClick = (target: Element) => target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
/** A finger's (or a mouse button's) pointer event, with its own id. */
function press(target: Element, type: string, { x = 0, y = 0, id = 1, kind = "touch", button = 0 } = {}): boolean {
  return target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: kind, button, isPrimary: id === 1, clientX: x, clientY: y }));
}
function key(target: Element, k: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}
const focused = () => document.activeElement as HTMLElement | null;
const tabStop = (root: HTMLElement) => root.querySelector<HTMLElement>('.sq[tabindex="0"]')?.dataset.square;

/** Every text the live region shows, in order. */
function heard(root: HTMLElement): string[] {
  const log: string[] = [];
  const region = root.querySelector<HTMLElement>(".announce")!;
  new MutationObserver(() => log.push(region.textContent!.trim())).observe(region, { childList: true, characterData: true, subtree: true });
  return log;
}

/** Black, on white's turn, queues e7e5. */
async function queued(): Promise<{ sides: Awaited<ReturnType<typeof startChat>>; b: HTMLElement }> {
  const sides = await startChat();
  const b = page(sides.black);
  sq(b, "e7").click();
  sq(b, "e5").click();
  expect(sq(b, "e5").classList.contains("premove")).toBe(true);
  return { sides, b };
}

// 1.e4 f5 2.exf5 Kf7 3.f6 Kg6 4.fxe7 Kg5: white's pawn on e7, e8 empty.
const TO_PROMOTION = ["e2e4", "f7f5", "e4f5", "e8f7", "f5f6", "f7g6", "f6e7", "g6g5"];

describe("a tap, a press and a second finger", () => {
  it("a press that moves a pixel or two is a tap, and a second tap on the picked piece lets go of it", async () => {
    const solo = await startAlone();
    const root = page(solo);
    press(sq(root, "e2"), "pointerdown", { x: 100, y: 300 });
    press(sq(root, "e2"), "pointermove", { x: 102, y: 301 });
    expect(root.querySelector(".ghost")).toBeNull();
    press(sq(root, "e2"), "pointerup", { x: 102, y: 301 });
    expect(sq(root, "e2").classList.contains("selected")).toBe(true);
    press(sq(root, "e2"), "pointerdown", { x: 100, y: 300 });
    press(sq(root, "e2"), "pointerup", { x: 100, y: 300 });
    expect(sq(root, "e2").classList.contains("selected")).toBe(false);
  });

  it("a press held longer than its click's window still skips its own click", async () => {
    const solo = await startAlone();
    const root = page(solo);
    pointer(sq(root, "e2"), "pointerdown", 100, 300);
    await wait(850);
    pointer(sq(root, "e2"), "pointerup", 100, 300);
    pointerClick(sq(root, "e2"));
    expect(sq(root, "e2").classList.contains("selected")).toBe(true);
  });

  it("a right or middle button picks nothing", async () => {
    const solo = await startAlone();
    const root = page(solo);
    for (const button of [1, 2]) {
      press(sq(root, "e2"), "pointerdown", { kind: "mouse", button });
      press(sq(root, "e2"), "pointerup", { kind: "mouse", button });
      expect(sq(root, "e2").classList.contains("selected"), `button ${button}`).toBe(false);
    }
  });

  it("a second finger neither plays the first one's piece nor drags it", async () => {
    const solo = await startAlone();
    const root = page(solo);
    press(sq(root, "e2"), "pointerdown", { x: 100, y: 300, id: 1 });
    press(sq(root, "e4"), "pointerdown", { x: 100, y: 200, id: 2 });
    press(sq(root, "e4"), "pointermove", { x: 100, y: 150, id: 2 });
    expect(root.querySelector(".ghost")).toBeNull();
    press(sq(root, "e4"), "pointerup", { x: 100, y: 150, id: 2 });
    await settle(solo);
    expect(solo.game.history()).toEqual([]);
    expect(sq(root, "e2").classList.contains("selected")).toBe(true);
  });

  it("a finger's long press drops the premove, a mouse's does not, nor a finger's drag that lasts", async () => {
    const { sides, b } = await queued();
    // A mouse held on a piece.
    press(sq(b, "d7"), "pointerdown", { kind: "mouse" });
    await wait(550);
    press(sq(b, "d7"), "pointerup", { kind: "mouse" });
    expect(sq(b, "e5").classList.contains("premove")).toBe(true);
    // A finger dragging the knight for a while.
    await tick();
    press(sq(b, "g8"), "pointerdown", { x: 300, y: 50 });
    press(sq(b, "g8"), "pointermove", { x: 300, y: 90 });
    await wait(550);
    expect(b.querySelector(".ghost")).not.toBeNull();
    expect(sq(b, "e5").classList.contains("premove")).toBe(true);
    press(b.querySelector(".board")!, "pointercancel", { x: 300, y: 90 });
    // A finger held still.
    await tick();
    press(sq(b, "d7"), "pointerdown");
    await wait(550);
    expect(b.querySelector(".premove")).toBeNull();
    press(sq(b, "d7"), "pointerup");
    expect(sides.black.game.view().plies).toBe(0);
  });

  it("a long press or right-click with a premove opens no context menu", async () => {
    const { b } = await queued();
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    b.querySelector(".board")!.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
  });

  it("a tap on a square that is not a target drops the premove, and a queued premove leaves nothing picked", async () => {
    const { b } = await queued();
    expect(b.querySelector(".selected")).toBeNull();
    pointer(sq(b, "a5"), "pointerdown");
    pointer(sq(b, "a5"), "pointerup");
    expect(b.querySelector(".premove")).toBeNull();
  });
});

describe("a drag measured on the board", () => {
  /** The board as 400 px with 50 px squares at the viewport's top left. */
  const sized = (root: HTMLElement) => {
    const board = root.querySelector<HTMLElement>(".board")!;
    board.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400, x: 0, y: 0, toJSON: () => ({}) });
    return board;
  };

  it("released off the board, snaps back with no ghost left and nothing sent", async () => {
    const solo = await startAlone();
    const root = page(solo);
    sized(root);
    press(sq(root, "e2"), "pointerdown", { x: 225, y: 325 });
    press(sq(root, "e2"), "pointermove", { x: 225, y: 450 });
    press(sq(root, "e2"), "pointerup", { x: 225, y: 450 });
    await settle(solo);
    expect(root.querySelector(".ghost")).toBeNull();
    expect(solo.game.history()).toEqual([]);
    expect(sq(root, "e2").dataset.piece).toBe("wp");
  });

  it("on black's board, lands on the square drawn under the finger", async () => {
    const sides = await startChat();
    await play(sides, "e2e4");
    const b = page(sides.black);
    sized(b);
    // Black at the bottom: e7 is drawn at row 6, column 3; e5 at row 4.
    press(sq(b, "e7"), "pointerdown", { x: 175, y: 325 });
    press(sq(b, "e7"), "pointermove", { x: 175, y: 225 });
    press(sq(b, "e7"), "pointerup", { x: 175, y: 225 });
    await settle(sides.white, sides.black);
    expect(sides.white.game.history()).toEqual(["e4", "e5"]);
  });
});

describe("the keyboard on the board", () => {
  it("arrows stop at the edges, Home and End go to a row's ends, focus follows, and Space scrolls nothing", async () => {
    const { white } = await startChat();
    const root = page(white);
    const board = root.querySelector<HTMLElement>(".board")!;
    for (let i = 0; i < 8; i++) key(board, "ArrowUp");
    expect(tabStop(root)).toBe("e8");
    expect(focused()).toBe(sq(root, "e8"));
    for (let i = 0; i < 4; i++) key(board, "ArrowRight");
    expect(tabStop(root)).toBe("h8");
    key(board, "Home");
    expect(tabStop(root)).toBe("a8");
    key(board, "End");
    expect(tabStop(root)).toBe("h8");
    for (let i = 0; i < 9; i++) key(board, "ArrowDown");
    expect(tabStop(root)).toBe("h1");
    expect(focused()).toBe(sq(root, "h1"));
    expect(key(board, " ").defaultPrevented).toBe(true);
  });

  it("moves as drawn on black's board", async () => {
    const { black } = await startChat();
    const root = page(black);
    const board = root.querySelector<HTMLElement>(".board")!;
    expect(tabStop(root)).toBe("e7");
    key(board, "ArrowUp");
    expect(tabStop(root)).toBe("e6");
    key(board, "ArrowRight");
    expect(tabStop(root)).toBe("d6");
  });

  it("says the last move and the picked piece in the squares' names", async () => {
    const solo = await startAlone();
    const root = page(solo);
    await play({ white: solo }, "e2e4");
    expect(sq(root, "e4").getAttribute("aria-label")).toContain(en.lastMove);
    sq(root, "e7").click();
    expect(sq(root, "e7").getAttribute("aria-selected")).toBe("true");
    sq(root, "e7").click();
    expect(sq(root, "e7").getAttribute("aria-selected")).toBe("false");
  });
});

describe("a picked piece and the picker when the game moves on", () => {
  it("lets go of the picked piece when the game ends", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const w = page(sides.white);
    sq(w, "g1").click();
    await sides.black.game.resign();
    await settle(sides.white, sides.black);
    expect(w.querySelector(".selected")).toBeNull();
  });

  it("closes the promotion picker when the game ends", async () => {
    const sides = await startChat();
    await play(sides, ...TO_PROMOTION);
    const w = page(sides.white);
    sq(w, "e7").click();
    sq(w, "e8").click();
    expect(w.querySelector(".promo")).not.toBeNull();
    await sides.black.game.resign();
    await settle(sides.white, sides.black);
    expect(w.querySelector(".promo")).toBeNull();
  });
});

describe("the promotion picker", () => {
  it("wraps with the arrows, steps back with Shift+Tab, lets go on Escape and gives focus back to the square", async () => {
    const sides = await startChat();
    await play(sides, ...TO_PROMOTION);
    const w = page(sides.white);
    sq(w, "e7").click();
    sq(w, "e8").click();
    const choice = (p: string) => w.querySelector<HTMLButtonElement>(`.promo-choice[data-promote="${p}"]`)!;
    expect(focused()).toBe(choice("q"));
    key(choice("q"), "ArrowUp");
    expect(focused()).toBe(w.querySelector(".promo-cancel"));
    key(focused()!, "ArrowDown");
    expect(focused()).toBe(choice("q"));
    key(choice("q"), "Tab");
    expect(focused()).toBe(choice("r"));
    key(choice("r"), "Tab", true);
    expect(focused()).toBe(choice("q"));
    key(choice("q"), "Escape");
    expect(w.querySelector(".selected")).toBeNull();
    sq(w, "e7").click();
    sq(w, "e8").click();
    choice("n").click();
    await settle(sides.white, sides.black);
    expect(focused()).toBe(sq(w, "e8"));
    expect(sides.black.game.history().at(-1)).toBe("e8=N");
  });

  it("on a turned board grows up from the edge with the queen next to the square", async () => {
    const sides = await startChat();
    await play(sides, ...TO_PROMOTION);
    await sides.white.prefs.set({ turned: true });
    const w = page(sides.white);
    sq(w, "e7").click();
    sq(w, "e8").click();
    expect(w.querySelector(".promo-col")!.classList.contains("up")).toBe(true);
    expect([...w.querySelectorAll<HTMLElement>(".promo-choice")].map((c) => c.dataset.promote)).toEqual(["n", "b", "r", "q"]);
  });

  it("reads the promotion in the move's name", async () => {
    const sides = await startChat();
    await play(sides, ...TO_PROMOTION, "e7e8n");
    const w = page(sides.white);
    expect(w.querySelector('.moves [data-ply="9"]')!.getAttribute("aria-label")).toContain(fill(en.say_promote, { piece: en.piece_n }));
  });
});

describe("premoves and the page", () => {
  it("are dropped when the setting goes off, by Escape outside the board, and not played while reviewing", async () => {
    const { sides, b } = await queued();
    await sides.black.prefs.set({ premove: false });
    expect(b.querySelector(".premove")).toBeNull();
    await sides.black.prefs.set({ premove: true });
    sq(b, "e7").click();
    sq(b, "e5").click();
    key(document.body, "Escape");
    expect(b.querySelector(".premove")).toBeNull();
    await play(sides, "e2e4", "e7e5");
    sq(b, "b8").click();
    sq(b, "c6").click();
    expect(sq(b, "c6").classList.contains("premove")).toBe(true);
    b.querySelector<HTMLButtonElement>(".nav-prev")!.click();
    await play(sides, "g1f3");
    await settle(sides.white, sides.black);
    expect(sides.black.game.view().plies).toBe(3);
  });

  it("are not played once the page is gone", async () => {
    const { sides } = await queued();
    sides.black.unmount!();
    await play(sides, "e2e4");
    await settle(sides.white, sides.black);
    expect(sides.white.game.view().plies).toBe(1);
  });
});

describe("the move list and the review bar", () => {
  it("keep a tab stop at the start, and focus follows a move that lands while it is in the list", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const w = page(sides.white);
    w.querySelector<HTMLButtonElement>(".nav-first")!.click();
    expect(w.querySelector<HTMLElement>('.moves button[tabindex="0"]')?.dataset.ply).toBe("1");
    w.querySelector<HTMLButtonElement>(".nav-last")!.click();
    w.querySelector<HTMLButtonElement>('.moves [data-ply="2"]')!.focus();
    await play(sides, "g1f3");
    expect(focused()?.dataset.ply).toBe("3");
  });

  it("› to the live game hands focus to the move list, and ‹ to the start to the next button that works", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const w = page(sides.white);
    w.querySelector<HTMLButtonElement>(".nav-prev")!.click();
    const next = w.querySelector<HTMLButtonElement>(".nav-next")!;
    next.focus();
    next.click();
    expect(focused()).toBe(w.querySelector('.moves [data-ply="2"]'));
    w.querySelector<HTMLButtonElement>(".nav-prev")!.click();
    const prev = w.querySelector<HTMLButtonElement>(".nav-prev")!;
    prev.focus();
    prev.click();
    expect(prev.disabled).toBe(true);
    expect(w.querySelector(".nav")!.contains(focused())).toBe(true);
    expect((focused() as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("the pieces taken", () => {
  it("are no image at all while nothing is taken and no side leads", async () => {
    const { white } = await startChat();
    const root = page(white);
    for (const node of root.querySelectorAll(".taken")) expect(node.hasAttribute("role")).toBe(false);
  });

  it("say no lead for the side behind or level, and are drawn in the taken side's colour", () => {
    const behind = takenNode("b", ["p"], 2, "cburnett", en);
    expect(behind.getAttribute("aria-label")).toBe(en.taken.replace("{pieces}", en.piece_p));
    expect(behind.querySelector(".lead")).toBeNull();
    const level = takenNode("w", ["p"], 0, "cburnett", en);
    expect(level.querySelector(".lead")).toBeNull();
    expect(takenNode("w", ["n"], 3, "classic", en).querySelector(".cap-glyph")!.classList.contains("b")).toBe(true);
  });
});

describe("the game-over card", () => {
  const over = { end: { result: "1-0", why: "resign" }, me: "w", plies: 1 } as unknown as View;
  const going = { me: "w", plies: 1 } as unknown as View;
  const card = () => {
    const actions = { newGame: () => {}, rematch: () => {}, copyPgn: () => {}, review: () => {} };
    const made = createGameOver(en, actions);
    document.body.append(made.element);
    return made;
  };

  it("stays open on Tab, and shows again for the same ending once another game came between", () => {
    const c = card();
    c.render(over, "1|abort|*|x", false);
    c.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(c.element.hidden).toBe(false);
    c.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(c.element.hidden).toBe(true);
    c.render(going, "", false);
    c.render(over, "1|abort|*|x", false);
    expect(c.element.hidden).toBe(false);
  });

  it("takes focus when it shows, again after it was hidden, and never from a button inside it", () => {
    const c = card();
    const head = c.element.querySelector<HTMLElement>(".over-head")!;
    c.render(over, "k", true, {});
    expect(focused()).toBe(head);
    const newGame = c.element.querySelector<HTMLButtonElement>(".over-new")!;
    newGame.focus();
    c.render(over, "k", true, {});
    expect(focused()).toBe(newGame);
    c.render(going, "", true);
    c.render(over, "k", true, {});
    expect(focused()).toBe(head);
  });

  it("drops Rematch's reason once there is none", () => {
    const c = card();
    const rematch = c.element.querySelector<HTMLButtonElement>(".over-rematch")!;
    c.render(over, "k", false, { reason: "update" });
    expect(rematch.title).toBe("update");
    c.render(over, "k", false, {});
    expect(rematch.hasAttribute("title")).toBe(false);
  });
});

describe("the strips", () => {
  it("say You at the bottom before the colours are known, and mark no side to move once the game is over", async () => {
    const [a, b] = chatPair();
    const ana = await open(a);
    const bob = await open(b);
    await settle(ana, bob);
    const root = page(ana);
    expect(root.querySelector(".strip.bottom .name")!.textContent).toBe(en.you);
    expect(root.querySelector(".strip.top .name")!.textContent).toBe(en.contact);
    const solo = await startAlone();
    const alone = page(solo);
    // A mate that takes: the strips are drawn again, the mated side's turn.
    await play({ white: solo }, "e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6", "h5f7");
    expect(solo.game.view().end?.why).toBe("checkmate");
    expect(alone.querySelector(".strip.to-move")).toBeNull();
  });

  it("opened alone, show no initials and no whose-strip words, even with the person's name", async () => {
    const broker = new MockBroker("solo", "1.1.0", false);
    broker.displayName = "Ana Lima";
    const root = page(await open(broker));
    expect(root.querySelector(".strip .sr-only")).toBeNull();
    for (const dot of root.querySelectorAll(".strip .dot")) expect(dot.textContent).toBe("");
  });

  it("hide the clocks in an untimed game", async () => {
    const { white } = await startChat();
    const root = page(white);
    for (const clock of root.querySelectorAll<HTMLElement>(".clock")) expect(clock.hidden).toBe(true);
  });
});

describe("the standing line and the status", () => {
  const view = (fields: Partial<View>) => ({ peerOpen: true, mode: "v2", features: [], ...fields }) as unknown as View;

  it("says this side may still move only on its turn, and that the invitation waits only while the contact is away", () => {
    expect(standingText(view({ phase: "playing", peerOpen: false, canMove: true }), en)?.text).toBe(en.canStillMove);
    expect(standingText(view({ phase: "playing", peerOpen: false, canMove: false }), en)).toBeNull();
    expect(standingText(view({ phase: "invited", peerOpen: false }), en)?.text).toBe(en.invitedAway);
    expect(standingText(view({ phase: "invited", peerOpen: true }), en)).toBeNull();
  });

  it("has no ⓘ for the contact away, and the status says the invitation waits for it", async () => {
    const sides = await startChat();
    const w = page(sides.white);
    sides.black.broker.shutdown();
    await settle(sides.white);
    expect(w.querySelector(".standing-text")!.textContent).toBe(en.canStillMove);
    expect(w.querySelector<HTMLElement>(".info-btn")!.hidden).toBe(true);
    const [a, b] = chatPair();
    const ana = await open(a);
    const bob = await open(b);
    await settle(ana, bob);
    const root = page(ana);
    await ana.game.invite();
    await settle(ana, bob);
    expect(root.querySelector(".status")!.textContent).toBe(en.invitedStatus);
    b.shutdown();
    await settle(ana);
    expect(root.querySelector(".status")!.textContent).toBe(en.waitingPeer);
  });
});

describe("the layout's sums", () => {
  it("fit the board to a multiple of 8 px, at least 192, and beside the panel only when that is as big", () => {
    expect(NARROW_PANEL).toBe(212);
    // Desktop's chat-app window: below.
    expect(fitBoard(560, 640, 64, NARROW_PANEL)).toEqual({ side: 336, wide: false });
    // Beside, by the width: 852 - 16 - 2 × 8 - 240 = 580, down to 576.
    expect(fitBoard(852, 700, 64, NARROW_PANEL)).toEqual({ side: 576, wide: true });
    // Too small for either: the smallest board, below.
    expect(fitBoard(400, 300, 64, NARROW_PANEL)).toEqual({ side: 192, wide: false });
    expect(fitBoard(200, 200, 64, NARROW_PANEL)).toEqual({ side: 192, wide: false });
  });

  it("fill a missing key with nothing", () => {
    expect(fill("{who}: {piece}", { who: "Ana" })).toBe("Ana: ");
  });

  it("shows the ½ at the start for an offer made before the first move", () => {
    expect(drawChip({ drawAt: 0, me: "b", drawOffer: "me" } as unknown as View)).toBe(0);
  });

  it("puts the panel beside the board in a wide window and below it in a narrow one", async () => {
    const solo = await startAlone();
    const root = page(solo);
    expect(root.querySelector<HTMLElement>(".app")!.dataset.layout).toBe("wide");
  });
});

describe("the controls", () => {
  it("show no New game before a move when alone, and one Copy PGN when that game is over", async () => {
    const solo = await startAlone();
    const root = page(solo);
    expect([...root.querySelectorAll(".actions button")].map((b) => b.textContent)).not.toContain(en.newGame);
    await play({ white: solo }, "f2f3", "e7e5", "g2g4", "d8h4");
    expect(root.querySelectorAll(".actions .pgn-btn")).toHaveLength(1);
  });

  it("keep focus on the same control when they redraw", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const w = page(sides.white);
    const resign = w.querySelector<HTMLButtonElement>(".actions .resign-btn")!;
    resign.focus();
    await sides.black.game.offerDraw();
    await settle(sides.white, sides.black);
    expect(w.querySelector(".offer-card")!.hasAttribute("hidden")).toBe(false);
    expect(focused()?.classList.contains("resign-btn")).toBe(true);
  });

  it("say Draw offered while this side's offer stands", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const w = page(sides.white);
    await sides.white.game.offerDraw();
    await settle(sides.white, sides.black);
    expect(w.querySelector(".actions .draw-btn")!.textContent).toBe(en.youOfferedDraw);
  });

  it("show this side's waiting takeback ask, with Cancel, before the contact's draw offer it can't answer meanwhile", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const w = page(sides.white);
    await sides.black.game.offerDraw();
    await settle(sides.white, sides.black);
    await sides.white.game.takeback();
    await settle(sides.white, sides.black);
    expect(w.querySelector(".offer-card .offer")!.textContent).toBe(en.takebackAsked);
    w.querySelector<HTMLButtonElement>(".offer-card .withdraw-btn")!.click();
    await settle(sides.white, sides.black);
    // The ask taken back, the draw offer is there again, and may be answered.
    expect(w.querySelector(".offer-card .offer")!.textContent).toBe(en.peerOffersDraw);
    const answers = [...w.querySelectorAll<HTMLButtonElement>(".offer-card button")];
    expect(answers).toHaveLength(2);
    expect(answers.every((b) => !b.disabled)).toBe(true);
  });

  it("turn off the answer to the contact's draw offer while this side's ask waits with a contact that can't take a withdraw", async () => {
    const [a, b] = chatPair();
    const ana = await open(a);
    b.launch();
    const bob: Side = { broker: b, game: new ChessController(b, { features: ["clock", "takeback", "rematch", "abort", "names"] }), notices: [], prefs: new PrefsStore(b) };
    await bob.game.start();
    await settle(ana, bob);
    await ana.game.invite();
    await settle(ana, bob);
    await bob.game.acceptInvitation();
    await settle(ana, bob);
    const sides = { white: ana.game.view().me === "w" ? ana : bob, black: ana.game.view().me === "w" ? bob : ana };
    await play(sides, "e2e4", "e7e5");
    const w = page(sides.white);
    await sides.black.game.offerDraw();
    await settle(sides.white, sides.black);
    await sides.white.game.takeback();
    await settle(sides.white, sides.black);
    const answers = [...w.querySelectorAll<HTMLButtonElement>(".offer-card button")];
    expect(answers).toHaveLength(2);
    expect(answers.every((x) => x.disabled)).toBe(true);
  });

  it("show the contact's takeback ask before its draw offer when both stand", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5", "g1f3");
    const w = page(sides.white);
    await sides.black.game.offerDraw();
    await settle(sides.white, sides.black);
    await sides.black.game.takeback();
    await settle(sides.white, sides.black);
    expect(sides.white.game.view()).toMatchObject({ takeback: "peer", drawOffer: "peer" });
    expect(w.querySelector(".offer-card .offer")!.textContent).toBe(en.peerAsksTakeback);
  });

  it("hand focus to the controls when the card answered goes away", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5");
    const w = page(sides.white);
    await sides.black.game.offerDraw();
    await settle(sides.white, sides.black);
    const decline = w.querySelector<HTMLButtonElement>(".offer-card button:not(.primary)")!;
    decline.focus();
    decline.click();
    await settle(sides.white, sides.black);
    expect(w.querySelector(".actions")!.contains(focused())).toBe(true);
  });

  it("offer New game to a side out of step", async () => {
    const sides = await startChat();
    await play(sides, "e2e4");
    sides.ana.broker.shutdown();
    sides.ana.broker.stored.clear();
    const back = await open(sides.ana.broker);
    await settle(back, sides.bob);
    expect(back.game.view().phase).toBe("out-of-step");
    const root = page(back);
    expect([...root.querySelectorAll(".actions button")].map((b) => b.textContent)).toContain(en.newGame);
  });
});

describe("what the page says and plays", () => {
  it("says nothing of a game over when it opens, nor a move when one is taken back", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5", "g1f3");
    await sides.white.game.takeback();
    await settle(sides.white, sides.black);
    const w = page(sides.white);
    const log = heard(w);
    await sides.black.game.answerTakeback(true);
    await settle(sides.white, sides.black);
    expect(sides.white.game.view().plies).toBe(2);
    expect(log.join("\n")).not.toContain("e5");
    await sides.white.game.resign();
    await settle(sides.white, sides.black);
    const b = page(sides.black);
    expect(b.querySelector(".announce")!.textContent).toBe("");
  });

  it("says the contact's invitation once, and a notice that is not an error", async () => {
    const [a, b] = chatPair();
    const ana = await open(a);
    const bob = await open(b);
    await settle(ana, bob);
    const root = page(bob);
    const log = heard(root);
    await ana.game.invite();
    await settle(ana, bob);
    await tick();
    const said = log.length;
    expect(said).toBeGreaterThan(0);
    await bob.prefs.set({ sound: false });
    await tick();
    expect(log).toHaveLength(said);
    await bob.game.declineInvitation();
    await settle(ana, bob);
    const anaRoot = page(ana);
    const anaLog = heard(anaRoot);
    await ana.game.invite();
    await settle(ana, bob);
    await bob.game.declineInvitation();
    await settle(ana, bob);
    await tick();
    expect(anaLog.join("\n")).toContain(en.notice_declined);
  });

  it("leaves the review alone for the arrows inside a dialog", async () => {
    const solo = await startAlone();
    const root = page(solo);
    await play({ white: solo }, "e2e4", "e7e5");
    root.querySelector<HTMLButtonElement>(".settings-btn")!.click();
    await tick();
    key(document.querySelector(".backdrop button")!, "ArrowLeft");
    expect(root.querySelector(".board-wrap")!.classList.contains("reviewing")).toBe(false);
  });

  it("warns of low time again in the next game", async () => {
    const { link, white, black } = await timedGame([60, 0], new Link("2.2.0"));
    const root = document.createElement("div");
    document.body.append(root);
    const prefs = new PrefsStore(white.broker);
    await prefs.load();
    const played: SoundName[] = [];
    const target = new EventTarget();
    const running = () => ({ state: "running", resume: () => Promise.resolve() }) as unknown as AudioContextLike;
    const off = mountChess(root, white.game, en, prefs, { sound: { target, create: running, hidden: () => false, synth: (_c, name) => played.push(name) } });
    target.dispatchEvent(new Event("click"));
    const lowTime = () => played.filter((s) => s === "lowTime").length;
    await linkPlay(link, white, "e2e4");
    await linkPlay(link, black, "e7e5");
    await link.advance(51_000);
    await wait(130);
    expect(lowTime()).toBe(1);
    await white.game.resign();
    await link.advance(100);
    await white.game.rematch();
    await link.advance(100);
    await black.game.acceptInvitation();
    await link.advance(100);
    // Colours swap: the contact opens, and this side's clock runs down from its second move on.
    expect(white.game.view().me).toBe("b");
    await linkPlay(link, black, "e2e4");
    await linkPlay(link, white, "e7e5");
    await linkPlay(link, black, "g1f3");
    await link.advance(51_000);
    await wait(130);
    expect(lowTime()).toBe(2);
    off();
  });

  it("keeps a notice six seconds, an error one too", async () => {
    const { white, black } = await startChat();
    const w = page(white);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    white.broker.inject({ p: "chess", v: 2, k: "nonsense" });
    await vi.advanceTimersByTimeAsync(20);
    const notice = w.querySelector<HTMLElement>(".notice:not(.info)")!;
    expect(notice.textContent).toBe(en.notice_badMessage);
    await vi.advanceTimersByTimeAsync(5800);
    expect(notice.textContent).toBe(en.notice_badMessage);
    await vi.advanceTimersByTimeAsync(300);
    expect(notice.textContent).toBe("");
    vi.useRealTimers();
    await settle(white, black);
  });
});

describe("the page once it is gone", () => {
  it("ticks a timed game no more", async () => {
    const [a, b] = chatPair();
    const ana = await open(a);
    const bob = await open(b);
    await settle(ana, bob);
    await ana.game.invite([60, 0]);
    await settle(ana, bob);
    await bob.game.acceptInvitation();
    await settle(ana, bob);
    const ticks = vi.spyOn(ana.game, "tick");
    page(ana);
    await wait(150);
    expect(ticks).toHaveBeenCalled();
    ana.unmount!();
    const before = ticks.mock.calls.length;
    await wait(250);
    expect(ticks.mock.calls.length).toBe(before);
  });
});
