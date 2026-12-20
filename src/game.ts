/**
 * The game, over the broker: state, rules and the message protocol (protocol.ts), with no DOM, so the tests drive it
 * with a mock broker.
 *
 * Which protocol it speaks with the contact is negotiated on each open (negotiate.ts):
 * - Version 1, with Chess 1.0.2 (and 1.1.x, 1.2.x): exactly 1.0.2's flow. A toss starts by itself when both are open,
 *   the game is untimed and dealt by the v1 deal, and every frame has exactly the keys 1.0.2 writes.
 * - Version 2: invitations replace the automatic toss. A seek carries terms and the other side sees an invitation
 *   with Accept and Decline; the terms are bound into the game id (deal2).
 * The mode never changes a game's deal: a game begun on 1.0.2 (dv:1) goes on untimed in either envelope, and a dv:2
 * game takes only v2 frames.
 *
 * A move may be made while the contact's Chess is closed: it is saved here, and travels in the next sync under the
 * "ours plus one ply" rule that 1.0.2 already has. Frames stay live-only, as WISP 1200 requires: the waiting move is
 * this side's own state. The game is saved in the app's storage (per chat) after every change, and both sides send
 * a `sync` whenever the other side opens the app, so a reload or a reconnect resumes it.
 *
 * Every move from the peer is checked: right game, right ply number, the peer's turn, legal in the position. A move
 * that fails is ignored and reported (a notice), and this side answers with its own `sync` (at most once a second) so
 * an honest peer that fell out of step can catch up. Every draw, takeback, ack, flag and dispute names the ply count
 * n it is about; one whose g or n differs from this side's game is ignored.
 *
 * Timed games (the "clock" feature, rules C1-C9 in docs/protocol.md, arithmetic in clock.ts): each side times its own
 * turn and reports t with its move; the side to move acks; the observer bounds what the mover reports by what it saw
 * from its own send (ts) to the mover's latest proof, claims only with a proof, and holds a move that crosses its
 * claim until the claimed side answers. The page calls tick() a few times a second for the periodic part. What is kept
 * (k, tw, ts, pc, fl, ko) is written at turn boundaries, never on a tick.
 *
 * A `sync` is taken only as far as it is provable: the same game (its id comes from both salts and, in version 2,
 * the terms, and the salts must include this side's own), a history that is ours plus at most one legal ply of the
 * sender's, and a non-board end this side could have reached (see acceptEnd). Anything else is shown as "out of
 * step" or ignored as a bad message, and New game starts afresh, giving up both games. A toss is placed only by the
 * deal its flip is for (SavedFlip.dv), never by the envelope of the frame that completes it.
 */
import { Chess, type Move, type Square } from "chess.js";
import {
  ACK_EVERY_MS,
  addSample,
  baseMs,
  cannotMatePieces,
  checkReported,
  clocksAfter,
  grace,
  GRACE_MIN_MS,
  graceMax,
  incrementAt,
  mayClaim,
  SILENT_MS,
  spentOn,
  startFromWall,
  timeBefore,
  timedPly,
} from "./clock.ts";
import { historyOf, plyOf, type GameHistory, type LastMove } from "./history.ts";
import type { MiniAppApi, MiniAppJson, MiniAppPeerEvent } from "./vendor/miniApp.ts";
import { Negotiator, type Mode } from "./negotiate.ts";
import {
  cleanName,
  compareVersions,
  encodeMessage,
  MAX_PLIES,
  NAMES_SINCE,
  parseMessage,
  sameTerms,
  UCI,
  V1_KINDS,
  VERSION,
  type Colour,
  type DrawOption,
  type Envelope,
  type Feature,
  type GameEnd,
  type Message,
  type TakebackOption,
  type TimeControl,
} from "./protocol.ts";
import { KEY_FLIP, KEY_GAME, KEY_PREV, readFlip, readGame, readPrev, type SavedFlip, type SavedGame, type SavedPrev } from "./record.ts";
import { commitment, cryptoRandom, deal, deal2, newSalt, type Random } from "./toss.ts";

export type { SavedFlip, SavedGame, SavedPrev };

/**
 * The features this build implements and names in its hello. The protocol knows six (FEATURE_NAMES); a build names
 * only what it does, so a later Chess never sends this one a clock or a takeback it cannot run.
 */
export const OWN_FEATURES: readonly Feature[] = ["clock", "takeback", "rematch", "abort", "names", "withdraw"];

/**
 * A value as the broker takes it: strict JSON, made by a round trip through JSON. The broker refuses a value with an
 * `undefined` member (a JSON value has none), and a game record spread with `d: undefined` has one: its save and its
 * move were refused, so a move was never sent nor kept. JSON drops such a member, as it does here.
 */
function plain(value: unknown): MiniAppJson {
  return JSON.parse(JSON.stringify(value)) as MiniAppJson;
}

/** A game played alone on one device (both colours), under "local". */
export interface SavedLocal {
  v: 1;
  m: string[];
  /** The start date, "YYYY.MM.DD", set at the first move. */
  sd?: string;
}

const DATE = /^\d{4}\.\d\d\.\d\d$/;

