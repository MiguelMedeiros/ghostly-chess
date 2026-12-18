// covers: apps.chess
// What the game controller (src/game.ts) does that a one-line slip could change with the rest of the suite still
// green: invitations and the toss, moves out of turn, draws and takebacks, the end of a game, the stored game, the
// catch-up from a sync, and what goes again after a refused send. Each test names what a player or the contact's
// Chess would see.
import type { Square } from "chess.js";
import { describe, expect, it, vi } from "vitest";
import { ChessController, type ControllerOptions, type Notice, type SavedFlip, type SavedGame } from "../src/game.ts";
import { encodeMessage, encodeV1, speaksV2, type Message } from "../src/protocol.ts";
import { commitment, deal2, newSalt } from "../src/toss.ts";
import { Link, play as playLinked, record, timedGame, type Side as LinkSide } from "./link.ts";
import { chatPair, MockBroker } from "./mockBroker.ts";

vi.setConfig({ testTimeout: 30_000 });

interface Side {
  broker: MockBroker;
  game: ChessController;
  notices: Notice[];
}

async function open(broker: MockBroker, options: ControllerOptions = {}): Promise<Side> {
  broker.launch();
  const game = new ChessController(broker, options);
  const notices: Notice[] = [];
  game.onNotice((n) => notices.push(n));
  await game.start();
  return { broker, game, notices };
}

/** Until no frame is on its way and every app handled what it got. */
async function settle(...sides: Side[]): Promise<void> {
  for (let idle = 0; idle < 3; ) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.all(sides.map((s) => s.game.settled()));
    idle = sides.every((s) => s.broker.inFlight === 0) ? idle + 1 : 0;
  }
}

/** Two open sides on Chess `version`, no game yet. */
async function pair(version = "2.0.0", options: ControllerOptions = {}): Promise<{ ana: Side; bob: Side }> {
  const [a, b] = chatPair(version);
  const ana = await open(a, options);
  const bob = await open(b, options);
  await settle(ana, bob);
  return { ana, bob };
}

/** Two open sides with a game: tossed by itself in version 1, invited by Ana and accepted by Bob in version 2. */
async function start(version = "2.0.0", options: ControllerOptions = {}): Promise<{ ana: Side; bob: Side; white: Side; black: Side }> {
  const { ana, bob } = await pair(version, options);
  if (speaksV2(version)) {
    await ana.game.invite();
    await settle(ana, bob);
    await bob.game.acceptInvitation();
    await settle(ana, bob);
  }
  const white = ana.game.view().me === "w" ? ana : bob;
  const black = white === ana ? bob : ana;
  expect(white.game.view().phase).toBe("playing");
  return { ana, bob, white, black };
}

/** Ana open, and a scripted contact whose hello names `features`. */
async function scripted(features: string[]): Promise<Side> {
  const [a, b] = chatPair();
  const ana = await open(a);
  b.launch();
  await settle(ana);
  a.inject(encodeMessage({ k: "hello", pv: 2, f: features }));
  await settle(ana);
  return ana;
}

/** Plays UCI plies, each by the side to move, through its app, and lets each arrive. */
async function play(sides: { white: Side; black: Side }, ...plies: string[]): Promise<void> {
  for (const uci of plies) {
    const mover = sides.white.game.view().turn === "w" ? sides.white : sides.black;
    const ok = await mover.game.move(uci.slice(0, 2) as Square, uci.slice(2, 4) as Square, uci[4] as "q" | undefined);
    expect(ok, `${uci} by ${mover.broker.name}`).toBe(true);
    await settle(sides.white, sides.black);
  }
}

/** A frame from the contact, as its Chess would send it. */
async function from(side: Side, ...messages: Message[]): Promise<void> {
  for (const message of messages) side.broker.inject(encodeMessage(message));
  await settle(side);
}

