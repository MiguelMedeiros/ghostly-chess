/**
 * The app's words in its 8 languages (en, pt, es, fr, it, ja, zh, ar): English here, the others in languages.ts.
 * pickLanguage chooses from the client's locale (context.locale, else the browser's). addStrings can add or replace a
 * table; a key it leaves out falls back to English.
 */
import { ar, es, fr, it, ja, pt, zh } from "./languages.ts";

export const en = {
  title: "Chess",
  board: "Chessboard",
  loading: "Loading…",
  alone: "Playing both sides. Open Chess in a chat to play your contact.",
  waitingPeer: "Waiting for your contact to open Chess",
  tossing: "Tossing for colours…",
  yourMove: "Your move",
  theirMove: "Their move",
  whiteToMove: "White to move",
  blackToMove: "Black to move",
  youAreWhite: "You play white",
  youAreBlack: "You play black",
  check: "Check",
  away: "Your contact closed Chess. The game waits here.",
  outOfStep: "Your games differ. Start a new one?",
  won: "You win",
  lost: "You lose",
  whiteWins: "White wins",
  blackWins: "Black wins",
  drawn: "Draw",
  why_checkmate: "checkmate",
  why_stalemate: "stalemate",
  why_repetition: "threefold repetition",
  why_fifty: "50-move rule",
  why_material: "not enough material",
  why_limit: "move limit",
  why_resign: "resignation",
  why_agreed: "agreed",
  peerOffersDraw: "Your contact offers a draw",
  youOfferedDraw: "Draw offered",
  offerDraw: "Offer draw",
  accept: "Accept",
  decline: "Decline",
  resign: "Resign",
  newGame: "New game",
  promoteTo: "Promote to",
  notice_invalidMove: "Ignored an invalid move from your contact.",
  notice_badMessage: "Ignored a message Chess could not read.",
  notice_tooBig: "Ignored a message that was too big.",
  notice_newerVersion: "Your contact has a newer Chess. Update to keep playing.",
  notice_badReveal: "The colour toss failed. Trying again.",
  notice_tossRestarted: "Your contact restarted the colour toss.",
  notice_outOfStep: "Your games differ.",
  notice_peerNewGame: "Your contact started a new game.",
  notice_sendFailed: "Not sent. It goes when your contact is back.",
  white: "white",
  black: "black",
  /** A piece in a square's label: "white pawn". */
  piece: "{colour} {piece}",
  empty: "empty",
  selected: "selected",
  canMoveHere: "move here",
  lastMove: "last move",
  piece_k: "king",
  piece_q: "queen",
  piece_r: "rook",
  piece_b: "bishop",
  piece_n: "knight",
  piece_p: "pawn",
  you: "You",
  contact: "Your contact",
  whiteName: "White",
  blackName: "Black",
  flip: "Flip board",
  settings: "Settings",
  close: "Close",
  cancel: "Cancel",
  moves: "Moves",
  set_theme: "Board colours",
  theme_green: "Green",
  theme_brown: "Brown",
  theme_blue: "Blue",
  set_pieces: "Pieces",
  pieces_cburnett: "Standard",
  pieces_classic: "Classic",
  set_coords: "Show coordinates",
  set_autoQueen: "Always promote to a queen",
  set_legal: "Show legal moves",
  settingsHint: "Saved for this chat only",
  say_move: "{who}: {piece} to {square}",
  say_capture: "{who}: {piece} takes on {square}",
  say_castleK: "{who}: castles kingside",
  say_castleQ: "{who}: castles queenside",
  say_promote: "promotes to {piece}",
  say_check: "check",
  say_mate: "checkmate",
  nav: "Review the game",
  nav_first: "First move",
  nav_prev: "Previous move",
  nav_play: "Play the moves",
  nav_pause: "Pause",
  nav_next: "Next move",
  nav_last: "Last move",
  backToLive: "Back to live",
  review: "Review",
  opening: "Opening",
  sound: "Sounds",
  /** The pieces a side took, read aloud: "Taken: pawn, knight". */
  taken: "Taken: {pieces}",
  /** The material lead, read aloud. */
  ahead: "{n} ahead",
  copyPgn: "Copy PGN",
  pgnTitle: "Game in PGN",
  copy: "Copy",
  copied: "Copied",
  copyByHand: "Copy the selected text (on a phone, press and hold it).",
  why_time: "time",
  why_aborted: "aborted",
  why_disputed: "clocks disagree",
  noResult: "No result",
  /** How a game ended, under the board: "You win: checkmate". */
  ended: "{head}: {why}",
  notice_declined: "Your contact declined the invitation.",
  setupTitle: "New game",
  setupHint: "The toss decides who plays white.",
  tc_unlimited: "Unlimited",
  tc_bullet: "Bullet",
  tc_blitz: "Blitz",
  tc_rapid: "Rapid",
  tc_classical: "Classical",
  /** A time control in words: "Blitz, 5 min". */
  tc_words: "{kind}, {min} min",
  /** With an increment: "Blitz, 3 min + 2 s". */
  tc_wordsInc: "{kind}, {min} min + {inc} s",
  invite: "Invite",
  setupStatus: "Invite your contact to a game",
  invitedStatus: "Invitation sent",
  invitedAway: "Your invitation goes when your contact opens Chess.",
  invitesYou: "Your contact invites you: {terms}",
  rematchYou: "Rematch? ({terms})",
  canStillMove: "You can still make your move. It goes when they are back.",
  compatBanner: "Your contact has Chess {version}. Clocks, takebacks and rematches come when they update.",
  compatBannerOld: "Your contact has an older Chess. Clocks, takebacks and rematches come when they update.",
  compatInfo: "About this",
  /** Behind the compat banner's ⓘ. */
  compatDetails: "Their Chess speaks the first version of the game's protocol, so you play untimed games with them, and a game you began keeps going when either of you updates. Ghostly updates apps on start, once a day and on the Apps page.",
  needsUpdate: "Your contact needs to update Chess (they have {version})",
  needsUpdateOld: "Your contact needs to update Chess",
  comingSoon: "Coming in a later version of Chess",
  why_timeMaterial: "time against insufficient material",
  notice_clockOff: "Your contact's clock looks off.",
  peerSilent: "Your contact's Chess isn't answering",
  pendingClaim: "Their time is running out. It ends when their Chess is back.",
  say_secondsLeft: "{n} seconds left",
  takeback: "Take back",
  takebackAsked: "Takeback asked",
  peerAsksTakeback: "Your contact asks to take back a move",
  takenBack: "Move taken back",
  notice_takebackDeclined: "Your contact declined the takeback.",
  notice_drawDeclined: "Your contact declined the draw.",
  rematch: "Rematch",
  resignAsk: "Resign this game?",
  abort: "Abort",
  set_premove: "Allow premoves",
  premove: "premove",
  /** Read with the contact's move when it left the premove queued from {from} to {to} illegal, so it was not played. */
  say_premoveDropped: "Premove cancelled: {from} to {to} is not legal now",
  /** In the name of the square of a king in check: "e8, black king, in check". */
  inCheck: "in check",
  /** Where the review is: a ply of the game (1 is white's first move) of all its plies so far. */
  reviewAt: "move {n} of {total}",
  reviewStart: "the starting position",
  /** The board's name while it shows a past position: "Chessboard, reviewing move 3 of 4". */
  boardReviewing: "{board}, reviewing {at}",
  /** Read at each step of the review, before the move shown: "Reviewing move 3 of 4, White: knight to f3". */
  say_review: "Reviewing {at}",
  /** Read when the review returns to the live game. */
  say_live: "Back to the game",
  /** Read on a click, Enter or Space on the board while reviewing. {back} is the Back to live button's name. */
  say_reviewLocked: "Reviewing {at}: no move here. Press {back} to play",
  /** say_reviewLocked once the game is over, when the live game takes no move either. */
  say_reviewLockedOver: "Reviewing {at}: no move here",
  /** The page when the client refuses Chess's start (its context or the saved game), with the next step under it. */
  startFailed: "Chess could not open",
  startFailedHint: "Close Chess and open it again.",
  /** The name of that page's ⓘ, which holds the client's code. */
  startFailedDetails: "Details",
};

export type Strings = typeof en;
export type StringKey = keyof Strings;

export const LANGUAGES = ["en", "pt", "es", "fr", "it", "ja", "zh", "ar"] as const;
export type Language = (typeof LANGUAGES)[number];

const tables: Partial<Record<Language, Partial<Strings>>> = { en, pt, es, fr, it, ja, zh, ar };

/** Adds (or replaces) the words of one language. */
export function addStrings(language: Language, table: Partial<Strings>): void {
  tables[language] = { ...tables[language], ...table };
}

/** The app language for a BCP 47 locale ("pt-BR" is "pt"); English when the app does not have it. */
export function pickLanguage(locale: string | undefined): Language {
  const base = (locale ?? "").toLowerCase().split(/[-_]/)[0];
  return (LANGUAGES as readonly string[]).includes(base) ? (base as Language) : "en";
}

/** The words for a language, English filling any gap. */
export function stringsFor(language: Language): Strings {
  return { ...en, ...tables[language] };
}
