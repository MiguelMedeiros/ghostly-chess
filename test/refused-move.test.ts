// covers: apps.chess
// A move refused while the contact's Chess stays open (a held session: the chat had no room for the frame) goes again
// by itself a moment later. The page's tick() does that only while a timed game goes on, so in an untimed game, or
// with a move that ended the game, the contact waited for it until one of the two opened Chess again.
import { describe, expect, it } from "vitest";
import { Link, play, record, type Side } from "./link.ts";

const RETRY_MS = 20;

async function untimedGame(link: Link): Promise<{ white: Side; black: Side }> {
  const ana = await link.open(link.a, { retryMs: RETRY_MS });
  const bob = await link.open(link.b, { retryMs: RETRY_MS });
  await link.advance(100, 10);
  await ana.game.invite();
  await link.advance(100, 10);
  await bob.game.acceptInvitation();
  await link.advance(100, 10);
  const white = ana.game.view().me === "w" ? ana : bob;
  expect(white.game.view().tc).toBeUndefined();
  return { white, black: white === ana ? bob : ana };
}

/** `mover` plays `uci` while the session is held, and the session comes back with no close or open. */
async function playHeld(link: Link, mover: Side, uci: string): Promise<void> {
  // Past the once-a-second bound on our own syncs since the game's start.
  await link.advance(1500);
  link.hold(true);
  await play(link, mover, uci);
  expect(mover.notices).toContain("send-failed");
  link.hold(false);
}

/** Lets the retry's real timer fire, and the virtual link carry what it sends. */
async function untilSame(link: Link, a: Side, b: Side): Promise<void> {
  for (let i = 0; i < 20 && JSON.stringify(record(a).m) !== JSON.stringify(record(b).m); i++) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS * 2));
    await link.advance(200);
  }
}

describe("a move refused with the contact still open, untimed", () => {
  it("reaches the contact without a reopen, and the contact can answer it", async () => {
    const link = new Link();
    const { white, black } = await untimedGame(link);
    await play(link, white, "e2e4");
    await play(link, black, "e7e5");
    await playHeld(link, white, "g1f3");
    await untilSame(link, white, black);
    expect(record(black).m).toEqual(["e2e4", "e7e5", "g1f3"]);
    expect(black.game.view().canMove).toBe(true);
    await play(link, black, "b8c6");
    expect(record(white).m).toHaveLength(4);
  });

  it("reaches the contact when it ended the game: both see the mate", async () => {
    const link = new Link();
    const { white, black } = await untimedGame(link);
    await play(link, white, "f2f3");
    await play(link, black, "e7e5");
    await play(link, white, "g2g4");
    await playHeld(link, black, "d8h4");
    expect(black.game.view().end).toEqual({ result: "0-1", why: "checkmate" });
    await untilSame(link, white, black);
    expect(white.game.view().end).toEqual({ result: "0-1", why: "checkmate" });
  });
});