const saved = (side: Side) => JSON.parse(side.broker.stored.get("game")!) as SavedGame;
const savedFlip = (side: Side) => JSON.parse(side.broker.stored.get("flip")!) as SavedFlip;
const kinds = (frames: unknown[]) => frames.map((f) => (f as { k: string }).k);
const sent = (side: Side, k: string) => side.broker.sent.filter((f) => (f as { k?: string }).k === k) as Record<string, unknown>[];
/** A sync of `side`'s game as the contact would send it, with these plies and fields. */
const syncFor = (side: Side, m: string[], more: Partial<Extract<Message, { k: "sync" }>> = {}): Message => {
  const s = saved(side);
  return { k: "sync", g: s.g, s: [s.s[1], s.s[0]], m, ...more };
};

describe("an invitation", () => {
  it("made again with other terms replaces the first: the contact sees, and accepts, the new terms", async () => {
    const { ana, bob } = await pair();
    await ana.game.invite();
    await settle(ana, bob);
    await ana.game.invite([300, 0]);
    await settle(ana, bob);
    expect(ana.game.view().proposal).toEqual({ tc: [300, 0], rematch: false });
    expect(bob.game.view().invitation).toEqual({ tc: [300, 0], rematch: false, playable: true });
    await bob.game.acceptInvitation();
    await settle(ana, bob);
    for (const side of [ana, bob]) expect(saved(side).tc).toEqual([300, 0]);
  });

  it("goes once when Invite is pressed twice with the same terms: one seek, one salt", async () => {
    const { ana, bob } = await pair();
    await ana.game.invite();
    const flip = savedFlip(ana);
    await ana.game.invite();
    await settle(ana, bob);
    expect(sent(ana, "seek")).toHaveLength(1);
    expect(savedFlip(ana).salt).toBe(flip.salt);
    await bob.game.acceptInvitation();
    await settle(ana, bob);
    expect(saved(ana).s[0]).toBe(flip.salt);
  });

  it("stands when a decline names another invitation: no notice, still waiting", async () => {
    const { ana, bob } = await pair();
    await ana.game.invite();
    await settle(ana, bob);
    await from(ana, { k: "decline", c: commitment(newSalt()) });
    expect(ana.game.view().phase).toBe("invited");
    expect(ana.notices).toEqual([]);
    expect(ana.broker.stored.has("flip")).toBe(true);
  });

  it("declined after a finished game brings the inviter back to the new-game panel, not to the old game's end", async () => {
    const { ana, bob, white } = await start();
    await play({ white, black: white === ana ? bob : ana }, "e2e4");
    await white.game.resign();
    await settle(ana, bob);
    await ana.game.newGame();
    await ana.game.invite();
    await settle(ana, bob);
    await bob.game.declineInvitation();
    await settle(ana, bob);
    expect(ana.notices).toEqual(["declined"]);
    expect(ana.game.view().phase).toBe("setup");
    expect(ana.game.view().end).toBeUndefined();
  });

  it("sent back by a broken or hostile contact is not taken as its accept: no reveal goes, and it is reported", async () => {
    const ana = await scripted([]);
    await ana.game.invite();
    await settle(ana);
    const seek = ana.broker.sent.find((f) => (f as { k: string }).k === "seek")!;
    ana.broker.inject(seek);
    await settle(ana);
    expect(sent(ana, "reveal")).toEqual([]);
    expect(ana.notices).toEqual(["bad-message"]);
    expect(savedFlip(ana).peer).toBeUndefined();
  });

  it("from the contact that gives up the game going on is shown with a notice, and the game stays until one is accepted", async () => {
    const sides = await start();
    await play(sides, "e2e4");
    const { black } = sides;
    await from(black, { k: "seek", c: commitment(newSalt()), a: [saved(black).g] });
    expect(black.notices).toEqual(["peer-new-game"]);
    expect(black.game.view().invitation).toEqual({ rematch: false, playable: true });
    expect(black.game.view().phase).toBe("playing");
  });

  it("from the contact can be accepted after New game from out of step, though it does not give up this side's game", async () => {
    // Ana holds a game the contact does not: its sync names another game (both dealt from real salts).
    const [a, b] = chatPair();
    const [mine, theirs] = [newSalt(), newSalt()];
    const held = deal2(mine, theirs, {});
    a.stored.set("game", JSON.stringify({ v: 2, g: held.g, me: held.me, s: [mine, theirs], dv: 2, m: [] }));
    const ana = await open(a);
    b.launch();
    await settle(ana);
    await from(ana, { k: "hello", pv: 2, f: [] });
    const [x, y] = [newSalt(), newSalt()];
    const other = deal2(y, x, {}).g;
    await from(ana, { k: "sync", g: other, s: [x, y], m: [] });
    expect(ana.game.view().phase).toBe("out-of-step");
    await ana.game.newGame();
    expect(ana.game.view().phase).toBe("setup");
    // The contact invites, giving up only its own game.
    await from(ana, { k: "seek", c: commitment(newSalt()), a: [other] });
    expect(ana.game.view().invitation).toEqual({ rematch: false, playable: true });
    const before = a.sent.length;
    await ana.game.acceptInvitation();
    await settle(ana);
    expect(kinds(a.sent.slice(before))).toEqual(["seek", "reveal"]);
    expect(savedFlip(ana).a).toEqual([held.g, other]);
  });
});

