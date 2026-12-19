// covers: apps.chess
// Lines of the pure modules that a one-line slip could change with the rest of the suite still green: the v2 deal's
// known answers, the bounds of what a peer and storage may hand in, the clocks' edges, the PGN's tags and the premove
// targets and play.
import type { Square } from "chess.js";
import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { formatSpent, grace, lowTimeMs, spentOn } from "../src/clock.ts";
import { Negotiator } from "../src/negotiate.ts";
import { pgnOfGame, escapeTag } from "../src/pgn.ts";
import { Premove, premoveTargets } from "../src/premove.ts";
import { MAX_PLIES, parseMessage, parseTc } from "../src/protocol.ts";
import { readFlip, readGame, readPrev } from "../src/record.ts";
import { commitment, deal2, newSalt } from "../src/toss.ts";
import { play, settle, startChat } from "./sides.ts";

const g = "0123456789abcdef";
const a = newSalt();
const b = newSalt();

describe("the v2 deal's known answers", () => {
  // Worked from docs/protocol.md alone (SHA-256 of "ghostly-chess/2 deal", a zero byte, the low and high salts, the
  // terms), so a later edit cannot move the game id or the colours away from every published 2.x without a red test.
  const one = "11".repeat(32);
  const two = "22".repeat(32);
  it("gives the same game ids and colours as every Chess 2.x", () => {
    expect(commitment(one)).toBe("f42b05391abbdf0b411984829900cd55e808f4a5c4ddfdf0a3bae775cc6dd8ee");
    expect(deal2(one, two, {})).toEqual({ g: "8a7586dbba046e70", me: "b" });
    expect(deal2(two, one, {})).toEqual({ g: "8a7586dbba046e70", me: "w" });
    expect(deal2(one, two, { tc: [300, 0] })).toEqual({ g: "2b1433e69e2c1cd7", me: "b" });
    expect(deal2(one, two, { tc: [180, 2] })).toEqual({ g: "e8e9b0a9988b3a3e", me: "w" });
    expect(deal2(two, one, { tc: [180, 2] })).toEqual({ g: "e8e9b0a9988b3a3e", me: "b" });
  });
});