/** A time as a PGN date, "YYYY.MM.DD", in local time. */
export function dateStamp(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear()).padStart(4, "0")}.${two(d.getMonth() + 1)}.${two(d.getDate())}`;
}

export type EndReason =
  | "checkmate"
  | "stalemate"
  | "repetition"
  | "fifty"
  | "material"
  | "limit"
  | "resign"
  | "agreed"
  | "time"
  | "timeMaterial"
  | "aborted"
  | "disputed";
export interface Ending {
  /** "*": no result (an aborted game, or clocks that disagree). */
  result: "1-0" | "0-1" | "1/2-1/2" | "*";
  why: EndReason;
}

/**
 * "toss": the automatic toss of version 1. "setup": no game, the new-game panel (version 2, or the contact away).
 * "invited": this side's invitation waits for the contact.
 */
export type Phase = "loading" | "alone" | "toss" | "setup" | "invited" | "playing" | "over" | "out-of-step";

export type Notice =
  | "invalid-move"
  | "bad-message"
  | "too-big"
  | "newer-version"
  | "bad-reveal"
  | "toss-restarted"
  | "out-of-step"
  | "peer-new-game"
  | "send-failed"
  | "declined"
  | "clock-off"
  | "taken-back"
  | "takeback-declined"
  | "draw-declined";

/** An invitation's terms, as the UI shows them. */
export interface Terms {
  /** [base s, increment s]; absent means unlimited. */
  tc?: TimeControl;
  /** A rematch of the last game. */
  rematch: boolean;
}

export interface View {
  phase: Phase;
  /** This side's colour in a chat game; undefined alone or before the toss. */
  me?: Colour;
  peerOpen: boolean;
  fen: string;
  turn: Colour;
  plies: number;
  lastMove?: LastMove;
  inCheck: boolean;
  end?: Ending;
  drawOffer?: "me" | "peer";
  /** This side may move now. */
  canMove: boolean;
  /** The protocol spoken with the contact (version 1 is Chess 1.0.2's). */
  mode: Mode;
  /** The contact's Chess version, from its client, while known. */
  peerVersion?: string;
  /** The features both sides named. */
  features: string[];
  /** This side's display name in this chat (the `name` permission), cleaned. */
  ownName?: string;
  /** The contact's display name, from its hello, while both named "names". */
  peerName?: string;
  /**
   * The contact's latest invitation, waiting for Accept or Decline. `playable` is false when its terms need a feature
   * both sides did not name (a clock, a rematch): Accept is then off.
   */
  invitation?: Terms & { playable: boolean };
  /** This side's invitation, waiting for the contact. */
  proposal?: Terms;
  /** The game's time control; absent means unlimited. */
  tc?: TimeControl;
  /** A timed game, the contact to move: no frame from its Chess for 10 s. */
  peerSilent?: boolean;
  /** The contact's time ran out while its Chess was away or silent: the claim goes when it is back (C8). */
  pendingClaim?: boolean;
  /** Our claim on the contact's time waits for its answer: no resign, no draw meanwhile (C7). */
  claiming?: boolean;
  /** The ply count the standing draw offer was made at. */
  drawAt?: number;
  /** This side may offer a draw now: one offer per own move. */
  canDraw?: boolean;
  /** A takeback asked: by this side ("me"), or by the contact, waiting for this side's answer ("peer"). */
  takeback?: "me" | "peer";
  /** This side may ask to take back its last move now (both named "takeback"; one ask per own move). */
  canTakeback?: boolean;
  /** Our takeback ask waits and may be taken back (both named "withdraw"). */
  canWithdraw?: boolean;
  /** Abort replaces Resign: before ply 2, both sides named "abort". */
  canAbort?: boolean;
  /** The game is over and is this side's last one: a rematch may be asked (it needs "rematch" named by both). */
  canRematch?: boolean;
  /** The contact's turn in a game going on: a premove may be queued (premove.ts). */
  canPremove?: boolean;
}

/** The clocks as the strips show them, in ms. The contact's running clock is an estimate (P - (now - ts)). */
export interface Clocks {
  w: number;
  b: number;
  /** The clock running now. */
  running?: Colour;
}

export type { LastMove };

export interface ControllerOptions {
  random?: Random;
  now?: () => number;
  /** How often our hello goes again while the contact's is awaited with the contact open; 0 never. */
  helloRetryMs?: number;
  /**
   * How long after a refused move, claim or sync (the contact still open) our state goes again by itself; 0 never. The
   * page's tick() does it sooner in a timed game, but it runs only while a timed game goes on.
   */
  retryMs?: number;
  /** A monotonic clock in ms (performance.now): what the clocks time by within a run. `now` is the wall clock. */
  mono?: () => number;
  /** The features this side names (tests make a Chess 2.0.0 with none). */
  features?: readonly Feature[];
}

const KEY_LOCAL = "local";
const RESYNC_GAP_MS = 1000;
/** At most one hello in answer a second, so a flood of hellos is not echoed. */
const HELLO_ANSWER_GAP_MS = 1000;
const HELLO_RETRY_MS = 3000;
const RETRY_MS = 2000;
/** How long after our move first went out an accept of the offer it cleared (dl) may still have crossed it. */
const LAPSE_MS = 5000;

const other = (c: Colour): Colour => (c === "w" ? "b" : "w");
/** The colour that made ply index i (white makes the even ones). */
const plyBy = (i: number): Colour => (i % 2 === 0 ? "w" : "b");
/** The index of `colour`'s last ply with `plies` on the board (negative when it has none): a takeback goes back to it. */
export const lastPlyOf = (colour: Colour, plies: number): number => (plyBy(plies - 1) === colour ? plies - 1 : plies - 2);

/** Plays one UCI ply on `chess`, or throws. The promotion piece must be given exactly when the move promotes. */
export function playUci(chess: Chess, uci: string): void {
  if (!UCI.test(uci)) throw new Error(`not a move: ${uci}`);
  const promotion = uci.length === 5 ? uci[4] : undefined;
  const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion });
  if ((move.promotion ?? undefined) !== promotion) {
    chess.undo();
    throw new Error(`promotion piece wrong in ${uci}`);
  }
}

/** A position from a list of plies, or null when one is illegal. */
export function replay(moves: string[]): Chess | null {
  const chess = new Chess();
  try {
    for (const m of moves) playUci(chess, m);
  } catch {
    return null;
  }
  return chess;
}

/** How the board ended the game, if it did. */
export function boardEnding(chess: Chess, plies: number): Ending | undefined {
  if (chess.isCheckmate()) return { result: chess.turn() === "w" ? "0-1" : "1-0", why: "checkmate" };
  if (chess.isStalemate()) return { result: "1/2-1/2", why: "stalemate" };
  if (chess.isInsufficientMaterial()) return { result: "1/2-1/2", why: "material" };
  // Draws by repetition and by the 50-move rule end the game at once, without a claim: simpler for a chat game.
  if (chess.isThreefoldRepetition()) return { result: "1/2-1/2", why: "repetition" };
  if (chess.isDrawByFiftyMoves()) return { result: "1/2-1/2", why: "fifty" };
  if (plies >= MAX_PLIES) return { result: "1/2-1/2", why: "limit" };
  return undefined;
}

/** True when a colour has only a king, a king and a bishop, or a king and a knight: it cannot mate (chess.com's rule). */
export function cannotMate(chess: Chess, colour: Colour): boolean {
  return cannotMatePieces(chess.board().flat().filter((sq) => sq && sq.color === colour).map((sq) => sq!.type));
}

function endingOf(chess: Chess, plies: number, x: GameEnd | undefined): Ending | undefined {
  if (x?.why === "resign") return { result: x.by === "w" ? "0-1" : "1-0", why: "resign" };
  if (x?.why === "agreed") return { result: "1/2-1/2", why: "agreed" };
  if (x?.why === "time") return cannotMate(chess, other(x.by)) ? { result: "1/2-1/2", why: "timeMaterial" } : { result: x.by === "w" ? "0-1" : "1-0", why: "time" };
  if (x?.why === "aborted") return { result: "*", why: "aborted" };
  if (x?.why === "disputed") return { result: "*", why: "disputed" };
  return boardEnding(chess, plies);
}

/**
 * The verbose history of `chess` when it is `before`'s position with one more ply, else null. chess.js's history()
 * takes back and replays every ply to name it (SAN and FEN each), so reading it whole at each move cost a long game
 * its whole length per ply (about 100 ms at 1500 plies in Chromium); here only the new ply is taken back and played
 * again. Every game starts from the initial position, so the move number and the turn give the ply count.
 */
function onePlyOn(chess: Chess, before: { fen: string; plies: number; moves: Move[] }): Move[] | null {
  if ((chess.moveNumber() - 1) * 2 + (chess.turn() === "b" ? 1 : 0) !== before.plies + 1) return null;
  const last = chess.undo();
  if (!last) return null;
  chess.move({ from: last.from, to: last.to, promotion: last.promotion });
  return last.before === before.fen ? [...before.moves, last] : null;
}

function lastMoveOf(move: Move): LastMove {
  const { from, to, san, colour, piece, captured, promotion, castle } = plyOf(move);
  const out: LastMove = { from, to, san, colour, piece };
  if (captured) out.captured = captured;
  if (promotion) out.promotion = promotion;
  if (castle) out.castle = castle;
  return out;
}

const isPrefix = (a: string[], b: string[]) => a.length <= b.length && a.every((m, i) => b[i] === m);

/** Two ends say the same. */
const sameEnd = (a: GameEnd, b: GameEnd) => a.why === b.why && ("by" in a ? a.by : undefined) === ("by" in b ? b.by : undefined);

/** A game record with no draw offer standing (nor one that lapsed with our move, `dl`). */
function noOffer(game: SavedGame): SavedGame {
  const next = { ...game };
  delete next.d;
  delete next.dn;
  delete next.dl;
  delete next.dt;
  return next;
}

/** A game record with our lapsed offer (dl) gone: the contact showed it holds the move that cleared it. */
const noLapse = (game: SavedGame): SavedGame => without(game, "dl", "dt");

/** A timed game's k, one entry per ply (a ply with none counts as no time spent). */
function alignedK(game: SavedGame): number[] {
  const tc = game.tc!;
  const k = (game.k ?? []).slice(0, game.m.length);
  while (k.length < game.m.length) k.push(timeBefore(tc, k, k.length) + incrementAt(tc, k.length));
  return k;
}

/** A game record with this k and clamp offset (none when 0), and the ply of the latest clamp. */
function withClock(game: SavedGame, clock: Pick<SavedGame, "k" | "ko" | "kj">): SavedGame {
  const next = without({ ...game, k: clock.k }, "ko", "kj");
  if (clock.ko) Object.assign(next, { ko: clock.ko }, clock.kj === undefined ? {} : { kj: clock.kj });
  return next;
}

/** A game record without these keys. */
function without(game: SavedGame, ...keys: (keyof SavedGame)[]): SavedGame {
  const next = { ...game };
  for (const key of keys) delete next[key];
  return next;
}

/** The terms of a flip or a game. */
const termsOf = (t: { tc?: TimeControl; r?: string }): { tc?: TimeControl; r?: string } => {
  const out: { tc?: TimeControl; r?: string } = {};
  if (t.tc) out.tc = t.tc;
  if (t.r) out.r = t.r;
  return out;
};

/** The contact's invitation, as it came. */
interface Invitation {
  c: string;
  a: string[];
  tc?: TimeControl;
  r?: string;
}

export class ChessController {
  private readonly api: MiniAppApi;
  private readonly random: Random;
  private readonly now: () => number;
  private readonly mono: () => number;
  private readonly own: readonly Feature[];
  private readonly negotiator: Negotiator;
  private inChat = false;
  private peerOpen = false;
  /** This side's display name, cleaned: only with the `name` permission. */
  private ownName: string | undefined;
  /** Our name went in a hello since the contact last opened. */
  private nameSent = false;
  private phaseLoaded = false;
  private game: SavedGame | null = null;
  private flip: SavedFlip | null = null;
  private prev: SavedPrev | null = null;
  private local: SavedLocal | null = null;
  /** The contact's latest invitation (version 2): only the latest is kept, so a flood replaces a card. */
  private invitation: Invitation | null = null;
  /** New game was pressed with a finished game here: the new-game panel shows, the old game stays until a new one. */
  private choosing = false;
  /** The peer's game id when the two sides hold different games. */
  private stepPeerGame: string | null = null;
  /** The games the toss of the game held now gave up (in memory): a sync about one of them is stale. */
  private gaveUp: string[] = [];
  private chess = new Chess();
  /** Every task in order; held until `start` has read the saved game, so what arrives meanwhile waits for it. */
  private queue: Promise<void>;
  private loaded!: () => void;
  private lastResync = -Infinity;
  private lastHelloAnswer = -Infinity;
  private readonly helloRetryMs: number;
  private readonly retryMs: number;
  private helloTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** An answer held back by the one-a-second limit: it goes when the second is up (one, however many came). */
  private answerTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly noticeListeners = new Set<(notice: Notice) => void>();
  private readonly unsubscribe: (() => void)[] = [];
  // ---- the clocks, in memory (what is kept is in the game record: k, tw, ts, pc, fl) ----
  /** The mono start of this side's timed turn (C2): set as it applies the contact's ply, or from tw after a reload. */
  private turnStart: number | undefined;
  /** ts in mono: when this side's last ply first went out (C4). */
  private tsMono: number | undefined;
  /** ts was set by a send in this run (not read back from wall time), so a round trip can be timed from it. */
  private tsLive = false;
  /** The round trip of this ply has been timed. */
  private sampled = false;
  /** Round trips, for the grace (C3). */
  private samples: number[] = [];
  /** The contact's latest ack: the ply count it holds, and when it came (mono). */
  private lastAck: { n: number; at: number } | null = null;
  /** When a frame about this game last came from the contact, or it opened (mono): for "isn't answering". */
  private heard = 0;
  private wasSilent = false;
  /** When this side last sent its state again for a silent contact (mono). */
  private lastSilentResync = -Infinity;
  /** When our claim last went (mono): it goes again while the contact acks without answering it. */
  private lastFlagSent = -Infinity;
  /** A move, flag, dispute or sync failed to go with the contact open: tick() sends our state again. */
  private retry = false;
  /** Sends from tick()'s resync: a refusal shows no notice (the first one did). */
  private quiet = false;
  private lastAckSent = -Infinity;
  /** The game the "clock looks off" notice was shown for: once per game. */
  private clockNoticed: string | null = null;
  /** The contact's takeback ask, by the ply count it goes back to, waiting for this side's answer. */
  private peerAsk: number | null = null;
  /** One takeback ask and one draw offer per own move, and an ask declined here is not shown again: "g:tb:n" keys. */
  private asked = "";
  private refused = "";
  private offered = "";
  /** Our ask that lapsed as the contact's Chess closed: an accept of it that was already on its way still counts. */
  private lapsedAsk: { n: number; tb: number; plies: number } | null = null;
  /**
   * Our ask that we took back: an accept that crossed the withdraw still wins, also after a move of ours made since
   * (that move is dropped with the plies taken back). Gone with the contact's next move, which no accept precedes.
   */
  private withdrawn: { n: number; tb: number } | null = null;
  /**
   * The contact's ask we accepted: the key of the game it left, and the plies we held before. A move the asker made
   * after withdrawing it, as our accept crossed the withdraw, is no fault, and its sync may hold that one ply more.
   */
  private accepted = { key: "", plies: 0 };
  /** When an ask declined here was declined again (its decline lost in a session gap). */
  private lastDeclineAgain = -Infinity;
  /** The last sync answered from onSync, and when: the same disagreement is answered at most once a second. */
  private lastSyncAnswer = { key: "", at: -Infinity };
  /** The takeback epoch whose lost accept we sent again, and when: ts moves once per epoch (C4). */
  private tbAnswer = { tb: -1, at: -Infinity };
  /** The game, epoch and ply count whose ply the contact lacked: ts moves for it once (C4). */
  private lackedKey = "";
  /**
   * What the board alone says, read once per position: chess.js replays the whole game for its history and for
   * repetition, and the board asks for the view and the targets on every press. Keyed by the Chess object and its FEN
   * (the move counters make every ply's FEN new), so a move, a load or a new game all start afresh without being
   * cleared by hand. What else the view reads (the phase, the peer, the offer) is read fresh every time.
   */
  private boardCache: {
    chess: Chess;
    fen: string;
    plies: number;
    moves: Move[];
    record?: GameHistory;
    last?: LastMove;
    ending?: Ending;
    inCheck: boolean;
    targets: Map<Square, { to: Square; promotion: boolean }[]>;
  } | null = null;

  constructor(api: MiniAppApi, options: ControllerOptions = {}) {
    this.api = api;
    this.random = options.random ?? cryptoRandom;
    this.now = options.now ?? (() => Date.now());
    this.mono = options.mono ?? (() => performance.now());
    this.own = options.features ?? OWN_FEATURES;
    this.negotiator = new Negotiator(this.own);
    this.helloRetryMs = options.helloRetryMs ?? HELLO_RETRY_MS;
    this.retryMs = options.retryMs ?? RETRY_MS;
    this.queue = new Promise<void>((resolve) => (this.loaded = resolve));
    // Listening from the first moment: the broker hands over an event once, as it comes, and one that came while the
    // app was still loading (the contact opening Chess, their first seek) would be lost, leaving this side waiting.
    this.unsubscribe.push(api.chat.on("message", (data) => void this.enqueue(() => this.receive(data))));
    this.unsubscribe.push(api.chat.on("peer", (peer) => void this.enqueue(() => this.peerChanged(peer))));
  }

  // ---------- life ----------

  /** Reads the context and the saved game, listens to the peer, and opens the conversation if the peer is open. */
  async start(): Promise<void> {
    const context = await this.api.context();
    this.inChat = context.inChat;
    this.ownName = (typeof context.name === "string" && cleanName(context.name)) || undefined;
    this.peerOpen = context.peer !== null;
    if (this.inChat) {
      this.game = readGame(await this.api.storage.get(KEY_GAME));
      this.flip = readFlip(await this.api.storage.get(KEY_FLIP));
      this.prev = readPrev(await this.api.storage.get(KEY_PREV));
      const chess = this.game && replay(this.game.m);
      if (!chess) this.game = null;
      this.chess = chess ?? new Chess();
      await this.restoreClocks();
    } else {
      const stored = await this.api.storage.get(KEY_LOCAL);
      const moves = this.readMoves(stored);
      const chess = replay(moves);
      this.chess = chess ?? new Chess();
      this.local = { v: 1, m: chess ? moves : [] };
      const sd = (stored as Partial<SavedLocal> | undefined)?.sd;
      if (chess && moves.length && typeof sd === "string" && DATE.test(sd)) this.local.sd = sd;
    }
    this.phaseLoaded = true;
    // The contact's Chess is open: this side opens the conversation before it reads what came meanwhile, so a hello
    // that arrived while loading is read in the mode this open sets.
    if (this.inChat && context.peer) await this.opened(context.peer.version);
    this.loaded();
    this.changed();
  }

  /** Stops listening. */
  stop(): void {
    for (const off of this.unsubscribe.splice(0)) off();
    this.clearHelloTimers();
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  /** Waits for every message received so far to be handled (for tests and for the UI after an action). */
  settled(): Promise<void> {
    return this.queue;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onNotice(listener: (notice: Notice) => void): () => void {
    this.noticeListeners.add(listener);
    return () => this.noticeListeners.delete(listener);
  }

  // ---------- what the UI reads ----------

  private position(): NonNullable<ChessController["boardCache"]> {
    const chess = this.chess;
    const fen = chess.fen();
    const cached = this.boardCache;
    if (cached && cached.chess === chess && cached.fen === fen) return cached;
    const history = (cached?.chess === chess && onePlyOn(chess, cached)) || chess.history({ verbose: true });
    const last = history[history.length - 1];
    const plies = history.length;
    const fresh = { chess, fen, plies, moves: history, last: last ? lastMoveOf(last) : undefined, ending: boardEnding(chess, plies), inCheck: chess.inCheck(), targets: new Map() };
    this.boardCache = fresh;
    return fresh;
  }

  private ended(): boolean {
    return Boolean(this.game && endingOf(this.chess, this.game.m.length, this.game.x));
  }

  /**
   * Whether an answer naming ply count `n` (none in version 1, as in 1.0.2) is to our offer that our own next move, the
   * last ply, cleared (`dl`): with a contact that names no takeback, that move clears it there too as it arrives, so the
   * contact could answer only before it, and an accept ended the game at `dl` on its side. Only while it may have
   * crossed the move: within LAPSE_MS of the move first going out (`dt`), and until a frame of the contact's shows it
   * holds the move (noLapse). Not after an end off the board, nor when the move ended the game on the board (a mate):
   * a move that ended the game is never dropped.
   */
  private lapsed(game: SavedGame, n: number | undefined): boolean {
    if (game.dl === undefined || game.x || (n ?? game.dl) !== game.dl || game.m.length !== game.dl + 1) return false;
    const since = game.dt === undefined ? -1 : this.now() - game.dt;
    return since >= 0 && since <= LAPSE_MS && !boardEnding(this.chess, game.m.length);
  }

  /** A frame of the contact's names our move after `dl` as held: the offer that move cleared can no longer be answered. */
  private heldLapse(game: SavedGame, plies: number): SavedGame {
    return game.dl !== undefined && plies === game.dl + 1 && game.m.length === plies ? noLapse(game) : game;
  }

  /**
   * Our takeback ask (q) waits for its answer. Meanwhile this side neither moves, resigns, aborts, flags itself nor
   * answers a draw: any of them could cross the contact's accept, and the two sides would hold different histories.
   * With a contact that names "withdraw", this side may take the ask back instead (withdrawTakeback).
   */
  private asking(): boolean {
    return this.game?.q !== undefined && !this.ended();
  }

  view(): View {
    const position = this.position();
    const plies = position.plies;
    const x = this.game?.x;
    const gameEnd: Ending | undefined = x ? endingOf(this.chess, plies, x) : position.ending;
    const end = this.inChat ? (this.game ? gameEnd : undefined) : position.ending;
    const mode = this.negotiator.mode;
    let phase: Phase;
    if (!this.phaseLoaded) phase = "loading";
    else if (!this.inChat) phase = "alone";
    // Out of step until a new game begins; New game opens the panel meanwhile, and the next seek gives up both games.
    else if (this.stepPeerGame && !this.choosing) phase = "out-of-step";
    else if (!this.game || this.flip || this.choosing) {
      if (mode === "v1" && this.peerOpen) phase = "toss";
      else phase = this.flip ? "invited" : "setup";
    } else if (!end && mode === "v1" && this.peerOpen && this.game.dv === 2) phase = "out-of-step";
    else phase = end ? "over" : "playing";
    // As in 1.0.2, the colour of the game held here, even while a new toss or invitation is going.
    const me = this.inChat ? this.game?.me : undefined;
    const turn = this.chess.turn();
    // Out of time on its own turn: the board is locked, and the flag goes (C6).
    // Our takeback ask waits for its answer: no move (it would cross the accept), though the clock runs.
    const canMove = !end && (phase === "alone" || (phase === "playing" && me === turn && (this.ownLeft() ?? 1) > 0 && !this.asking()));
    // The new-game panel is about the next game: the last one's end is not this side's news any more.
    const shownEnd = phase === "setup" || phase === "invited" ? undefined : end;
    const view: View = {
      phase,
      me,
      peerOpen: this.peerOpen,
      fen: position.fen,
      turn,
      plies,
      lastMove: position.last,
      inCheck: position.inCheck,
      end: shownEnd,
      drawOffer: this.inChat && !end && phase === "playing" ? this.game?.d : undefined,
      canMove,
      mode,
      features: this.negotiator.features,
    };
    if (this.negotiator.peerVersion) view.peerVersion = this.negotiator.peerVersion;
    if (this.ownName) view.ownName = this.ownName;
    if (this.has("names") && this.negotiator.peerName) view.peerName = this.negotiator.peerName;
    if (this.invitation && this.peerOpen) view.invitation = { ...termsOf(this.invitation), rematch: Boolean(this.invitation.r), playable: this.playable(this.invitation) };
    if (this.flip && phase === "invited") view.proposal = { ...termsOf(this.flip), rematch: Boolean(this.flip.r) };
    if (this.game?.tc && (phase === "playing" || phase === "over")) view.tc = this.game.tc;
    if (phase === "playing" && this.peerSilent()) view.peerSilent = true;
    if (phase === "playing" && this.game?.pc !== undefined && this.game.fl === undefined) view.pendingClaim = true;
    if (phase === "playing" && this.claiming()) view.claiming = true;
    const game = this.game;
    if (phase === "playing" && game) {
      const plies = game.m.length;
      const free = this.peerOpen && !view.claiming;
      if (view.drawOffer) view.drawAt = game.dn ?? plies;
      view.canDraw = free && !game.d && this.offered !== this.ownKey(game);
      if (game.q !== undefined) view.takeback = "me";
      else if (this.peerAsk !== null) view.takeback = "peer";
      const back = lastPlyOf(game.me, plies);
      view.canTakeback = free && back >= 0 && !view.takeback && this.has("takeback") && this.asked !== this.key(game, back);
      if (game.q !== undefined && free && this.has("withdraw")) view.canWithdraw = true;
      view.canAbort = plies < 2 && this.has("abort");
      view.canPremove = !end && me !== turn && !view.claiming;
    }
    view.canRematch = phase === "over" && Boolean(game && this.prev?.g === game.g);
    return view;
  }

  /** Whether both sides named a feature. */
  private has(feature: Feature): boolean {
    return this.negotiator.features.includes(feature);
  }

  /** A key for "once per own move": the game, its takeback epoch and a ply count. */
  private key(game: SavedGame, n: number): string {
    return `${game.g}:${game.tb ?? 0}:${n}`;
  }

  /** The key of this side's own moves so far: a draw offer goes once per own move. */
  private ownKey(game: SavedGame): string {
    return this.key(game, lastPlyOf(game.me, game.m.length));
  }

  /** Both clocks now, in a timed game in this chat; undefined otherwise. Read as often as the page likes. */
  clocks(): Clocks | undefined {
    const game = this.game;
    if (!this.inChat || !game?.tc || this.flip || this.choosing) return undefined;
    const [w, b] = clocksAfter(game.tc, alignedK(game));
    const out: Clocks = { w, b };
    if (this.ended()) {
      if (game.x?.why === "time") out[game.x.by] = 0;
      return out;
    }
    const n = game.m.length;
    if (!timedPly(n)) return out;
    const turn = this.chess.turn();
    if (turn === game.me) {
      out[turn] = Math.max(0, this.ownLeft() ?? out[turn]);
      out.running = turn;
    } else if (this.tsMono !== undefined) {
      // The contact's clock as this side can know it: its time before the move, less the time since our ply went.
      out[turn] = Math.max(0, out[turn] - (this.mono() - this.tsMono));
      out.running = turn;
    }
    return out;
  }

  /** The time each ply took, in ms (undefined for the untimed plies 0 and 1, and in an untimed game). */
  spent(): (number | undefined)[] {
    const game = this.game;
    if (!this.inChat || !game?.tc) return [];
    const k = alignedK(game);
    return game.m.map((_, i) => spentOn(game.tc!, k, i));
  }

  /** The game's time control and each ply's remaining time, for the PGN; undefined in an untimed game. */
  clockRecord(): { tc: TimeControl; k: number[] } | undefined {
    const game = this.game;
    return this.inChat && game?.tc ? { tc: game.tc, k: alignedK(game) } : undefined;
  }

  /** Every ply so far, in SAN ("e4", "Nf3", "O-O"). */
  history(): string[] {
    return [...this.record().sans];
  }

  /** The game's moves, positions and captures (history.ts), made once per position. */
  record(): GameHistory {
    const position = this.position();
    position.record ??= historyOf(position.moves);
    return position.record;
  }

  /** The day the game started ("YYYY.MM.DD"), when known: a game from Chess 1.0.2 has none. */
  startDate(): string | undefined {
    const sd = this.inChat ? this.game?.sd : this.local?.sd;
    return sd && DATE.test(sd) ? sd : undefined;
  }

  /** The board as chess.js gives it, rank 8 first. */
  board(): ReturnType<Chess["board"]> {
    return this.chess.board();
  }

  /** Where the piece on `square` may go now, if this side may move it. */
  targets(square: Square): { to: Square; promotion: boolean }[] {
    if (!this.view().canMove) return [];
    const cache = this.position().targets;
    const known = cache.get(square);
    if (known) return known;
    const seen = new Map<Square, boolean>();
    for (const m of this.chess.moves({ square, verbose: true })) seen.set(m.to, seen.get(m.to) || Boolean(m.promotion));
    const targets = [...seen].map(([to, promotion]) => ({ to, promotion }));
    cache.set(square, targets);
    return targets;
  }

  // ---------- this side's actions ----------

  /**
   * Plays a move of this side's. False when it is not this side's turn or not legal. The contact's Chess may be
   * closed: the move is saved and goes in the sync when it opens.
   */
  move(from: Square, to: Square, promotion?: "q" | "r" | "b" | "n"): Promise<boolean> {
    return this.enqueue(async () => {
      if (this.inChat && this.asking()) return false;
      // Out of time: no move, the flag (C6).
      if (this.ownOut()) {
        await this.selfFlag();
        return false;
      }
      if (!this.view().canMove) return false;
      const left = this.ownLeft();
      const uci = `${from}${to}${promotion ?? ""}`;
      try {
        playUci(this.chess, uci);
      } catch {
        return false;
      }
      if (!this.inChat) {
        this.local = { v: 1, m: [...(this.local?.m ?? []), uci], sd: this.local?.m.length ? this.local.sd : dateStamp(this.now()) };
        await this.api.storage.set(KEY_LOCAL, plain(this.local));
        this.changed();
        return true;
      }
      const game = this.game!;
      const n = game.m.length;
      let next = this.moved(game, game.me, uci);
      let t: number | undefined;
      if (game.tc) {
        // This side's own measure (C2): its time before the move less the time its turn took, plus the increment.
        const k = alignedK(game);
        t = timedPly(n) ? Math.min(2 ** 31 - 1, Math.max(0, Math.round((left ?? 0) + incrementAt(game.tc, n)))) : undefined;
        k[n] = t ?? baseMs(game.tc);
        next = { ...without(next, "tw", "ts", "pc"), k };
        this.turnStart = undefined;
        this.tsMono = undefined;
      }
      this.game = next;
      await this.saveGame();
      this.changed();
      const sent = await this.send({ k: "move", g: game.g, n, m: uci, ...(t === undefined ? {} : { t }) });
      if (sent) {
        await this.plySent(false);
        await this.lapseSent();
      }
      return true;
    });
  }

  /** Resigns the game in this chat. */
  resign(): Promise<void> {
    return this.enqueue(async () => {
      const view = this.view();
      if (view.phase !== "playing" || !this.game || this.claiming() || this.asking()) return;
      if (await this.flagFirst()) return;
      this.game = { ...noOffer(this.game), x: { why: "resign", by: this.game.me } };
      await this.saveGame();
      this.changed();
      await this.send({ k: "resign", g: this.game.g });
    });
  }

  /** Offers a draw, or accepts the peer's standing offer. */
  offerDraw(): Promise<void> {
    return this.enqueue(async () => {
      if (this.view().phase !== "playing" || !this.peerOpen || !this.game || this.game.d === "me" || this.claiming()) return;
      if (await this.flagFirst()) return;
      if (this.game.d === "peer") return this.answerDrawNow(true);
      // One offer per own move.
      if (this.offered === this.ownKey(this.game)) return;
      this.offered = this.ownKey(this.game);
      const n = this.game.m.length;
      this.game = { ...this.game, d: "me", dn: n };
      await this.saveGame();
      this.changed();
      await this.send({ k: "draw", g: this.game.g, o: "offer", n });
    });
  }

  /** Accepts or declines the peer's draw offer. */
  answerDraw(accept: boolean): Promise<void> {
    return this.enqueue(() => this.answerDrawNow(accept));
  }

  /**
   * Asks the contact to take back this side's last move: one ply, or two when the contact already replied. The ask (q)
   * is kept until it is answered, and goes again when the contact opens Chess; any move lets it lapse.
   */
  takeback(): Promise<void> {
    return this.enqueue(async () => {
      const game = this.game;
      if (!game || !this.view().canTakeback) return;
      if (await this.flagFirst()) return;
      const n = lastPlyOf(game.me, game.m.length);
      this.asked = this.key(game, n);
      this.game = { ...game, q: n };
      this.lapsedAsk = null;
      this.withdrawn = null;
      await this.saveGame();
      this.changed();
      await this.send({ k: "takeback", g: game.g, n, o: "ask", h: game.m.length });
    });
  }

  /**
   * Takes our waiting takeback ask back (both named "withdraw"), so a contact that leaves it unanswered cannot hold
   * this side still while its clock runs. Play goes on at once; an accept that crossed the withdraw still wins.
   */
  withdrawTakeback(): Promise<void> {
    return this.enqueue(async () => {
      const game = this.game;
      if (!game || !this.view().canWithdraw) return;
      const n = game.q!;
      this.withdrawn = { n, tb: game.tb ?? 0 };
      this.game = without(game, "q");
      await this.saveGame();
      this.changed();
      await this.send({ k: "takeback", g: game.g, n, o: "withdraw" });
    });
  }

  /** Accepts or declines the contact's takeback ask. */
  answerTakeback(accept: boolean): Promise<void> {
    return this.enqueue(async () => {
      const game = this.game;
      const n = this.peerAsk;
      if (!game || n === null || this.view().phase !== "playing" || this.claiming()) return;
      this.peerAsk = null;
      if (accept) {
        await this.takeBack(n);
        this.accepted = { key: this.key(this.game!, n), plies: game.m.length };
      } else {
        this.refused = this.key(game, n);
        this.changed();
      }
      await this.send({ k: "takeback", g: game.g, n, o: accept ? "accept" : "decline" });
      if (accept) await this.plySent(false);
    });
  }

  /** Aborts the game before ply 2 (both named "abort"): no result. The contact learns it from our sync. */
  abort(): Promise<void> {
    return this.enqueue(async () => {
      const view = this.view();
      if (view.phase !== "playing" || !view.canAbort || !this.game || this.asking()) return;
      this.game = { ...without(noOffer(this.game), "q", "tw"), x: { why: "aborted" } };
      this.turnStart = undefined;
      await this.saveGame();
      this.changed();
      await this.sendSync();
    });
  }

  /**
   * Asks for a rematch of the game that just ended: an invitation with the same time control and r = that game, so
   * each side takes the other colour (deal2 with 'prev'). One at a time: the invitation is this side's toss.
   */
  rematch(): Promise<void> {
    return this.enqueue(async () => {
      const game = this.game;
      if (!game || !this.view().canRematch) return;
      const terms = { ...termsOf({ tc: game.tc }), r: game.g };
      if (!this.playable(terms)) return;
      await this.startToss(this.giveUp(), terms);
    });
  }

  /**
   * Starts a new game. Alone, at once. In a chat with Chess 1.0.2 (version 1), a new toss at once, as 1.0.2 does. In
   * version 2, or while the contact is away, the new-game panel: the game starts when an invitation is accepted.
   */
  newGame(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.inChat) {
        this.chess = new Chess();
        this.local = { v: 1, m: [] };
        await this.api.storage.set(KEY_LOCAL, plain(this.local));
        this.changed();
        return;
      }
      const view = this.view();
      if (view.phase === "playing") return; // resign first
      if (this.negotiator.mode === "v1" && this.peerOpen) return this.startToss(this.giveUp());
      // The contact's game, when the two differ, stays known until a new game begins: the invitation gives it up too.
      this.choosing = true;
      this.changed();
    });
  }

  /**
   * Invites the contact to a game with these terms (version 2, or while the contact is away). Kept under "flip", so
   * it goes when the contact opens Chess, and survives a reload with the same terms. A timed game needs "clock" named
   * by both sides.
   */
  invite(tc?: TimeControl): Promise<void> {
    return this.enqueue(async () => {
      if (!this.inChat) return;
      const terms = tc ? { tc } : {};
      if (!this.playable(terms)) return;
      const phase = this.view().phase;
      if (phase !== "setup" && phase !== "invited") return;
      if (this.negotiator.mode === "v1" && this.peerOpen) return;
      if (this.flip && !this.flip.peer && sameTerms(this.flip, terms)) return; // already invited with these terms
      await this.startToss(this.giveUp(), terms);
    });
  }

  /**
   * The clocks' periodic work, called by the page a few times a second in a timed game (and by tests, which drive the
   * time): the flag when this side's time is up (C6), the ack every 2 s on its own turn (C3, C4), "isn't answering",
   * and the pending claim while the contact is away (C8). Nothing is saved here but a flag or a pending claim.
   */
  tick(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.inChat || !this.game?.tc || this.flip || this.choosing) return;
      // A move, claim, answer or sync refused with the contact open (a held session): our state goes again.
      if (this.retry && this.peerOpen) {
        this.retry = false;
        if (!(await this.resync(true))) this.retry = true;
      }
      const game = this.game;
      if (!game?.tc || this.ended()) return;
      const n = game.m.length;
      if (this.chess.turn() === game.me) {
        // With our takeback ask waiting, no flag of our own: it could cross the accept. The contact claims instead (C7).
        if (this.ownOut() && !this.asking()) return this.selfFlag();
        if (timedPly(n) && this.peerOpen && this.mono() - this.lastAckSent >= ACK_EVERY_MS) await this.sendAck();
        return;
      }
      const silent = this.peerSilent();
      if (silent !== this.wasSilent) {
        this.wasSilent = silent;
        this.changed();
      }
      // Silent with both open: a frame may have been lost. Our sync (with our ply) and an unanswered claim go again at
      // once and every SILENT_MS while it lasts, so neither side waits for a reopen (C8).
      if (!silent) this.lastSilentResync = -Infinity;
      else if (this.mono() - this.lastSilentResync >= SILENT_MS && (await this.resync(true))) this.lastSilentResync = this.mono();
      // The contact's time is up by this side's estimate, and no proof can come (C8): the claim waits for its return.
      if (timedPly(n) && game.fl === undefined && game.pc === undefined && this.tsMono !== undefined && (!this.peerOpen || silent)) {
        if (this.mono() - this.tsMono > timeBefore(game.tc, alignedK(game), n) + this.grace()) {
          this.game = { ...game, pc: n };
          await this.saveGame();
          this.changed();
        }
      }
    });
  }

  /** Accepts the contact's invitation: our seek with the same terms, then the reveal. */
  acceptInvitation(): Promise<void> {
    return this.enqueue(async () => {
      const invitation = this.invitation;
      if (!invitation || !this.peerOpen || this.negotiator.mode !== "v2") return;
      // Terms this build cannot play (a clock, a rematch both sides did not name) are never accepted.
      if (!this.playable(invitation)) return;
      if (this.game && !this.ended() && !this.choosing && !invitation.a.includes(this.game.g)) return;
      this.invitation = null;
      this.flip = { v: 2, salt: newSalt(this.random), dv: 2, a: this.giveUp(), peer: invitation.c, ...termsOf(invitation) };
      await this.api.storage.set(KEY_FLIP, plain(this.flip));
      this.changed();
      await this.send({ k: "seek", c: commitment(this.flip.salt), a: this.flip.a, ...termsOf(this.flip) });
      await this.send({ k: "reveal", s: this.flip.salt, c: invitation.c });
    });
  }

  /** Declines the contact's invitation: both sides go back to the new-game panel. */
  declineInvitation(): Promise<void> {
    return this.enqueue(async () => {
      const invitation = this.invitation;
      if (!invitation) return;
      this.invitation = null;
      this.changed();
      await this.send({ k: "decline", c: invitation.c });
    });
  }

  // ---------- protocol ----------

  /** The contact's Chess opened: decide the protocol, and open the conversation. */
  private async opened(version: string | undefined): Promise<void> {
    const { sendHello, reply, sendOpening } = this.negotiator.open(version);
    this.nameSent = false;
    this.changed();
    if (sendHello) await this.sendHello(reply);
    else await this.sendName();
    if (sendOpening) await this.openV2();
    else if (!sendHello) await this.openV1();
    this.scheduleHello();
  }

  /**
   * Our hello. As an answer (`re: 1`), at most once a second: one asked for sooner is held back (false) and goes, with
   * the opening, when the second is up, so a flood of hellos gets one answer a second and a real reopen still gets one.
   */
  private async sendHello(reply: boolean): Promise<boolean> {
    if (reply) {
      const wait = this.lastHelloAnswer + HELLO_ANSWER_GAP_MS - this.now();
      if (wait > 0) {
        this.answerTimer ??= setTimeout(() => {
          this.answerTimer = undefined;
          void this.enqueue(async () => {
            if (!this.peerOpen || this.negotiator.mode !== "v2") return;
            this.lastHelloAnswer = this.now();
            await this.send(this.hello(true));
            await this.openV2();
          });
        }, wait);
        return false;
      }
      this.lastHelloAnswer = this.now();
    }
    await this.send(this.hello(reply));
    return true;
  }

  /**
   * Our hello. It carries our name (n) only to a contact that shows names. Once its hello is in (since it last
   * opened), that is whether it named "names", and nothing else. Before that (our first hello and its retries, a
   * reload) only its version can say: NAMES_SINCE or later. A 2.2.0 contact never gets it.
   */
  private hello(reply: boolean): Message {
    const { mode, peerFeatures, peerVersion } = this.negotiator;
    const names = mode === "v2" ? peerFeatures.includes("names") : (compareVersions(peerVersion, NAMES_SINCE) ?? -1) >= 0;
    const n = names && this.own.includes("names") ? this.ownName : undefined;
    if (n) this.nameSent = true;
    return { k: "hello", pv: VERSION, f: [...this.own], ...(n ? { n } : {}), ...(reply ? { re: 1 as const } : {}) };
  }

  /**
   * The contact's hello named "names" but ours went without our name (its version said less): it goes now, as an
   * answer (re: 1), which is never answered back.
   */
  private async sendName(): Promise<void> {
    if (this.ownName && !this.nameSent && this.has("names")) await this.send(this.hello(true));
  }

  private clearHelloTimers(): void {
    clearTimeout(this.helloTimer);
    clearTimeout(this.answerTimer);
    this.helloTimer = undefined;
    this.answerTimer = undefined;
  }

  /** While the contact's hello is awaited with the contact open, ours goes again every few seconds (one may be lost). */
  private scheduleHello(): void {
    clearTimeout(this.helloTimer);
    this.helloTimer = undefined;
    if (this.helloRetryMs <= 0 || !this.peerOpen || !this.negotiator.holding) return;
    this.helloTimer = setTimeout(() => {
      this.helloTimer = undefined;
      void this.enqueue(async () => {
        if (!this.peerOpen || !this.negotiator.holding) return;
        await this.sendHello(false);
        this.scheduleHello();
      });
    }, this.helloRetryMs);
  }

  /**
   * What Chess 1.0.2 tells a peer that just opened, exactly: the toss it has going, or its game, or a new toss. An
   * invitation with terms 1.0.2 cannot play is dropped first.
   */
  private async openV1(): Promise<void> {
    this.invitation = null;
    // Terms 1.0.2 cannot play, or a toss revealed for deal 2 (that salt is known now): dropped.
    if (this.flip && (this.flip.tc || this.flip.r || (this.flip.dv === 2 && this.flip.peer))) {
      this.flip = null;
      await this.api.storage.delete(KEY_FLIP);
    }
    if (this.flip) {
      await this.dealFor(1);
      return void (await this.send({ k: "seek", c: commitment(this.flip.salt), a: this.flip.a }));
    }
    if (this.game && !this.choosing) return this.sendSync();
    await this.startToss(this.giveUp());
  }

  /** Version 2's opening, once both hellos are out: the game (so the contact catches up), and the invitation. */
  private async openV2(): Promise<void> {
    if (this.game) await this.sendSync();
    // Our takeback ask, still unanswered (we reloaded since). It names the plies we hold: a move of the contact's that
    // we have not seen yet makes it stale there.
    if (this.game?.q !== undefined && !this.ended()) await this.send({ k: "takeback", g: this.game.g, n: this.game.q, o: "ask", h: this.game.m.length });
    await this.openClocks();
    if (!this.flip) return;
    await this.dealFor(2);
    await this.send({ k: "seek", c: commitment(this.flip.salt), a: this.flip.a, ...termsOf(this.flip) });
  }

  /**
   * The flip's seek is about to go in this envelope: until the peer's commitment is held, the toss is for that
   * envelope's deal (the seek is all the other side sees of it). Once it is held, the deal is fixed.
   */
  private async dealFor(dv: 1 | 2): Promise<void> {
    if (!this.flip || this.flip.peer || this.flip.dv === dv) return;
    this.flip = { ...this.flip, dv };
    await this.api.storage.set(KEY_FLIP, plain(this.flip));
  }

  private async peerChanged(peer: MiniAppPeerEvent): Promise<void> {
    this.peerOpen = peer.open;
    this.heard = this.mono();
    if (!peer.open) {
      this.retry = false; // the contact's next open brings our state anyway
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.invitation = null; // it comes again with the contact's next open
      this.peerAsk = null; // so does a takeback ask
      this.negotiator.close();
      this.clearHelloTimers();
      // Our takeback ask lapses: the contact forgot it as it closed, and this side may play on while it is away.
      const game = this.game;
      if (game?.q !== undefined && !this.ended()) {
        this.lapsedAsk = { n: game.q, tb: game.tb ?? 0, plies: game.m.length };
        this.game = without(game, "q");
        await this.saveGame();
      }
    }
    this.changed();
    if (peer.open) await this.opened(peer.version);
  }

  private async receive(data: MiniAppJson): Promise<void> {
    const parsed = parseMessage(data);
    if (!parsed.ok) {
      this.notice(parsed.reason === "too-big" ? "too-big" : parsed.reason === "newer-version" ? "newer-version" : "bad-message");
      return;
    }
    const { message, v } = parsed;
    const decision = this.negotiator.receive(v, message.k, message.k === "hello" ? message : undefined);
    // A hello can bring a name or other features with the mode unchanged: the page is drawn again.
    if (decision.changed || message.k === "hello") this.changed();
    // An answer held back by the one-a-second limit takes its opening with it later, unless the mode just changed.
    const answered = decision.sendHello ? await this.sendHello(true) : false;
    if (message.k === "hello" && message.re) await this.sendName();
    if (decision.sendOpening && (answered || decision.changed)) await (this.negotiator.mode === "v1" ? this.openV1() : this.openV2());
    if (!decision.handle) return;
    // A version 1 frame about a dv:2 game cannot be: the two sides disagree on the protocol.
    if (v === 1 && "g" in message && this.game?.dv === 2 && message.g === this.game.g) return this.outOfStep(message.g);
    switch (message.k) {
      case "hello":
        return;
      case "seek":
        if (v === 1) {
          // In version 2, a version 1 seek is the contact's toss from before it read our hello (a version misread):
          // taken only as an answer to an unlimited invitation of ours whose toss is not under way, and then for deal 1.
          const flip = this.flip;
          const answers = Boolean(flip && !flip.peer && !flip.tc && !flip.r);
          return this.negotiator.mode === "v1" || answers ? this.onSeekV1(message.c, message.a) : undefined;
        }
        return this.onSeekV2(message);
      case "decline":
        return this.onDecline(message.c);
      case "reveal":
        return this.onReveal(message.s, message.c);
      case "move":
        return this.onMove(message.g, message.n, message.m, message.t);
      case "sync":
        return this.onSync(v, message);
      case "resign":
        return this.onResign(message.g);
      case "draw":
        return this.onDraw(message.g, message.o, v === 2 ? message.n : undefined);
      case "ack":
        return this.onAck(message.g, message.n);
      case "flag":
        return this.onFlag(message.g, message.n, message.by);
      case "dispute":
        return this.onDispute(message.g, message.n);
      case "takeback":
        return this.onTakeback(message.g, message.n, message.o, message.h);
    }
  }

  /** Chess 1.0.2's toss, unchanged: a seek answered at once with our own seek and the reveal. */
  private async onSeekV1(peerCommit: string, abandons: string[]): Promise<void> {
    const game = this.game;
    const over = game ? this.ended() : true;
    // A game still on stays on unless the peer gives it up: the peer probably lost it, and our sync brings it back.
    if (game && !over && !this.flip && !abandons.includes(game.g)) return this.sendSync();
    if (this.flip && commitment(this.flip.salt) === peerCommit) return this.notice("bad-message");
    // A seek already answered, again (the peer reloaded, or both started at once): the reveal again, nothing new.
    if (this.flip && this.flip.peer === peerCommit) return void (await this.send({ k: "reveal", s: this.flip.salt, c: peerCommit }));
    if (!this.flip || this.flip.peer) {
      // No toss yet, or the peer tossed again after it saw our salt: a fresh salt, since a known one would let it choose.
      if (this.flip) this.notice("toss-restarted");
      else if (game && !over) this.notice("peer-new-game");
      const give = this.flip?.a ?? (game && !over ? [game.g] : []);
      this.flip = { v: 2, salt: newSalt(this.random), dv: 1, a: give, peer: peerCommit };
    } else {
      this.flip = { ...this.flip, dv: 1, peer: peerCommit };
    }
    await this.api.storage.set(KEY_FLIP, plain(this.flip));
    this.changed();
    // Our seek again before the reveal: the peer can check a reveal only against a commitment it has.
    await this.send({ k: "seek", c: commitment(this.flip.salt), a: this.flip.a });
    await this.send({ k: "reveal", s: this.flip.salt, c: peerCommit });
  }

  /**
   * Version 2: a seek is an invitation. With the same terms as our own open invitation it is the contact accepting
   * it, and the toss goes on as in version 1; otherwise it is shown, and only the latest one.
   */
  private async onSeekV2(seek: Extract<Message, { k: "seek" }>): Promise<void> {
    const game = this.game;
    const over = game ? this.ended() : true;
    if (game && !over && !this.flip && !this.choosing && !seek.a.includes(game.g)) return this.sendSync();
    if (this.flip && commitment(this.flip.salt) === seek.c) return this.notice("bad-message");
    // A rematch of a game this side does not hold as its last one, or with other terms: nothing to deal colours
    // from, so it is declined.
    if (seek.r && (this.prev?.g !== seek.r || !sameTerms({ tc: this.prev.tc }, { tc: seek.tc }))) return void (await this.send({ k: "decline", c: seek.c }));
    const flip = this.flip;
    if (flip && flip.peer === seek.c) return void (await this.send({ k: "reveal", s: flip.salt, c: seek.c }));
    if (flip && sameTerms(flip, seek)) {
      if (flip.peer) {
        // The contact tossed again after it saw our salt: a fresh salt, since a known one would let it choose.
        this.notice("toss-restarted");
        this.flip = { ...flip, salt: newSalt(this.random), dv: 2, peer: seek.c };
      } else this.flip = { ...flip, dv: 2, peer: seek.c };
      this.invitation = null;
      await this.api.storage.set(KEY_FLIP, plain(this.flip));
      this.changed();
      await this.send({ k: "seek", c: commitment(this.flip.salt), a: this.flip.a, ...termsOf(this.flip) });
      await this.send({ k: "reveal", s: this.flip.salt, c: seek.c });
      return;
    }
    if (flip?.peer) {
      // We had revealed against another seek of the contact's: that salt is known now, so it is never used again.
      this.flip = null;
      await this.api.storage.delete(KEY_FLIP);
    }
    if (game && !over && !this.choosing) this.notice("peer-new-game");
    const invitation: Invitation = { c: seek.c, a: [...seek.a], ...termsOf(seek) };
    this.invitation = invitation;
    this.changed();
  }

  private async onDecline(c: string): Promise<void> {
    if (!this.flip || commitment(this.flip.salt) !== c) return;
    this.flip = null;
    await this.api.storage.delete(KEY_FLIP);
    this.choosing = Boolean(this.game);
    this.notice("declined");
    this.changed();
  }

  private async onReveal(peerSalt: string, answering: string): Promise<void> {
    // A reveal for an older toss of ours, or with no toss going: stale, nothing to do.
    if (!this.flip || answering !== commitment(this.flip.salt) || !this.flip.peer) return;
    if (commitment(peerSalt) !== this.flip.peer) return this.notice("bad-reveal");
    // The deal the toss is for, whatever envelope the reveal came in.
    if (this.flip.dv === 1) {
      if (this.flip.tc || this.flip.r) return;
      const { g, me } = deal(this.flip.salt, peerSalt);
      return this.begin({ v: 2, g, me, s: [this.flip.salt, peerSalt], dv: 1, m: [], sd: dateStamp(this.now()) });
    }
    const terms = termsOf(this.flip);
    if (terms.r && this.prev?.g !== terms.r) return this.notice("bad-message");
    const { g, me } = deal2(this.flip.salt, peerSalt, terms, terms.r ? this.prev!.me : undefined);
    await this.begin({ v: 2, g, me, s: [this.flip.salt, peerSalt], dv: 2, m: [], sd: dateStamp(this.now()), ...terms });
  }

  private async onMove(g: string, n: number, uci: string, t: number | undefined): Promise<void> {
    if (!this.game || this.game.g !== g || this.flip) return void (await this.resync());
    const game = this.game;
    // A repeat of a ply we hold: an honest resend, and a sign of life.
    if (n < game.m.length && game.m[n] === uci) return void (this.heard = this.mono());
    // Our claim stands at this ply: the move that crossed it stays unapplied, and goes with the claimed side's answer
    // (C7: either answer ends the game at this ply).
    if (game.tc && game.fl === n && n === game.m.length && !game.x) {
      this.heard = this.mono();
      return;
    }
    const end = this.ended();
    if (end || n !== game.m.length || this.chess.turn() !== other(game.me)) {
      // A move that crossed our resignation or abort is no fault of the contact's: our sync tells it. Nor is one the
      // contact made after withdrawing the ask our accept crossed: our sync takes it back there.
      if (!game.x && n !== this.crossedMove(game)) this.notice("invalid-move");
      return void (await this.resync());
    }
    try {
      playUci(this.chess, uci);
    } catch {
      this.notice("invalid-move");
      return void (await this.resync());
    }
    // Signs of life for "isn't answering" are only frames that pass their checks: a stream of wrong ones hides nothing.
    this.heard = this.mono();
    let next = this.moved(game, other(game.me), uci);
    if (game.tc) {
      // The move frame is itself a proof: it left within one-way latency of its arrival (C4).
      const clock = this.contactPly(game, n, t, this.tsMono === undefined ? undefined : this.mono() - this.tsMono);
      if (!clock) {
        this.chess.undo();
        return this.claim(n);
      }
      next = this.myTurn(withClock(next, clock));
      // The ack goes before the save: it is what the contact times its own move by.
      await this.sendAck(next);
    }
    this.game = next;
    await this.saveGame();
    this.changed();
  }

  /**
   * The contact's ply n, checked against this side's view of its clock (C5): the k with the contact's time after it,
   * or null when that view is at or below 0, or the proof is past its time (a claim, never a refusal). `E` is the
   * observer bound when there is a proof.
   */
  private contactPly(game: SavedGame, n: number, t: number | undefined, E: number | undefined): Pick<SavedGame, "k" | "ko" | "kj"> | null {
    const tc = game.tc!;
    const k = alignedK(game);
    const ko = game.ko ?? 0;
    if (!timedPly(n)) {
      k[n] = baseMs(tc);
      return { k, ko: game.ko, kj: game.kj };
    }
    const P = timeBefore(tc, k, n);
    const I = incrementAt(tc, n);
    const G = this.grace();
    // Read less an earlier clamp: the contact's own clock stands that much above our view of it.
    const reported = t === undefined ? P + I : t - ko;
    const { view, clamped } = checkReported(reported, P, I, E, G);
    // Once per game, also across a reload: a clamp before this one left ko above 0.
    if (clamped && !ko) this.clockOff(game.g);
    if (mayClaim(E, P, G, view)) return null;
    k[n] = Math.max(0, view);
    const more = Math.min(2 ** 31 - 1, ko + Math.max(0, reported - k[n]));
    return { k, ko: more > 0 ? more : undefined, kj: more > ko ? n : game.kj };
  }

  /** The contact's ply is applied: this side's turn starts now (C2), and our ply's bound is done with. */
  private myTurn(game: SavedGame): SavedGame {
    this.turnStart = this.mono();
    this.tsMono = undefined;
    this.lastAck = null;
    return { ...without(game, "ts", "pc"), tw: this.now() };
  }

  /**
   * The game with `mover`'s ply played. A takeback asked lapses on any move. A draw offer stands through its own
   * side's move and lapses when the other side moves instead of answering (with a contact on 2.2.0 or later, which
   * names "takeback"); with an older one, any move clears it, as in Chess 1.0.2. Our own offer cleared so by our own
   * move is kept as `dl`, its ply count, until the next move: an accept of it that crossed this move still counts
   * (lapsed), within the time from `dt`, set when the move first goes out (lapseSent).
   */
  private moved(game: SavedGame, mover: Colour, uci: string): SavedGame {
    // The contact's ask, not taken: never shown again, also if the frame came again.
    if (this.peerAsk !== null) this.refused = this.key(game, this.peerAsk);
    this.peerAsk = null;
    this.lapsedAsk = null;
    // The contact moved, so it did not accept our withdrawn ask: none can come for it now.
    if (mover !== game.me) this.withdrawn = null;
    const offerer = game.d === "me" ? game.me : game.d === "peer" ? other(game.me) : undefined;
    const out = { ...(offerer === mover && this.has("takeback") ? without(game, "q") : noOffer(without(game, "q"))), m: [...game.m, uci] };
    if (offerer === mover && mover === game.me && !out.d) out.dl = game.m.length;
    return out;
  }

  /** Our claim on the contact's time at ply count n (C7): the crossing move, if any, stays unapplied. */
  private async claim(n: number): Promise<void> {
    const game = this.game!;
    this.game = { ...without(game, "pc"), fl: n };
    await this.saveGame();
    this.changed();
    await this.sendClaim(game, n);
  }

  /** Our claim on the contact's time at ply count n goes (again). */
  private async sendClaim(game: SavedGame, n: number): Promise<void> {
    this.lastFlagSent = this.mono();
    await this.send({ k: "flag", g: game.g, n, by: other(game.me) });
  }

  /**
   * The game a sync's salts and terms make under deal `dv`, from this side's point of view; null when its g is not
   * that. Deal 2 never comes in a version 1 frame (that envelope cannot carry its terms).
   */
  private dealOf(v: Envelope, sync: Extract<Message, { k: "sync" }>, dv: 1 | 2): { g: string; me: Colour } | null {
    const [theirSalt, mySalt] = sync.s;
    try {
      if (dv === 1) {
        if (sync.tc || sync.r) return null;
        const dealt = deal(mySalt, theirSalt);
        return dealt.g === sync.g ? dealt : null;
      }
      if (v === 1) return null;
      const terms = termsOf(sync);
      // A rematch's id does not depend on the colours: the colours come from the game before, when adopted.
      const prevColour = terms.r ? (this.prev?.g === terms.r ? this.prev.me : "w") : undefined;
      const dealt = deal2(mySalt, theirSalt, terms, prevColour);
      return dealt.g === sync.g ? dealt : null;
    } catch {
      return null;
    }
  }

  private async onSync(v: Envelope, sync: Extract<Message, { k: "sync" }>): Promise<void> {
    const { g, m: moves, x } = sync;
    const [theirSalt, mySalt] = sync.s;
    const same = this.game && this.game.g === g && this.game.s[0] === mySalt && this.game.s[1] === theirSalt;
    if (same && !this.dealOf(v, sync, this.game!.dv)) return this.notice("bad-message");
    if (!same) {
      // Adopt only a game this side's own salt made: the toss it had going, with its terms, under the deal that toss is
      // for. A sync naming the other deal of the same salts starts nothing: no side picks the better of two deals.
      const flip = this.flip;
      if (flip && flip.salt === mySalt && flip.peer === commitment(theirSalt)) {
        const dealt = sameTerms(flip, sync) ? this.dealOf(v, sync, flip.dv) : null;
        if (!dealt) return this.notice("bad-message");
        if (flip.dv === 2 && flip.r && this.prev?.g !== flip.r) return this.notice("bad-message");
        await this.begin({ v: 2, g, me: dealt.me, s: [mySalt, theirSalt], dv: flip.dv, m: [], sd: dateStamp(this.now()), ...termsOf(flip) });
        return this.onSync(v, sync);
      }
      if (!this.dealOf(v, sync, 1) && !this.dealOf(v, sync, 2)) return this.notice("bad-message");
      if (this.game && this.game.g === g) return this.notice("bad-message");
      // A game the toss of the game we hold gave up, or our last finished one: the contact's sync crossed that toss (its
      // opening after a reconnect went before our reveal reached it). Stale, not another history: never out of step.
      // Our game goes, so a contact still on the old one catches up from it.
      if (this.game && (this.gaveUp.includes(g) || this.prev?.g === g)) {
        if (this.answerSync(this.game, moves.length, x)) await this.sendSync();
        return;
      }
      return this.outOfStep(g);
    }
    const game = this.game!;
    // A sign of life, except a sync that only repeats one already answered (below): replayed, it would hide silence.
    const heardBefore = this.heard;
    this.heard = this.mono();
    const tb = sync.tb ?? 0;
    const ours = game.tb ?? 0;
    if (tb > ours) {
      // A takeback accepted whose accept never reached us: taken only when it is the one we asked for (q), still pending,
      // or the one we withdrew as the accept crossed it.
      if (tb !== ours + 1 || !(this.holdsAsk(game, moves.length) || this.crossedWithdraw(game, moves.length)) || !isPrefix(moves, game.m) || game.x) return this.outOfStep(g);
      await this.takeBack(moves.length);
      return this.onSync(v, sync);
    }
    if (tb < ours) {
      // The asker missed our accept (it closed): its history still has the plies taken back. The accept goes again,
      // with our sync, at most once a second, and our ply's bound moves to this send (C4) only the first time in this
      // epoch, so a sync replayed again and again cannot hold our view of the asker's clock. Anything else is another
      // history. An asker that withdrew as our accept crossed it may hold one move of its own more.
      const extra = moves.length - game.m.length;
      if (tb !== ours - 1 || extra < 1 || extra > Math.max(2, this.crossedMove(game) + 1 - game.m.length) || !isPrefix(game.m, moves)) return this.outOfStep(g);
      const first = this.tbAnswer.tb !== ours;
      if (!first) this.heard = heardBefore;
      if (this.now() - this.tbAnswer.at < RESYNC_GAP_MS) return;
      this.tbAnswer = { tb: ours, at: this.now() };
      await this.send({ k: "takeback", g, n: game.m.length, o: "accept" });
      return this.sendSync(first);
    }
    const wasStep = this.stepPeerGame === g;
    this.stepPeerGame = null;
    // A sync with our move after `dl` in it: the contact holds that move, and the offer it cleared is done with.
    let next = moves.length === game.m.length && isPrefix(moves, game.m) ? this.heldLapse(game, moves.length) : game;
    let dropped = false;
    const plusOne = moves.length === game.m.length + 1 && isPrefix(game.m, moves);
    if (plusOne && game.x && (!x || sameEnd(x, game.x))) {
      // This side's game ended off the board (it resigned, say) before the sender's last ply reached it, a move made
      // while this side was away. The end stands where this side made it: ours is kept, not out of step. With no end
      // in the sync the sender has not heard of ours yet, so it gets our sync (once per such sync: it drops that ply).
      this.stepPeerGame = null;
      this.changed();
      if (!x && this.answerSync(game, moves.length, x)) await this.sendSync();
      return;
    }
    let adopted = false;
    if (moves.length > game.m.length) {
      // Ours plus one ply, the sender's: a move of theirs we missed. Anything longer is not provable.
      const n = game.m.length;
      const extra = moves[n];
      const ok = plusOne && this.chess.turn() === other(game.me) && !this.ended();
      const chess = ok ? replay(moves) : null;
      if (!chess) return this.outOfStep(g);
      if (game.tc) {
        // Our claim stands at this ply: the move stays unapplied, and the claim goes again (C7).
        if (game.fl === n) return this.sendClaim(game, n);
        // Caught up from a sync (C9): its t is c[mover], bounded only by the latest ack before it (the move may have
        // been made while the link was down).
        const ack = this.lastAck?.n === n && this.tsMono !== undefined ? this.lastAck.at - this.tsMono : undefined;
        const clock = this.contactPly(game, n, sync.c?.[game.me === "w" ? 1 : 0], ack);
        if (!clock) return this.claim(n);
        next = this.myTurn(withClock(next, clock));
        adopted = true;
      }
      this.chess = chess;
      next = this.moved(next, other(game.me), extra);
    } else if (!isPrefix(moves, game.m)) {
      return this.outOfStep(g);
    }
    // The sender's resignation came first in its own frame, which names no ply: this sync says where it resigned.
    const resigned = x?.why === "resign" && next.x !== undefined && sameEnd(x, next.x);
    if (x && (!next.x || resigned)) {
      if (resigned || this.acceptEnd(next, x, moves.length)) {
        if (!resigned) next = { ...noOffer(next), x };
        // The sender resigned, aborted or accepted our draw one ply short of ours, and that ply is this side's own: a
        // move made while the sender was away, or that crossed its resignation, abort or accept, which it never saw.
        // The game ended before it, so it goes (also a mate), and both sides hold the same history.
        const last = game.m.length - 1;
        if ((x.why === "resign" || x.why === "aborted" || x.why === "agreed") && moves.length === last && last >= 0 && (last % 2 === 0) === (game.me === "w")) {
          const chess = replay(moves);
          if (chess) {
            this.chess = chess;
            next = { ...next, m: [...moves] };
            // The dropped ply's time goes with it: k stays one entry per ply.
            if (next.k) next = { ...next, k: next.k.slice(0, moves.length) };
            dropped = true;
          }
        }
      } else if (x.why === "agreed" && next.dl === moves.length && next.m.length === moves.length + 1) {
        // An accept of our lapsed offer that may no longer have crossed our move (lapsed), or one our move ended the
        // game on the board before: the move stands, and the two games differ (shown once, however many syncs say so).
        if (wasStep) this.stepPeerGame = g;
        else this.outOfStep(g);
      } else this.notice("bad-message");
    }
    // The sender's standing draw offer (version 2 only): made at this very ply, or one ply back when that ply is the
    // sender's own, which an offer stands through.
    const plies = next.m.length;
    const d = sync.d;
    if (!next.x && !next.d && d && d[0] === other(next.me) && moves.length === plies && (d[1] === plies || (d[1] === plies - 1 && plyBy(d[1]) === d[0] && this.has("takeback")))) {
      next = { ...next, d: "peer", dn: d[1] };
    }
    if (next.x && next.pc !== undefined) next = without(next, "pc");
    if (adopted) await this.sendAck(next);
    if (next !== game) {
      this.game = next;
      await this.saveGame();
    }
    this.changed();
    // The peer is behind (fewer plies, or no end it should know): it catches up from ours. After a dropped ply, the
    // sender gets the matching history too: it may have gone out of step on our longer one meanwhile. When the sync
    // shows the peer lacked our last ply, it gets it only now: our ply's ts moves to this send (C4).
    const lacked = moves.length < next.m.length && !next.x && this.chess.turn() !== next.me;
    if ((moves.length < next.m.length || (next.x && !x) || dropped) && (dropped || this.answerSync(next, moves.length, x))) {
      // Our ply's bound moves once per ply the contact lacked: a sync replayed again and again cannot hold it.
      const key = `${next.g}:${next.tb ?? 0}:${next.m.length}`;
      const again = lacked && this.lackedKey !== key;
      if (again) this.lackedKey = key;
      else if (lacked) this.heard = heardBefore;
      await this.sendSync(again);
    }
  }

  /**
   * Whether to answer a sync with ours: the same disagreement (their plies and end against ours) is answered at most
   * once a second, so two sides that disagree cannot send syncs back and forth for ever.
   */
  private answerSync(game: SavedGame, theirs: number, x: GameEnd | undefined): boolean {
    const key = `${game.g}:${game.tb ?? 0}:${theirs}:${x?.why ?? ""}:${game.m.length}:${game.x?.why ?? ""}`;
    const at = this.now();
    if (key === this.lastSyncAnswer.key && at - this.lastSyncAnswer.at < RESYNC_GAP_MS) return false;
    this.lastSyncAnswer = { key, at };
    return true;
  }

  /**
   * Whether a sync's end is one this side could have reached, with `plies` on the sender's board:
   * - resign by the sender;
   * - agreed when this side's own offer stood at that ply;
   * - time with the sender out of time, in a timed game, with "clock" named by both (this side out of time only
   *   through a claim it accepted, which ended the game here already);
   * - aborted only before ply 2, with "abort" named by both;
   * - disputed only when this side sent or received a claim at that ply.
   * Anything else is a bad message and changes nothing: a peer cannot end a game by claiming any end.
   */
  private acceptEnd(game: SavedGame, x: GameEnd, plies: number): boolean {
    const sender = other(game.me);
    switch (x.why) {
      case "resign":
        return x.by === sender;
      case "agreed":
        // Our offer stands (it lapses when the contact moves), on the board the sender holds; or the accept crossed our
        // next move, which the offer stood through: the sender holds the plies of the offer, ours has one more, our own.
        // With a contact that names no takeback, our move cleared the offer (dl), and the sender accepted before it.
        return game.d === "me" ? plies === game.m.length || (plies === game.dn && game.m.length === plies + 1 && plyBy(plies) === game.me) : this.lapsed(game, plies);
      case "time":
        // The sender's own flag, on its own turn at that ply count (C6).
        return Boolean(game.tc) && this.negotiator.features.includes("clock") && x.by === sender && (plies % 2 === 0) === (sender === "w");
      case "aborted":
        // Before ply 2 on the sender's board. Ours may hold one more ply, our own, that crossed the abort: it goes.
        return this.has("abort") && plies < 2 && (game.m.length === plies || (game.m.length === plies + 1 && plyBy(plies) === game.me));
      case "disputed":
        return game.fl !== undefined && game.fl === plies;
    }
  }

  private async onResign(g: string): Promise<void> {
    if (!this.game || this.game.g !== g || this.flip) return;
    if (this.ended()) return;
    this.game = { ...noOffer(this.game), x: { why: "resign", by: other(this.game.me) } };
    await this.saveGame();
    this.changed();
  }

  /** A draw frame. In version 2 it names the ply count n: one about another position is stale, and ignored. */
  private async onDraw(g: string, option: DrawOption, n: number | undefined): Promise<void> {
    if (!this.game || this.game.g !== g || this.flip) return;
    const plies = this.game.m.length;
    const d = this.game.d;
    // An accept of our offer with our next move (the offer stood through it) made since: the accept names the offer's
    // ply either way, so it cannot say whether the accepter saw that move. Its sync, which holds its end and its
    // history, decides (acceptEnd), and ours goes so it answers with it. Also when our move ended the game on the board.
    if (option === "accept" && d === "me" && !this.game.x && n !== undefined && n === this.game.dn && plies === n + 1 && plyBy(n) === this.game.me) {
      return this.sendSync();
    }
    // With a contact that names no takeback, our own move cleared our offer, and the contact's answer crossed it: it
    // could answer only before the move reached it. An accept ended the game at the offer's ply there: so here, the
    // move goes, with its time. A decline changes nothing. A mate stands (lapsed): the two syncs then disagree.
    if (option !== "offer" && this.lapsed(this.game, n)) {
      if (option === "decline") return;
      const m = this.game.m.slice(0, -1);
      this.chess = replay(m)!;
      this.game = { ...without(noOffer(this.game), "pc"), m, k: this.game.k?.slice(0, m.length), x: { why: "agreed" } };
    } else if (this.ended()) return;
    else if (option === "offer") {
      // An offer about another position is no offer.
      if (n !== undefined && n !== plies) return;
      // Both offered: that is a draw.
      this.game = d === "me" ? { ...noOffer(this.game), x: { why: "agreed" } } : { ...this.heldLapse(this.game, plies), d: "peer", dn: plies };
    } else if (d !== "me") {
      return this.notice("bad-message");
    } else if (n !== undefined && n !== (this.game.dn ?? plies)) {
      return;
    } else {
      this.game = option === "accept" ? { ...noOffer(this.game), x: { why: "agreed" } } : noOffer(this.game);
    }
    await this.saveGame();
    this.changed();
    if (option === "decline") this.notice("draw-declined");
  }

  /**
   * "I hold n plies", from the contact on its turn: a proof that it had not made ply n yet (C4). The first one for our
   * ply times the round trip (C3); each one may make a claim (C7). An ack about another ply, or in an untimed game,
   * changes nothing.
   */
  private async onAck(g: string, n: number): Promise<void> {
    // The contact holds our move after `dl`: an accept of the offer it cleared can no longer have crossed it.
    if (this.game?.g === g && !this.flip && this.heldLapse(this.game, n) !== this.game) {
      this.game = this.heldLapse(this.game, n);
      await this.saveGame();
    }
    const game = this.game;
    if (!game?.tc || game.g !== g || n !== game.m.length || this.ended() || this.chess.turn() === game.me) return;
    const at = this.mono();
    this.heard = at;
    if (this.tsMono !== undefined && this.tsLive && !this.sampled) {
      this.samples = addSample(this.samples, at - this.tsMono);
      this.sampled = true;
    }
    this.lastAck = { n, at };
    if (this.wasSilent) {
      this.wasSilent = false;
      this.changed();
    }
    // Still acking with our claim at n unanswered: the claim was lost on the way. It goes again, every SILENT_MS at most.
    if (game.fl === n) {
      if (at - this.lastFlagSent >= SILENT_MS) await this.sendClaim(game, n);
      return;
    }
    if (this.tsMono !== undefined && timedPly(n) && mayClaim(at - this.tsMono, timeBefore(game.tc, alignedK(game), n), this.grace())) return this.claim(n);
    // The contact is back, in time by its proof: a pending claim of ours goes (C8).
    if (game.pc !== undefined) {
      this.game = without(game, "pc");
      await this.saveGame();
      this.changed();
    }
  }

  /**
   * A flag (C6, C7). `by` the sender: its own time ran out at ply count n (a self-report, or its answer accepting our
   * claim). `by` this side: a claim on our time, answered from our own clock at ply n: now when we hold n plies, at
   * our move when we already made ply n. We accept it only with less than GRACE_MIN_MS left (a floor the contact
   * cannot raise, unlike G), and a claim about a ply we already made only when it comes within Gmax of our send of
   * that ply, as a claim that crossed it does: a later one is stale, and disputed. Otherwise we dispute it. Either way
   * the game ends at ply n, so a move that crossed the claim is dropped on both sides, and both show the same end, also
   * when that move ended the game on the board.
   */
  private async onFlag(g: string, n: number, by: Colour): Promise<void> {
    const game = this.game;
    if (!game || game.g !== g) return;
    const sender = other(game.me);
    // A claim on our ply n, which we made already (it crossed the claim), is answered, even when that ply ended the
    // game on the board (a mate): no end off the board yet. Anything else not at n, or after an end, is stale.
    const crossed = Boolean(game.tc) && by === game.me && !game.x && n === game.m.length - 1 && this.chess.turn() === sender;
    if (!crossed && (this.ended() || n !== game.m.length)) return;
    if (!game.tc || !timedPly(n)) return this.notice("bad-message");
    this.heard = this.mono();
    if (by === sender) {
      if (n !== game.m.length || this.chess.turn() !== sender) return;
      this.game = { ...without(noOffer(game), "pc"), x: { why: "time", by: sender } };
      await this.saveGame();
      this.changed();
      return;
    }
    let left: number;
    if (crossed) {
      // Our time at our move, if the claim came while it could have crossed it; a stale one is never accepted.
      const fresh = this.tsMono !== undefined && this.mono() - this.tsMono <= graceMax(game.tc);
      left = fresh ? alignedK(game)[n] - incrementAt(game.tc, n) : Infinity;
    } else if (this.chess.turn() === game.me) left = this.ownLeft() ?? 0;
    else return; // about another ply: stale
    const accept = left < GRACE_MIN_MS;
    if (n < game.m.length) this.chess = replay(game.m.slice(0, n)) ?? this.chess;
    const base = without({ ...noOffer(game), m: game.m.slice(0, n), k: alignedK(game).slice(0, n), fl: n }, "tw", "ts", "pc");
    this.turnStart = undefined;
    this.game = { ...base, x: accept ? { why: "time", by: game.me } : { why: "disputed" } };
    await this.saveGame();
    this.changed();
    if (accept) return void (await this.send({ k: "flag", g, n, by: game.me }));
    await this.send({ k: "dispute", g, n });
    await this.sendSync();
  }

  /** The claimed side disputes a claim: both end "clocks disagree", but only about a claim made at that ply. */
  private async onDispute(g: string, n: number): Promise<void> {
    if (!this.game || this.game.g !== g || n !== this.game.m.length || this.ended()) return;
    if (this.game.fl !== n) return this.notice("bad-message");
    this.heard = this.mono();
    this.game = { ...without(noOffer(this.game), "pc"), x: { why: "disputed" } };
    await this.saveGame();
    this.changed();
  }

  /**
   * A takeback frame (both named "takeback"). An ask must name the ply the sender's last move came from (one ply
   * back, or two when this side already replied), and the plies the sender held (h) must be ours: an ask made before a
   * move of ours reached the sender is stale, even when its n is the same as a newer ask's would be. One declined here
   * is not shown again. Both asked at once: the ask that goes further back (the smaller n) stands, and the other lapses,
   * on both sides alike. An answer counts only for our pending ask q at that ply count.
   */
  private async onTakeback(g: string, n: number, option: TakebackOption, h?: number): Promise<void> {
    const game = this.game;
    if (!game || game.g !== g || this.flip || this.ended() || !this.has("takeback")) return;
    if (option === "ask") {
      if (h !== game.m.length || n !== lastPlyOf(other(game.me), game.m.length)) return;
      // Declined here already: the contact still holds it, so our decline never got there (a session gap). The asker
      // sends its ask again as the session comes back; the decline goes again (at most once a second, so a flood of
      // asks is not echoed), and the ask is not shown.
      if (this.refused === this.key(game, n)) {
        if (this.now() - this.lastDeclineAgain < RESYNC_GAP_MS) return;
        this.lastDeclineAgain = this.now();
        return void (await this.send({ k: "takeback", g, n, o: "decline" }));
      }
      this.heard = this.mono();
      if (game.q !== undefined) {
        if (game.q < n) return;
        this.game = without(game, "q");
        await this.saveGame();
      }
      this.peerAsk = n;
      return this.changed();
    }
    if (option === "withdraw") {
      // The contact took its ask back before we answered it. One we accepted already is not ours to drop: our accept
      // reaches the contact, which takes it (it wins the crossing).
      if (this.peerAsk !== n) return;
      this.heard = this.mono();
      this.peerAsk = null;
      return this.changed();
    }
    if (option === "accept" && this.crossedWithdraw(game, n)) return this.takeBack(n);
    if (!this.holdsAsk(game, n)) return;
    this.heard = this.mono();
    if (option === "accept") return this.takeBack(n);
    this.game = without(game, "q");
    await this.saveGame();
    this.notice("takeback-declined");
    this.changed();
  }

  /** Our ask back to n plies is pending, or lapsed as the contact closed with nothing played since. */
  private holdsAsk(game: SavedGame, n: number): boolean {
    if (game.q !== undefined) return game.q === n;
    const lapsed = this.lapsedAsk;
    return Boolean(lapsed && lapsed.n === n && lapsed.tb === (game.tb ?? 0) && lapsed.plies === game.m.length && !game.x);
  }

  /**
   * An accept back to n plies that crossed our withdraw of that ask: it wins, so both sides keep one history. A move of
   * ours made since the withdraw goes with the plies taken back; the contact's next move would have shown it declined.
   */
  private crossedWithdraw(game: SavedGame, n: number): boolean {
    const w = this.withdrawn;
    return Boolean(w && w.n === n && w.tb === (game.tb ?? 0) && game.m.length > n && !game.x);
  }

  /**
   * The ply number of a move the contact could have made after withdrawing the ask we accepted, as our accept crossed
   * the withdraw: its next ply after the plies we held, when that was its turn (a two-ply ask). -1 otherwise.
   */
  private crossedMove(game: SavedGame): number {
    const { key, plies } = this.accepted;
    return this.has("withdraw") && key === this.key(game, game.m.length) && plyBy(plies) !== game.me ? plies : -1;
  }

  /**
   * A takeback accepted, here or by the contact: both cut the moves back to n plies and restore both clocks from k.
   * The epoch tb goes up by one. The asker is to move: its turn starts now (tw); the other side's bound on it starts
   * at its accept (ts, C4, set as the accept goes). A clamp on a ply taken back goes with it (ko, C5).
   */
  private async takeBack(n: number): Promise<void> {
    const game = this.game!;
    let next = without({ ...game, m: game.m.slice(0, n), tb: (game.tb ?? 0) + 1 }, "q", "d", "dn", "pc", "fl", "tw", "ts");
    this.chess = replay(next.m) ?? new Chess();
    this.peerAsk = null;
    this.lapsedAsk = null;
    this.withdrawn = null;
    this.turnStart = this.tsMono = undefined;
    this.lastAck = null;
    this.heard = this.mono();
    if (game.tc) {
      next.k = alignedK(game).slice(0, n);
      if (game.ko && (game.kj === undefined || n <= game.kj)) next = without(next, "ko", "kj");
      if (this.chess.turn() === game.me) {
        next = this.myTurn(next);
        await this.sendAck(next);
      }
    }
    this.game = next;
    await this.saveGame();
    this.notice("taken-back");
    this.changed();
  }

  private async answerDrawNow(accept: boolean): Promise<void> {
    if (!this.game || this.game.d !== "peer" || this.view().phase !== "playing" || this.claiming() || this.asking()) return;
    if (await this.flagFirst()) return;
    const n = this.game.dn ?? this.game.m.length;
    this.game = accept ? { ...noOffer(this.game), x: { why: "agreed" } } : noOffer(this.game);
    await this.saveGame();
    this.changed();
    await this.send({ k: "draw", g: this.game.g, o: accept ? "accept" : "decline", n });
  }

  // ---------- the clocks ----------

  /**
   * Our claim on the contact's time waits for its answer (C7). Meanwhile this side neither resigns nor answers a draw:
   * the contact would end the game by the claim and ignore it, and the two sides would show different results.
   */
  private claiming(): boolean {
    const game = this.game;
    return Boolean(game?.tc && game.fl !== undefined && game.fl === game.m.length && !game.x);
  }

  /** This side's time left now, on its own turn in a timed game; undefined otherwise. Before ply 2 it does not run. */
  private ownLeft(): number | undefined {
    const game = this.game;
    if (!this.inChat || !game?.tc || this.chess.turn() !== game.me || this.ended()) return undefined;
    const n = game.m.length;
    const P = timeBefore(game.tc, alignedK(game), n);
    return timedPly(n) ? P - (this.mono() - (this.turnStart ?? this.mono())) : P;
  }

  /** This side's time is up on its own turn, in a game going on. */
  private ownOut(): boolean {
    const left = this.ownLeft();
    return left !== undefined && left <= 0 && timedPly(this.game!.m.length) && !this.flip && !this.choosing && !this.stepPeerGame;
  }

  /**
   * Out of time on this side's own turn: the flag goes instead of the action (a resignation, a draw offer or answer,
   * a takeback ask), as it does instead of a move (C6). The game was lost on time before the action. True when so.
   * With our own takeback ask waiting it does not flag, as tick() does not: the flag could cross the contact's accept,
   * which takes our ply back and with it the turn whose time ran out.
   */
  private async flagFirst(): Promise<boolean> {
    if (!this.ownOut() || this.asking()) return false;
    await this.selfFlag();
    return true;
  }

  /** This side's time ran out (C6): the board locks, and the flag goes. A loss, or a draw against K, K+B or K+N. */
  private async selfFlag(): Promise<void> {
    const game = this.game!;
    this.turnStart = undefined;
    this.game = { ...without(noOffer(game), "tw"), x: { why: "time", by: game.me } };
    await this.saveGame();
    this.changed();
    await this.send({ k: "flag", g: game.g, n: game.m.length, by: game.me });
  }

  /** "I hold n plies" (C4), in a timed game with a contact that has clocks. */
  private async sendAck(game: SavedGame | null = this.game): Promise<void> {
    if (!game?.tc || !this.negotiator.features.includes("clock")) return;
    this.lastAckSent = this.mono();
    await this.send({ k: "ack", g: game.g, n: game.m.length });
  }

  /**
   * A frame carrying our last ply went out (C4): ts is when it first did, and moves to a later send only when
   * `again` (the contact's sync showed it lacked the ply). Saved with the game.
   */
  private async plySent(again: boolean): Promise<void> {
    const game = this.game;
    if (!game?.tc || !game.m.length || this.chess.turn() === game.me || this.ended()) return;
    if (game.ts !== undefined && this.tsMono !== undefined && !again) return;
    this.tsMono = this.mono();
    this.tsLive = true;
    this.sampled = false;
    this.lastAck = null;
    this.heard = this.tsMono;
    // Sent again: the contact never had our ply, so its turn starts afresh, and a pending claim of ours goes.
    this.game = { ...(again ? without(game, "pc") : game), ts: this.now() };
    await this.saveGame();
    if (again && game.pc !== undefined) this.changed();
  }

  /** The grace G of this game (C3). */
  private grace(): number {
    return grace(this.samples, this.game?.tc ?? [180, 0]);
  }

  /** The contact, on its timed turn (ply 2 on) and open, has sent nothing about this game that passed its checks for 10 s. */
  private peerSilent(): boolean {
    const game = this.game;
    if (!game?.tc || !this.peerOpen || this.ended() || this.chess.turn() === game.me || this.negotiator.mode !== "v2") return false;
    // Plies 0 and 1 are untimed: no periodic acks, and a first move may take a while.
    if (!timedPly(game.m.length)) return false;
    return this.mono() - this.heard > SILENT_MS;
  }

  /** "Your contact's clock looks off", once per game. */
  private clockOff(g: string): void {
    if (this.clockNoticed === g) return;
    this.clockNoticed = g;
    this.notice("clock-off");
  }

  /**
   * After a reload: both timers start again from the wall times kept (C9). This side's turn runs from tw, so its
   * clock ran while its Chess was closed; out of time, it flags at once (the sync on the next open carries it).
   */
  private async restoreClocks(): Promise<void> {
    const game = this.game;
    this.heard = this.mono();
    if (!game?.tc || this.ended()) return;
    const now = this.now();
    if (this.chess.turn() === game.me) {
      this.turnStart = startFromWall(game.tw ?? now, now, this.mono());
      if (this.ownOut()) {
        this.game = { ...without(noOffer(game), "tw"), x: { why: "time", by: game.me } };
        this.turnStart = undefined;
        await this.saveGame();
      }
    } else if (game.ts !== undefined) {
      this.tsMono = startFromWall(game.ts, now, this.mono());
      this.tsLive = false;
    }
  }

  /** On the contact's open, after our sync: our ack on our turn, and a claim of ours that waits for an answer. */
  private async openClocks(): Promise<void> {
    const game = this.game;
    if (!game?.tc || this.ended()) return;
    if (this.chess.turn() === game.me) return this.sendAck();
    if (game.fl !== undefined) await this.sendClaim(game, game.fl);
  }

  // ---------- helpers ----------

  /** Whether this side can play an invitation's terms: a clock and a rematch need the feature both sides named. */
  private playable(terms: { tc?: TimeControl; r?: string }): boolean {
    const features = this.negotiator.features;
    return (!terms.tc || features.includes("clock")) && (!terms.r || features.includes("rematch"));
  }

  /** The games a new toss gives up: ours, and the peer's when they differ. */
  private giveUp(): string[] {
    return [this.game?.g, this.stepPeerGame].filter((g): g is string => Boolean(g)).slice(0, 2);
  }

  /**
   * A new toss with a fresh salt, giving up these games, with these terms (none in version 1). It is for the deal of
   * the envelope its seek goes in (and goes again in, while the contact is away: see dealFor).
   */
  private async startToss(abandons: string[], terms: { tc?: TimeControl; r?: string } = {}): Promise<void> {
    this.flip = { v: 2, salt: newSalt(this.random), dv: this.negotiator.envelope, a: abandons.slice(0, 2), ...termsOf(terms) };
    await this.api.storage.set(KEY_FLIP, plain(this.flip));
    this.changed();
    await this.send({ k: "seek", c: commitment(this.flip.salt), a: this.flip.a, ...termsOf(this.flip) });
  }

  /** The toss is done: this is the game now. */
  private async begin(game: SavedGame): Promise<void> {
    this.game = game.tc ? { ...game, k: [] } : game;
    this.turnStart = this.tsMono = undefined;
    this.samples = [];
    this.lastAck = null;
    // A takeback ask is for the game it was made in: one left unanswered as that game ended goes with it.
    this.peerAsk = null;
    this.lapsedAsk = null;
    this.withdrawn = null;
    this.heard = this.mono();
    this.gaveUp = this.flip?.a ?? [];
    this.flip = null;
    this.invitation = null;
    this.choosing = false;
    this.stepPeerGame = null;
    this.chess = new Chess();
    await this.saveGame();
    await this.api.storage.delete(KEY_FLIP);
    this.changed();
  }

  private outOfStep(g: string): void {
    this.stepPeerGame = g;
    this.notice("out-of-step");
    this.changed();
  }

  /** Our game, for the contact to catch up from. `again`: it lacked our last ply, whose ts moves to this send (C4). */
  private async sendSync(again = false): Promise<void> {
    const game = this.game;
    if (!game) return;
    const v1 = this.negotiator.envelope === 1;
    // A dv:2 game has no version 1 form: its id binds terms 1.0.2 cannot check.
    if (v1 && game.dv === 2) return;
    const message: Extract<Message, { k: "sync" }> = { k: "sync", g: game.g, s: [game.s[0], game.s[1]], m: game.m };
    if (game.x && (!v1 || game.x.why === "resign" || game.x.why === "agreed")) message.x = game.x;
    if (!v1) {
      Object.assign(message, termsOf(game));
      if (game.tb) message.tb = game.tb;
      if (game.d === "me" && !game.x) message.d = [game.me, game.dn ?? game.m.length];
      // Both clocks after the last ply (C9): after a missed ply, c[mover] is that move's t.
      if (game.tc) message.c = clocksAfter(game.tc, alignedK(game));
    }
    if (await this.send(message)) {
      await this.plySent(again);
      await this.lapseSent();
    }
  }

  /**
   * A frame carrying our move after `dl` went out, to the contact open: an accept that crossed it may come from now on,
   * for LAPSE_MS (lapsed). Set the first time only, and saved with the game, so a reload or a sync again moves nothing.
   */
  private async lapseSent(): Promise<void> {
    const game = this.game;
    if (!game || game.dl === undefined || game.dt !== undefined || game.x || game.m.length !== game.dl + 1) return;
    this.game = { ...game, dt: this.now() };
    await this.saveGame();
  }

  /**
   * Our state for a peer that sent something we could not place, at most once a second: false when held back.
   * `quiet`: sent again by tick(), so a refusal shows no new notice.
   */
  private async resync(quiet = false): Promise<boolean> {
    if (this.now() - this.lastResync < RESYNC_GAP_MS) return false;
    this.lastResync = this.now();
    this.quiet = quiet;
    try {
      if (this.negotiator.mode === "v1") await this.openV1();
      else await this.openV2();
    } finally {
      this.quiet = false;
    }
    return true;
  }

  /**
   * Sends a frame in the envelope now in force. Nothing goes while the contact's Chess is closed (frames are
   * live-only), nothing but our hello while its hello is awaited, and no kind 1.0.2 does not know in version 1.
   */
  private async send(message: Message): Promise<boolean> {
    if (!this.peerOpen) return false;
    if (this.negotiator.holding && message.k !== "hello") return false;
    const envelope = this.negotiator.envelope;
    if (envelope === 1 && !(V1_KINDS as readonly string[]).includes(message.k)) return false;
    try {
      await this.api.chat.send(plain(encodeMessage(message, envelope)));
      return true;
    } catch {
      // The peer closed or the chat dropped: the sync on its next open carries this. A lost ack says nothing. Refused
      // with the contact still open (a held session), our state goes again from tick().
      if (message.k !== "ack" && !this.quiet) this.notice("send-failed");
      if (this.peerOpen && ["move", "flag", "dispute", "sync"].includes(message.k)) {
        this.retry = true;
        this.scheduleRetry();
      }
      return false;
    }
  }

  /**
   * Our state goes again a moment after a refused frame, also when no tick() runs: an untimed game, or a move that
   * ended the game. Without it the contact, still open, would wait for that move until one of us opened Chess again.
   */
  private scheduleRetry(): void {
    if (this.retryTimer || this.retryMs <= 0) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.enqueue(async () => {
        if (!this.retry || !this.peerOpen) return;
        this.retry = false;
        if (!(await this.resync(true))) this.retry = true;
        if (this.retry) this.scheduleRetry();
      });
    }, this.retryMs);
  }

  private async saveGame(): Promise<void> {
    if (!this.game) return;
    await this.api.storage.set(KEY_GAME, plain(this.game));
    // The last finished game, for a rematch's colours.
    if (this.ended() && this.prev?.g !== this.game.g) {
      this.prev = { g: this.game.g, me: this.game.me, ...(this.game.tc ? { tc: this.game.tc } : {}) };
      await this.api.storage.set(KEY_PREV, plain(this.prev));
    }
  }

  private readMoves(value: MiniAppJson | undefined): string[] {
    const v = value as Partial<SavedLocal> | undefined;
    return v && v.v === 1 && Array.isArray(v.m) && v.m.every((m) => typeof m === "string") ? v.m : [];
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private notice(notice: Notice): void {
    for (const listener of this.noticeListeners) listener(notice);
  }
}