describe("the toss", () => {
  /** Ana invites; the scripted contact accepts with a seek, and Ana reveals against it. */
  async function revealed(features: string[] = []): Promise<{ ana: Side; sA: string; sB: string }> {
    const ana = await scripted(features);
    await ana.game.invite();
    const sB = newSalt();
    await from(ana, { k: "seek", c: commitment(sB), a: [] });
    const reveal = sent(ana, "reveal")[0] as { s: string } | undefined;
    expect(reveal).toBeDefined();
    return { ana, sA: reveal!.s, sB };
  }

  it("goes on with a fresh salt when the contact seeks again after our reveal, and the reveal for its first seek is stale", async () => {
    const { ana, sA, sB } = await revealed();
    const sB2 = newSalt();
    await from(ana, { k: "seek", c: commitment(sB2), a: [] });
    const reveals = sent(ana, "reveal") as { s: string; c: string }[];
    expect(reveals).toHaveLength(2);
    // A salt the contact has seen would let it pick its own salt, and so its colour.
    expect(reveals[1].s).not.toBe(sA);
    expect(reveals[1].c).toBe(commitment(sB2));
    expect(ana.notices).toEqual(["toss-restarted"]);
    await from(ana, { k: "reveal", s: sB, c: commitment(sA) });
    expect(ana.broker.stored.has("game")).toBe(false);
    expect(ana.notices).toEqual(["toss-restarted"]);
    await from(ana, { k: "reveal", s: sB2, c: commitment(reveals[1].s) });
    expect(saved(ana).g).toBe(deal2(reveals[1].s, sB2, {}).g);
  });

  it("is given up when the contact then seeks other terms: a late reveal for it starts no game", async () => {
    const { ana, sA, sB } = await revealed(["clock"]);
    await from(ana, { k: "seek", c: commitment(newSalt()), a: [], tc: [300, 0] });
    expect(ana.broker.stored.has("flip")).toBe(false);
    expect(ana.game.view().phase).toBe("setup");
    expect(ana.game.view().invitation).toEqual({ tc: [300, 0], rematch: false, playable: true });
    await from(ana, { k: "reveal", s: sB, c: commitment(sA) });
    expect(ana.broker.stored.has("game")).toBe(false);
  });

  it("starts no game from a sync with other terms, or with another salt than the contact committed to", async () => {
    const { ana, sA, sB } = await revealed(["clock"]);
    // The contact has seen Ana's salt: other terms or another salt of its own would let it pick its colour.
    const tc: [number, number] = [300, 0];
    await from(ana, { k: "sync", g: deal2(sA, sB, { tc }).g, s: [sB, sA], m: [], tc });
    expect(ana.broker.stored.has("game")).toBe(false);
    expect(ana.notices).toEqual(["bad-message"]);
    const sX = newSalt();
    await from(ana, { k: "sync", g: deal2(sA, sX, {}).g, s: [sX, sA], m: [] });
    expect(ana.broker.stored.has("game")).toBe(false);
    // The toss still ends, by the reveal of the salt the contact committed to.
    await from(ana, { k: "reveal", s: sB, c: commitment(sA) });
    expect(saved(ana)).toMatchObject({ g: deal2(sA, sB, {}).g, me: deal2(sA, sB, {}).me, m: [] });
  });

  it("in version 2, takes no version 1 seek as the answer to a timed invitation", async () => {
    const ana = await scripted(["clock"]);
    await ana.game.invite([300, 0]);
    await settle(ana);
    const before = ana.broker.sent.length;
    ana.broker.inject(encodeV1({ k: "seek", c: commitment(newSalt()), a: [] }));
    await settle(ana);
    expect(ana.broker.sent.slice(before)).toEqual([]);
    expect(savedFlip(ana)).toMatchObject({ dv: 2, tc: [300, 0] });
    expect(savedFlip(ana).peer).toBeUndefined();
  });

  it("with Chess 1.0.2, answers a seek that does not give up the game going on with the game, not a new toss", async () => {
    const sides = await start("1.0.2");
    await play(sides, "e2e4", "e7e5");
    const { black } = sides;
    const game = saved(black);
    const before = black.broker.sent.length;
    black.broker.inject(encodeV1({ k: "seek", c: commitment(newSalt()), a: [] }));
    await settle(black, sides.white);
    expect(kinds(black.broker.sent.slice(before))).toEqual(["sync"]);
    expect(black.broker.stored.has("flip")).toBe(false);
    expect(saved(black)).toEqual(game);
    expect(black.notices).toEqual([]);
  });

  it("with Chess 1.0.2 away, New game after an end makes the contact's next open start a new toss", async () => {
    const sides = await start("1.0.2");
    await play(sides, "e2e4");
    const { white, black } = sides;
    const old = saved(white).g;
    await white.game.resign();
    await settle(white, black);
    black.game.stop();
    black.broker.shutdown();
    await settle(white);
    await white.game.newGame();
    expect(white.game.view().phase).toBe("setup");
    const back = await open(black.broker);
    await settle(white, back);
    for (const side of [white, back]) {
      expect(side.game.view().phase).toBe("playing");
      expect(side.game.view().plies).toBe(0);
      expect(saved(side).g).not.toBe(old);
    }
  });
});