describe("a peer's frame", () => {
  const v2 = (k: string, fields: Record<string, unknown>) => parseMessage({ p: "chess", v: 2, k, ...fields });
  it("is refused with an ack for no game, a time control of other than two numbers, or a dispute past the longest game", () => {
    expect(v2("ack", { g, n: 3 })).toMatchObject({ ok: true });
    for (const bad of [undefined, 7, "x", "0123456789ABCDEF"]) expect(v2("ack", { g: bad, n: 3 }), String(bad)).toEqual({ ok: false, reason: "malformed" });
    expect(parseTc([300, 0])).toEqual([300, 0]);
    expect(parseTc([300, 0, 5])).toBeNull();
    expect(parseTc([300])).toBeNull();
    expect(v2("seek", { c: commitment(a), a: [], tc: [300, 0, 0] })).toEqual({ ok: false, reason: "malformed" });
    expect(v2("dispute", { g, n: MAX_PLIES })).toMatchObject({ ok: true });
    expect(v2("dispute", { g, n: MAX_PLIES + 1 })).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("a stored record", () => {
  const game = { v: 2, g, me: "w", s: [a, b], dv: 2, m: ["e2e4", "e7e5", "g1f3"], tc: [300, 0] };
  it("drops the fields that do not fit the game they are in", () => {
    // More clock readings than plies.
    expect(readGame({ ...game, k: [300000, 300000, 299000, 1] })).not.toHaveProperty("k");
    expect(readGame({ ...game, k: [300000, 300000, 299000] })!.k).toEqual([300000, 300000, 299000]);
    // A clamp's ply without the clamp, and a draw offer's ply count without the offer.
    expect(readGame({ ...game, kj: 2 })).not.toHaveProperty("kj");
    expect(readGame({ ...game, ko: 500, kj: 2 })).toMatchObject({ ko: 500, kj: 2 });
    expect(readGame({ ...game, dn: 1 })).not.toHaveProperty("dn");
    expect(readGame({ ...game, d: "peer", dn: 1 })).toMatchObject({ d: "peer", dn: 1 });
    // A wall time past what Date can hold.
    expect(readGame({ ...game, tw: 8.64e15 })!.tw).toBe(8.64e15);
    expect(readGame({ ...game, tw: 8.64e15 + 1 })).not.toHaveProperty("tw");
  });

  it("is dropped whole past the longest game, and a last game without a colour is no last game", () => {
    const long = Array.from({ length: MAX_PLIES }, (_, i) => ["g1f3", "g8f6", "f3g1", "f6g8"][i % 4]);
    expect(readGame({ ...game, m: long })!.m).toHaveLength(MAX_PLIES);
    expect(readGame({ ...game, m: [...long, "g1f3"] })).toBeNull();
    expect(readPrev({ g, me: "b" })).toEqual({ g, me: "b" });
    expect(readPrev({ g })).toBeNull();
    expect(readPrev({ g, me: "x" })).toBeNull();
  });

  it("of a toss keeps the peer's commitment only when it is one", () => {
    const flip = { v: 2, salt: a, dv: 2, a: [] };
    expect(readFlip({ ...flip, peer: commitment(b) })!.peer).toBe(commitment(b));
    for (const peer of ["", "nope", commitment(b).toUpperCase(), commitment(b).slice(1)]) expect(readFlip({ ...flip, peer }), peer).not.toHaveProperty("peer");
  });
});

describe("the clocks' edges", () => {
  it("count the increment forty times toward bullet's low-time mark", () => {
    // 2+1 is 160 s by the 40-move rule, under 3 minutes: 10 s. 2+2 is 200 s: 20 s.
    expect(lowTimeMs([120, 1])).toBe(10_000);
    expect(lowTimeMs([120, 2])).toBe(20_000);
  });

  it("take the grace from non-negative round trips only", () => {
    expect(grace([-1, 400, 500], [300, 0])).toBe(900);
    expect(grace([-1, -1, -1], [300, 0])).toBe(2000);
  });

  it("never say a ply took less than nothing, and say a whole minute as one", () => {
    // A report over P + I is clamped before it is kept, but a record can still hold one.
    expect(spentOn([60, 0], [60_000, 60_000, 70_000], 2)).toBe(0);
    expect(formatSpent(60_000, "en")).toBe("1:00");
    expect(formatSpent(59_900, "en")).not.toBe("1:00");
  });
});

describe("the negotiator", () => {
  it("keeps no version for a peer that reports an empty one", () => {
    const n = new Negotiator(["clock"]);
    n.open("");
    expect(n.peerVersion).toBeUndefined();
    n.open("2.3.1");
    expect(n.peerVersion).toBe("2.3.1");
  });
});

describe("the PGN", () => {
  it("keeps a tag on one line, and says a game lost on time with mating material left out was a time forfeit", () => {
    expect(escapeTag("a\nb\rc\td")).toBe("a b c d");
    const game = (why: string) =>
      ({ record: () => ({ sans: [], fens: [] }), view: () => ({ end: { result: "1/2-1/2", why } }), startDate: () => undefined }) as unknown as Parameters<typeof pgnOfGame>[0];
    expect(pgnOfGame(game("timeMaterial"))).toContain('[Termination "time forfeit"]');
    expect(pgnOfGame(game("agreed"))).toContain('[Termination "normal"]');
  });
});

describe("premove", () => {
  const targets = (fen: string, from: string) => premoveTargets(new Chess(fen).board(), from as Square).sort();
  it("targets: a double push only from the start rank, castling squares only from the king's home, nothing off the board", () => {
    expect(targets("4k3/8/8/8/8/4P3/8/4K3 w - - 0 1", "e3")).toEqual(["d4", "e4", "f4"]);
    expect(targets("4k3/8/4p3/8/8/8/8/4K3 b - - 0 1", "e6")).toEqual(["d5", "e5", "f5"]);
    expect(targets("8/8/8/8/4K3/8/8/k7 w - - 0 1", "e4")).toEqual(["d3", "d4", "d5", "e3", "e5", "f3", "f4", "f5"]);
    expect(targets("4k3/6N1/8/8/8/8/8/4K3 w - - 0 1", "g7")).toEqual(["e6", "e8", "f5", "h5"]);
  });

  it("of a piece other than a pawn to the last rank is played, with no promotion", async () => {
    const sides = await startChat();
    await play(sides, "g1f3", "a7a6", "f3g5", "a6a5", "g5e6");
    const { white, black } = sides;
    const pw = new Premove(white.game, () => true);
    expect(pw.set("e6", "d8")).toBe(true);
    expect(await black.game.move("a5", "a4")).toBe(true);
    await settle(white, black);
    expect(white.game.view().plies).toBe(7);
    expect(white.broker.sent.filter((f) => (f as { k?: string }).k === "move").at(-1)).toMatchObject({ n: 6, m: "e6d8" });
  });

  it("is dropped when the contact takes its move back and it is still the contact's turn", async () => {
    const sides = await startChat();
    await play(sides, "e2e4", "e7e5", "g1f3");
    const { white, black } = sides;
    const pw = new Premove(white.game, () => true);
    expect(pw.set("f1", "c4")).toBe(true);
    await black.game.takeback();
    await settle(white, black);
    await white.game.answerTakeback(true);
    await settle(white, black);
    expect(white.game.view().plies).toBe(1);
    expect(white.game.view().canPremove).toBe(true);
    expect(pw.get()).toBeNull();
  });
});