describe("a move", () => {
  it("is never played out of turn: this side's own on the contact's turn is refused, and a frame moving this side's piece is ignored", async () => {
    const sides = await start();
    const { white, black } = sides;
    await play(sides, "e2e4");
    const before = white.broker.sent.length;
    // Black's pawn, by White's app, on Black's turn.
    expect(await white.game.move("e7", "e5")).toBe(false);
    await settle(white, black);
    expect(white.broker.sent.length).toBe(before);
    expect(saved(white).m).toEqual(["e2e4"]);
    await play(sides, "e7e5");
    // White's turn: a frame from Black's side that plays a White piece, at the right ply.
    await from(white, { k: "move", g: saved(white).g, n: 2, m: "g1f3" });
    expect(saved(white).m).toEqual(["e2e4", "e7e5"]);
    expect(white.notices).toEqual(["invalid-move"]);
    expect(white.game.view().canMove).toBe(true);
  });

  it("frame this side cannot place, in a burst, gets one sync back a second, not one each", async () => {
    // The wall clock stands still: every wrong frame comes within the same second.
    const sides = await start("2.0.0", { now: () => Date.UTC(2026, 11, 17, 12) });
    await play(sides, "e2e4");
    const { black, white } = sides;
    const before = sent(black, "sync").length;
    for (let i = 0; i < 5; i++) black.broker.inject(encodeMessage({ k: "move", g: saved(black).g, n: 5, m: "d2d4" }));
    await settle(black, white);
    expect(black.notices.filter((n) => n === "invalid-move")).toHaveLength(5);
    expect(sent(black, "sync").length - before).toBe(1);
  });

  it("played alone keeps the day of the first move as the game's start", async () => {
    const broker = new MockBroker("solo", "2.3.1", false);
    let now = new Date(2026, 0, 5, 23, 0).getTime();
    const alone = await open(broker, { now: () => now });
    await alone.game.move("e2", "e4");
    now = new Date(2026, 0, 6, 9, 0).getTime();
    await alone.game.move("e7", "e5");
    expect(alone.game.startDate()).toBe("2026.01.05");
  });
});

describe("a draw", () => {
  it("offered at another ply count is about another position: not shown", async () => {
    const sides = await start();
    await play(sides, "e2e4", "e7e5", "g1f3");
    const { black } = sides;
    const g = saved(black).g;
    await from(black, { k: "draw", g, o: "offer", n: 2 });
    expect(black.game.view().drawOffer).toBeUndefined();
    await from(black, { k: "draw", g, o: "offer", n: 3 });
    expect(black.game.view().drawOffer).toBe("peer");
  });

  it("offered by both sides at once ends the game in a draw on both", async () => {
    const sides = await start();
    await play(sides, "e2e4", "e7e5");
    const { white, black } = sides;
    await Promise.all([white.game.offerDraw(), black.game.offerDraw()]);
    await settle(white, black);
    for (const side of [white, black]) expect(side.game.view().end).toEqual({ result: "1/2-1/2", why: "agreed" });
  });

  it("cannot be accepted while this side's takeback ask waits: the accept and the takeback could cross", async () => {
    const sides = await start();
    await play(sides, "e2e4", "e7e5", "g1f3");
    const { white, black } = sides;
    await white.game.takeback();
    await settle(white, black);
    await black.game.offerDraw();
    await settle(white, black);
    expect(white.game.view().drawOffer).toBe("peer");
    await white.game.answerDraw(true);
    await settle(white, black);
    expect(white.game.view().end).toBeUndefined();
    expect(sent(white, "draw")).toEqual([]);
  });

  it("is not ended by the contact's sync while only its own offer stands: that is a bad message", async () => {
    const sides = await start();
    await play(sides, "e2e4", "e7e5");
    const { white, black } = sides;
    await black.game.offerDraw();
    await settle(white, black);
    await from(white, syncFor(white, ["e2e4", "e7e5"], { x: { why: "agreed" } }));
    expect(white.notices).toEqual(["bad-message"]);
    expect(white.game.view().end).toBeUndefined();
    expect(white.game.view().drawOffer).toBe("peer");
  });

  it("standing goes with an accepted takeback, on both sides", async () => {
    const sides = await start();
    await play(sides, "e2e4", "e7e5", "g1f3");
    const { white, black } = sides;
    await black.game.offerDraw();
    await settle(white, black);
    await white.game.takeback();
    await settle(white, black);
    await black.game.answerTakeback(true);
    await settle(white, black);
    for (const side of [white, black]) {
      expect(saved(side).m).toEqual(["e2e4", "e7e5"]);
      expect(side.game.view().drawOffer).toBeUndefined();
      expect(saved(side).d).toBeUndefined();
    }
  });
});

describe("a takeback ask", () => {
  it("from the contact goes when its Chess closes: there is nothing left to answer", async () => {
    const sides = await start();
    await play(sides, "e2e4", "e7e5", "g1f3");
    const { white, black } = sides;
    await white.game.takeback();
    await settle(white, black);
    expect(black.game.view().takeback).toBe("peer");
    white.game.stop();
    white.broker.shutdown();
    await settle(black);
    expect(black.game.view().takeback).toBeUndefined();
    await black.game.answerTakeback(true);
    await settle(black);
    expect(saved(black).m).toHaveLength(3);
  });
});

describe("the end of a game", () => {
  it("stands when a resignation comes after it: a draw agreed stays a draw", async () => {
    const sides = await start();
    await play(sides, "e2e4", "e7e5");
    const { white, black } = sides;
    await white.game.offerDraw();
    await settle(white, black);
    await black.game.answerDraw(true);
    await settle(white, black);
    await from(black, { k: "resign", g: saved(black).g });
    expect(black.game.view().end).toEqual({ result: "1/2-1/2", why: "agreed" });
    expect(saved(black).x).toEqual({ why: "agreed" });
  });

  it("on time against a bare king is a draw", async () => {
    // A legal game in which Black has only its king left and White still has its queen, rooks and more.
    const m = ("f2f4 a7a5 e2e4 a5a4 e1e2 d7d6 d1e1 h7h5 f4f5 a4a3 b2a3 b8c6 g1h3 a8a7 d2d3 c8d7 a3a4 g7g6 f5g6 c6e5 g6f7 " +
      "e8f7 c1e3 d7e8 e3a7 e5g4 a7c5 h5h4 c5d6 d8d7 e1h4 f7g7 h4g4 g7f7 g4g8 f7f6 g8h8 f6f7 h8f8 f7e6 f8e8 c7c6 d6e7 d7d8 " +
      "e7d8 e6d6 e8c6 d6e5 c6b7 e5e6").split(" ");
    const [a] = chatPair();
    const [mine, theirs] = [newSalt(), newSalt()];
    a.stored.set("game", JSON.stringify({ v: 2, g: "0123456789abcdef", me: "w", s: [mine, theirs], dv: 2, tc: [300, 0], m, x: { why: "time", by: "w" } }));
    const side = await open(a);
    expect(side.game.view().end).toEqual({ result: "1/2-1/2", why: "timeMaterial" });
  });
});

describe("the stored game", () => {
  it("offers a rematch only of the game the last-game record names: the colours come from it", async () => {
    const [a] = chatPair();
    const [mine, theirs] = [newSalt(), newSalt()];
    const g = deal2(mine, theirs, {}).g;
    a.stored.set("game", JSON.stringify({ v: 2, g, me: "w", s: [mine, theirs], dv: 2, m: ["e2e4"], x: { why: "resign", by: "b" } }));
    const first = await open(a);
    expect(first.game.view().phase).toBe("over");
    expect(first.game.view().canRematch).toBe(false);
    first.game.stop();
    a.shutdown();
    a.stored.set("prev", JSON.stringify({ g, me: "w" }));
    const again = await open(a);
    expect(again.game.view().canRematch).toBe(true);
  });

  it("of version 2 shows out of step when the contact comes back on Chess 1.0.2, which gets no sync it cannot read", async () => {
    const sides = await start();
    await play(sides, "e2e4");
    const { white, black } = sides;
    black.game.stop();
    black.broker.shutdown();
    await settle(white);
    black.broker.version = "1.0.2";
    const before = white.broker.sent.length;
    black.broker.launch();
    await settle(white);
    expect(white.game.view().mode).toBe("v1");
    expect(white.game.view().phase).toBe("out-of-step");
    expect(kinds(white.broker.sent.slice(before))).not.toContain("sync");
  });
});

describe("the catch-up from a sync", () => {
  it("reports a sync whose game id its salts do not make as a bad message, and the game goes on", async () => {
    const sides = await start();
    await play(sides, "e2e4");
    const { black } = sides;
    await from(black, { k: "sync", g: "0123456789abcdef", s: [newSalt(), newSalt()], m: ["e2e4"] });
    expect(black.notices).toEqual(["bad-message"]);
    expect(black.game.view().phase).toBe("playing");
  });

  it("takes only ours plus one ply of the contact's: another history is out of step and nothing of it is adopted", async () => {
    const sides = await start();
    await play(sides, "e2e4", "e7e5", "g1f3");
    const { white, black } = sides;
    const w = saved(white);
    const b = saved(black);
    // One ply longer than ours, but not ours plus one.
    await from(white, syncFor(white, ["d2d4", "d7d5", "c2c4", "e7e6"]));
    // As long as ours, but another history.
    await from(white, syncFor(white, ["e2e4", "e7e5", "d2d4"]));
    expect(white.notices).toEqual(["out-of-step", "out-of-step"]);
    expect(saved(white)).toEqual(w);
    // Ours plus one ply, but of this side's colour: the contact cannot have made it.
    await from(black, syncFor(black, ["e2e4", "e7e5", "g1f3", "b8c6"]));
    expect(black.notices).toEqual(["out-of-step"]);
    expect(saved(black)).toEqual(b);
  });

  it("adds no ply to a game the board ended", async () => {
    const sides = await start();
    await play(sides, "g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8");
    const { black } = sides;
    expect(black.game.view().end).toEqual({ result: "1/2-1/2", why: "repetition" });
    const before = saved(black);
    await from(black, syncFor(black, [...before.m, "g1f3"]));
    expect(black.notices).toEqual(["out-of-step"]);
    expect(saved(black).m).toEqual(before.m);
    expect(black.game.view().end).toEqual({ result: "1/2-1/2", why: "repetition" });
  });

  it("takes back only what a takeback can explain: an epoch or history it cannot is out of step, and changes nothing", async () => {
    // A takeback accepted on both sides: epoch 1, two plies.
    const one = await start();
    await play(one, "e2e4", "e7e5", "g1f3");
    await one.white.game.takeback();
    await settle(one.white, one.black);
    await one.black.game.answerTakeback(true);
    await settle(one.white, one.black);
    const w = saved(one.white);
    expect(w).toMatchObject({ tb: 1, m: ["e2e4", "e7e5"] });
    // The epoch before, with three plies more than ours (a takeback undoes one or two).
    await from(one.white, syncFor(one.white, ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"]));
    // The epoch before, with one ply more, on another history.
    await from(one.white, syncFor(one.white, ["d2d4", "d7d5", "c2c4"]));
    expect(one.white.notices).toEqual(["taken-back", "out-of-step", "out-of-step"]);
    expect(saved(one.white)).toEqual(w);

    // White's ask back to two plies waits for its answer.
    const two = await start();
    await play(two, "e2e4", "e7e5", "g1f3");
    await two.white.game.takeback();
    await settle(two.white, two.black);
    const asked = saved(two.white);
    expect(asked.q).toBe(2);
    // Two epochs on: two takebacks, and we asked for one.
    await from(two.white, syncFor(two.white, ["e2e4", "e7e5"], { tb: 2 }));
    // One epoch on, at the ply asked, but another history.
    await from(two.white, syncFor(two.white, ["d2d4", "d7d5"], { tb: 1 }));
    expect(two.white.notices).toEqual(["out-of-step", "out-of-step"]);
    expect(saved(two.white)).toEqual(asked);
  });
});

describe("a refused send", () => {
  const RETRY_MS = 20;

  it("of an ack shows no notice: only what the contact would miss is reported", async () => {
    const { link, white, black } = await timedGame([60, 0]);
    await playLinked(link, white, "e2e4");
    await playLinked(link, black, "e7e5");
    link.hold(true);
    // White's turn: its acks go every 2 s, and each is refused.
    await link.advance(5000);
    link.hold(false);
    expect(white.notices).toEqual([]);
  });

  it("of a sync, while the session stays held, goes again until the contact has the move", async () => {
    const link = new Link();
    const ana = await link.open(link.a, { retryMs: RETRY_MS });
    const bob = await link.open(link.b, { retryMs: RETRY_MS });
    await link.advance(100, 10);
    await ana.game.invite();
    await link.advance(100, 10);
    await bob.game.acceptInvitation();
    await link.advance(100, 10);
    const white: LinkSide = ana.game.view().me === "w" ? ana : bob;
    const black: LinkSide = white === ana ? bob : ana;
    await playLinked(link, white, "e2e4");
    await playLinked(link, black, "e7e5");
    // Past the once-a-second bound on our own syncs since the game's start.
    await link.advance(1500);
    link.hold(true);
    await playLinked(link, white, "g1f3");
    expect(white.notices).toContain("send-failed");
    // The move's retry fires while the session is still held: its sync is refused too.
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS * 3));
      await link.advance(1200);
    }
    link.hold(false);
    for (let i = 0; i < 20 && record(black).m.length < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS * 2));
      await link.advance(200);
    }
    expect(record(black).m).toEqual(["e2e4", "e7e5", "g1f3"]);
  });
});
