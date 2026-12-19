# The Chess protocol

How two Chess apps talk, for anyone writing a bot or another client. Chess is a Ghostly mini-app (WISP 1200): the
only way to the contact's Chess is `ghostly.chat.send`, one `apps/1` data frame per call, live only (the frame is
refused when the contact's Chess is closed), at most 32 KiB. Chess keeps each frame to 16 KiB or less.

The code is `src/protocol.ts` (frames and their bounds), `src/negotiate.ts` (which version is spoken),
`src/toss.ts` (the deals) and `src/game.ts` (what each frame does).

## Frames

Every frame is a JSON object `{"p": "chess", "v": <version>, "k": <kind>, ...}`. A receiver checks the size first,
then every field's type, shape and range, and refuses a frame whole when one is wrong. Fields it does not know are
ignored. A frame with `v` above the receiver's newest version gives a "newer version" notice.

Shared shapes:

| Name | Shape |
|---|---|
| salt | 32 random bytes as 64 lowercase hex digits |
| commitment | SHA-256(`"ghostly-chess/1 commit"`, 0x00, salt), 64 lowercase hex digits |
| game id `g` | 16 lowercase hex digits (8 bytes) |
| ply | a move in UCI: `e2e4`, `e7e8q` |
| colour | `"w"` or `"b"` |
| ply count `n` | an integer, 0 to 2000 (a game ends drawn at 2000 plies) |

### Version 1 (Chess 1.0.2)

| Kind | Fields | Meaning |
|---|---|---|
| `seek` | `c`, `a` | A coin toss: `c` is my commitment; `a` lists up to 2 game ids I give up |
| `reveal` | `s`, `c` | My salt, answering the commitment `c` of the peer |
| `move` | `g`, `n`, `m` | Ply number `n` (0-based) of game `g` |
| `sync` | `g`, `s`, `m`, `x?` | Catch-up: `s` = [sender's salt, receiver's salt], `m` = every ply joined by spaces, `x` = how it ended off the board |
| `resign` | `g` | The sender resigns |
| `draw` | `g`, `o` | `o` = `"offer"`, `"accept"` or `"decline"` |

Ends (`x`): `{"why": "resign", "by": colour}` and `{"why": "agreed"}`.

A version 1 frame carries exactly these keys. Chess 1.0.2 ignores fields it does not know, so a version 2 field in a
version 1 frame would be silently dropped there (a seek with a time control would start an untimed game).

### Version 2

Version 2 keeps every kind above, and adds fields and kinds:

| Kind | Fields | Meaning |
|---|---|---|
| `hello` (new) | `pv`, `f`, `n?`, `re?` | `pv` = 2, the protocol the sender speaks; `f` = its features (at most 16 names of `[a-z-]`, 16 characters or fewer); `n` = its display name, a string (cleaned on receipt and cut to 48 code points: see Names); `re` = 1 when the hello answers one (any other value refuses the frame) |
| `seek` | `c`, `a`, `tc?`, `r?` | An invitation with its terms: `tc` = [base s, increment s], base 15 to 10800, increment 0 to 60, absent for unlimited; `r` = the game this is a rematch of |
| `decline` (new) | `c` | Declines the invitation whose commitment is `c` |
| `reveal` | `s`, `c` | Unchanged |
| `move` | `g`, `n`, `m`, `t?` | `t` = the mover's remaining ms after ply `n`, increment included (0 to 2^31-1); in timed games from ply 2 on |
| `ack` (new) | `g`, `n` | "I hold `n` plies" |
| `flag` (new) | `g`, `n`, `by` | Colour `by` ran out of time with `n` plies on the board: a self-report when `by` is the sender, a claim otherwise |
| `dispute` (new) | `g`, `n` | The claimed side's clock disagrees with the claim at `n` |
| `sync` | `g`, `s`, `m`, `x?`, `tc?`, `r?`, `c?`, `tb?`, `d?` | Adds the terms (to re-derive the id), `c` = [white ms, black ms] after the last ply, `tb` = the takeback epoch, `d` = [colour, n], the standing draw offer and the ply it stands for |
| `resign` | `g` | Unchanged |
| `draw` | `g`, `o`, `n` | `n` = the ply count the offer stands for (required) |
| `takeback` (new) | `g`, `n`, `o`, `h?` | `o` = `"ask"`, `"accept"` or `"decline"`; `n` = the ply count after undoing the asker's last move; an ask's `h` (required) = the plies the asker held when it asked |

Ends add `{"why": "time", "by": colour}`, `{"why": "aborted"}` (only before ply 2) and `{"why": "disputed"}` (no
result).

Every 2.x reads every 2.x frame. What a side does with them is gated by the features both hellos name: `clock`,
`takeback`, `rematch`, `abort`, `names` and `settle`. A build names only what it implements (2.0.0 names none, 2.1.0 `clock`,
2.2.0 also `takeback`, `rematch` and `abort`, 2.3.0 also `names`, the version after 2.3.1 also `settle`), so a later Chess never sends it a clock or a takeback it cannot run. The gate holds on receipt too: an invitation with `tc`
without `clock` named by both, or with `r` without `rematch`, is shown but cannot be accepted (Accept is off, with
the reason), and a sync's `time` end needs `clock`, its `aborted` end `abort`.

The longest version 2 sync (2000 plies, clocks and terms) is about 12 KiB (12,325 bytes).

## Which version is spoken

The client tells each side the contact's Chess version: `context().peer.version` when Chess starts, and
`chat.peer {open, version}` on each open. The mode is decided on each open, on evidence:

1. The contact's version below 2.0.0 (semver; a prerelease is below its release), unparseable or missing: version 1
   at once. This side sends exactly Chess 1.0.2's opening and never a version 2 frame.
2. 2.0.0 or later: this side sends `hello` first and holds every game frame until the contact's `hello`. Then each
   side sends its opening: its game as a `sync`, and its open invitation as a `seek`.
3. If a version 1 frame arrives instead of a hello, the contact speaks version 1 after all: this side switches, sends
   1.0.2's opening, then handles that frame.
4. Replies are explicit. A `hello` sent in answer carries `re: 1`. A `hello` without it is always answered, in any
   mode, with a `hello` with it and the opening, at most once a second (one asked for sooner goes when the second is
   up). A `hello` with `re` is never answered. Either kind moves version 1 (the version was misread) or the wait for
   the contact's hello to version 2. So a side that opened again, even unseen by the other (a reload), always gets an
   answer, and two hellos never answer each other forever.
5. While a side waits for the contact's `hello` with the contact open, it sends its own again every 3 seconds.

No frame nudges a version 1 contact to update: Ghostly checks for app updates itself (at start, every 24 hours and
on the Apps page), and a version 2 frame makes 1.0.2 say "Update to keep playing" although play goes on. Chess shows
the person "Your contact has Chess 1.0.2. Clocks, takebacks and rematches come when they update." instead.

1.0.2's opening, which version 1 mode repeats on every open: the seek of the toss going, else a `sync` of the game,
else a new toss (a `seek` with a fresh salt).

## The toss

Neither side picks its colour:

1. Each side draws a secret salt and sends only its commitment, in a `seek`.
2. A side reveals its salt only once it holds the other's commitment, so the other salt is fixed before it can be
   seen. A side answering a seek sends its own seek again before its reveal, since the other side can check a reveal
   only against a commitment it has.
3. Both compute the deal from the two salts. A side that walks away after seeing the result and seeks again gets a
   fresh salt from the other side, never a known one, and the person sees that the toss restarted.

In version 1 the toss starts by itself as both open. In version 2 a seek is an invitation: the other side shows
"Your contact invites you: Unlimited" with Accept and Decline. Accept sends its own `seek` with the same terms and the
`reveal`; Decline sends `decline`. Seeks with different terms never complete; each side shows only the contact's
latest one. An invitation made while the contact is away is kept and sent when they open Chess. In version 2, a
version 1 `seek` (the contact's toss from before it read this side's hello) is taken only as the answer to an
unlimited invitation of this side's whose toss is not under way, and that toss is then for deal 1.

Each toss is for one deal, kept with it (`dv` in the `flip` record): the deal of the envelope its seek goes in, until
the contact's commitment is held, and fixed from then on. A side answering a seek takes the deal of the seek's
envelope. A `reveal`, and a `sync` that completes the toss, are placed only by that deal, whatever envelope they come
in, so a side that has seen the other's salt cannot pick the better of the two deals for the same salts.

### The deals

- Version 1: `D = SHA-256("ghostly-chess/1 deal", 0x00, low salt, high salt)`, where the low salt is the one whose
  commitment sorts first.
- Version 2: `D = SHA-256("ghostly-chess/2 deal", 0x00, low salt, high salt, terms)`, with terms the UTF-8 text
  `tc=<base>+<inc>;r=<game id>`, writing `-` for an absent part (an unlimited new game is `tc=-;r=-`).

In both, the game id is `D[0..8]` in hex. Colours: in a rematch (`r`), each side takes the opposite of its colour in
game `r`; otherwise the side with the low salt plays white when the low bit of `D[8]` is 0.

Because the terms are bound into the id, two sides that disagree on them (a misread version, a forged sync) end
"out of step", never in a timed game on one side and an untimed one on the other.

The mode never changes a game's deal. A game begun on 1.0.2 (deal 1) goes on untimed in either envelope; a deal 2
game takes only version 2 frames, and a version 1 frame naming it is out of step. The toss decides which deal places
a `sync`: for this side's game, the game's deal; to complete a toss, the deal that toss is for (a `sync` naming the
other deal of the same salts is a bad message and starts nothing). Deal 1 needs a `sync` with no terms; deal 2 never
comes in a version 1 frame.

## Play

- A `move` is taken when it names this side's game and the next ply number, it is the sender's turn, and it is legal.
  A `move` with an old `n` and the same ply is a repeat and changes nothing. Anything else is reported and answered
  with this side's state (at most once a second), so an honest peer that fell out of step catches up.
- A move may be made while the contact's Chess is closed. Frames stay live-only: the move is kept by its own side and
  travels in the `sync` sent when the contact opens Chess.
- A `sync` is taken only as far as it is provable: the same game and salts (one of them this side's own), and a
  history that is this side's plus at most one legal ply of the sender's. Anything longer or different is "out of
  step", and a new game gives up both: the side out of step keeps the contact's game id until a new game begins, so
  its next `seek` names both in `a`.
- A resignation and a move made while the contact was away, or one that crossed its `resign`: when a `sync` with the
  sender's resignation is one ply short of this side's history and that ply is this side's own (the sender never saw
  it), the ply is dropped, since the game ended before it, and this side sends the matching `sync`. A `resign` frame
  names no ply, so this holds also when its `resign` came first: the `sync` the resigner sends on the crossing move
  says where it resigned. The resigner, holding its own end, keeps its history when a `sync` is its own plus one ply
  with no end (or the same end), and answers a `sync` with no end with its own.
- Every `draw`, `takeback`, `ack`, `flag` and `dispute` names the ply count `n` it is about. One whose `g` or `n`
  differs from this side's game is ignored.
- A `sync`'s end `x` is taken only when this side could have reached it:
  - `resign` by the sender;
  - `agreed` when this side's own offer stood at that ply;
  - `time` with the sender out of time, with `clock` named by both (this side out of time only through a claim it
    accepted, which already ended the game here);
  - `aborted` only before ply 2, with `abort` named by both;
  - `disputed` only when this side sent or received a claim at that ply.

  Anything else is a bad message and changes nothing. A `sync` whose end differs from this side's own, on the same
  history, is two ends that crossed: see Ends that cross.

## Game flow (Chess 2.2.0)

### Draw offers

A `draw` offer names the ply count `n` it was made at; an `accept` or `decline` names the same `n`. With a contact
whose hello names `takeback` (2.2.0 or later), an offer stands through its own side's next move and lapses when the
other side moves: moving instead of answering declines it. A `sync`'s `d` = [offerer, n] is taken at this ply count,
or one ply back when that ply is the offerer's own. A side offers once per own move. With an older contact, and in
version 1, any move clears an offer, as in Chess 1.0.2, so the two sides never disagree about one.

With such a contact (one that names no `takeback`: Chess 2.0.x, 2.1.x, and 1.0.2 in version 1), an answer can still
cross the offerer's next move: the contact can answer only while it does not hold that move, since the move clears
the offer there as it arrives, and its accept ends the game at the offer's ply on its side. So the offerer keeps the
ply count of its offer that its own move cleared (`dl` in the record) until the next move, and an `accept` naming
that ply count (in version 1, an `accept`, which names none) that arrives while it holds exactly one ply more, its
own, ends the game there: that ply is dropped, and the game ends agreed with the history the accepter holds. A `sync`
with `agreed` at that ply count is taken the same way, so a lost accept, a reload or a reconnect ends it too. Nothing
proves when the move reached the contact, so such an accept counts only while it may have crossed the move: within
5 s of the first frame carrying the move going out to the contact open (`dt` in the record, kept across a reload),
and until a frame of the contact's names the move as held (an `ack`, a `sync` or an offer at that ply count, or its
next move). A move that ended the game on the board (a mate, say) is never dropped. Outside that, the move stands;
a `sync` with `agreed` at the offer's ply count shows "your games differ" (out of step) once, which is what the
two sides hold when the move was a mate. A `decline` that crossed the move changes nothing. An answer that comes
after a move of the contact's is stale and refused, as before. Known limit: when the offerer is the older Chess and this side accepts, the offerer
keeps its move and refuses the accept, so the two still end apart; only the offerer can drop its own move.

An accept may cross the offerer's next move. Its `n` is the offer's either way, so the offerer cannot tell from it
whether the accepter saw that move: when it holds one ply more than `n`, its own, it does not end the game from the
frame but sends its `sync`, and the accepter's `sync` (with `x` = agreed) decides. A `sync` with `agreed` is taken at
the offer's ply count `n` with this side one ply ahead, its own: that ply is dropped (also a mate), as for a
resignation, and both sides hold the same history.

A side answers a `sync` with its own at most once a second for the same disagreement (the two ply counts and ends),
so two sides that disagree never send syncs back and forth for ever.

### Ends that cross (the `settle` feature)

Two ends cross when each side ends the game before the other's end reaches it: a draw accepted as the offerer
resigns, both resigning at once, a resignation as the contact's flag falls. Each side then holds its own end. Both
settle to the same one:

1. **The rule** (`settleEnd` in `src/protocol.ts`): on the same history (the same plies and takeback epoch), the end
   whose kind comes first in `time`, `resign`, `aborted`, `disputed`, `agreed` stands; of two resignations, the one
   of the side to move. Both sides compute it from the same two ends, whichever is their own.
2. **Live.** A `resign`, a `flag` by its sender at this side's ply count, or a `draw` accept that arrives after this
   side's own, different end, with `settle` named by both: this side sends its `sync`, at most once a second for the
   same disagreement. Those frames do not say which plies their sender held; the syncs do.
3. **A `sync`** with the same history and a different `x`: when the rule picks the sender's end, this side takes it,
   and only when it could have reached it (the checks in Play: a peer still ends a game only with its own loss, or
   with no result); when the rule picks this side's own, it keeps it and answers with its `sync` (to a contact that
   names `settle`), at most once a second, so the sender takes it. A `sync` with the same end changes nothing and is
   not answered, so the exchange stops once both hold the rule's end. Each side's `sync` on a reopen or a reconnect
   settles the same way. The settled end is saved as `x`, as any end; nothing else is stored.
4. **An older contact** (2.3.1 or older: no `settle`) keeps its own end and never answers. This side still applies
   the rule to the contact's `sync` (sent on the contact's next open or a reconnect) and takes the contact's end when
   the rule picks it, so both then show it. When the rule picks this side's own, each shows its own, as before this
   rule, and nothing is sent back for it.

Why this order: an agreement stands only when nothing crossed it (the other end shows that side had moved on from
its offer, and a side that already ended can no longer check an accept against its offer). A flag fell at a moment
the flagger's own clock measured (C2, C6), and once its time is up a side's later actions count for nothing; a
resignation carries no time. Two resignations have no order, and the side to move is the one the game waited for.
No end carries a time of its own, so each side's clock cannot be gamed to win a crossing.

### Takebacks (the `takeback` feature)

1. The asker sends `takeback {g, n, o: "ask", h}`, with `n` the ply count after undoing its last move (one ply back
   when the contact has not replied, two when it has) and `h` the plies it holds. It keeps the ask as `q` until it is
   answered, and after its own reload sends it again (with the same `h`) when both are open. When the contact's
   Chess closes, the ask lapses on both sides. One ask per own move.
2. The other side shows it only when `h` is its own ply count and `n` is the ply its contact's last move came from;
   anything else is stale. Without `h`, a one-ply ask that crossed the contact's move would read as a two-ply ask
   with the same `n`. A move by the other side lets the ask lapse, and an ask that lapsed or was declined is not shown
   again. A declined ask that comes again (the asker sends it on the contact's open, so the decline was lost in a
   session gap) is declined again, at most once a second. While its ask waits, the asker does not move, resign,
   abort, answer a draw offer or flag itself (its clock runs, and the contact claims as usual, C7): each of those could
   cross the accept. When both ask at once, the ask with the smaller `n` stands and the other lapses, on both sides
   alike.
3. `decline` changes nothing. `accept`: both sides cut the moves to `n` plies and keep `k` for them, so both clocks
   are as they were after ply n-1. The epoch `tb` goes up by one. The asker is to move: its turn starts at the accept
   (`tw`), and so does the other side's bound on it (`ts`, C4). A clamp on a ply taken back goes with it (`ko`, C5).
4. The `sync` carries `tb`. A `sync` with `tb` one lower is the asker that missed the accept (it closed): it gets the
   accept again, with a `sync`, at most once a second; the bound on the asker (`ts`, C4) moves only on the first such
   answer in an epoch, so a replayed `sync` cannot hold it. Likewise a `sync` lacking this side's last ply moves `ts`
   once per ply. One with a higher `tb` is applied only by a side that holds the matching ask `q` (its
   history cut at `q` is the sync's); anything else is out of step.

### Rematches (the `rematch` feature)

After a game ends, a side may send a `seek` with `r` = that game's id and the same `tc`. The other side shows
"Rematch? (5 | 0)" with Accept and Decline, and declines a rematch of a game it does not hold as its last one (`prev`)
or with another time control. Colours swap: deal2 gives each side the opposite of its colour in game `r`. Two
rematch seeks at once have the same terms, so each is the other's acceptance, and they make one game. A side has one
invitation open at a time.

### Abort (the `abort` feature)

Before ply 2, either side may abort: it ends its game with `{why: "aborted"}` (no result, PGN `*`) and sends its
`sync`. A move that crossed the abort is dropped by its mover, as a move that crossed a resignation is. With a contact
that does not name `abort`, Resign stays.

### Premoves

Local, with no frame and no feature: one move queued on the contact's turn and played, checked, timed and sent as an
ordinary move as soon as the contact's move arrives, if it is legal then; otherwise dropped, with nothing sent. A
pawn's premove to the last rank is a queen.

## Names (the `names` feature, Chess 2.3.0)

The client gives an app only the person's own display name in this chat (`context().name`, with the manifest's `name`
permission), never the contact's. So each side sends its own in its `hello` as `n`, and shows the contact's from the
contact's `hello`. Chess sends what the client gives it: the client is to give the name the contact already sees in
this chat, and none when the person shares no name there, so that nothing new leaves the device. A client that gives
no name (one that does not pass it to apps yet) leaves Chess as it is without the permission.

- A `hello` carries `n` only to a contact that shows names. Once the contact's `hello` is in (since it last opened),
  that is whether it named `names`, and nothing else. Before that (a first hello and its retries, a reload) only the
  contact's version can say: 2.3.0 or later (`NAMES_SINCE`). So a later Chess, a fork or a bot that reports 2.3.0 or
  more and names no `names` gets `n` in a first hello and in none after its own.
- When the contact's hello names `names` but ours went without `n` (its version said less: a prerelease, another
  client), a `hello` with `n` and `re: 1` follows; it is never answered. A contact on 2.2.0 or older never receives
  `n`, and version 1 has no hello at all.
- Every `hello` replaces what the one before said: its features, and its name (none, when it has no `n`). The page is
  drawn again on each.
- Without the permission, or with a name that cleans to nothing, no `n` goes, and the strips say "You" and
  "Your contact".
- Cleaning, the same before sending and again on receipt: NFC, then no character of Unicode's "Other" classes (Cc and
  Cf: controls, bidi overrides and isolates, zero-width characters; a lone surrogate; private-use and unassigned code
  points) and no blank that is not a space (the Hangul fillers U+115F, U+1160, U+3164 and U+FFA0, the Braille blank
  U+2800, U+FFFC), whitespace collapsed to one space, trimmed, and cut to 48 code points without splitting a
  surrogate pair. A name with no letter, digit, punctuation or symbol left is no name. A raw `n` over 48 code points
  is cut like any other, never refused: a display field does not stop two sides from pairing. An `n` that is not a
  string still refuses the hello.
- Known limits of the cleaning. The zero-width joiner and non-joiner go with the other format characters, so a name
  that needs them is changed: some Persian and Indic spellings join differently, and a joined emoji (a family, a flag
  of England) falls apart into its parts. A code point a device's Unicode tables do not know yet is removed there.
- The name is shown with `textContent` only: in the player strips, beside a disc with its initials (there is no avatar
  API), in the announcement of the contact's moves, and in the PGN's White and Black tags (escaped there). Beside a
  name, each strip keeps "You" or "Your contact" for a screen reader, as two players can share a name. The initials
  are the first letter or digit of the name's first and last words, one code point each, from the name in upper
  case; a word with none gives its first drawn character (an emoji, a flag), and two such words only the first.
- The contact's name is used only while both hellos name `names`, and it stays while the contact's Chess is closed.
  It is not stored: after this side reloads, the strip and the PGN have it again once the contact's Chess opens, and
  "Your contact" and `?` until then. A contact that sends another name in a later hello is shown, and written in the
  PGN, under the new one.

## Clocks (the `clock` feature, Chess 2.1.0)

A timed game is one whose terms have `tc`, agreed with `clock` named by both hellos. Plies are numbered from 0. P is
the mover's time before its ply n, I the increment, both in ms. The code is `src/clock.ts` (the arithmetic) and
`src/game.ts` (the frames).

- **C1. Increments.** Plies 0 and 1 are untimed and carry no `t`. From ply 2 the increment is added to the mover after
  each move. Each side keeps `k`, the mover's time after each ply: k[0] = k[1] = base, and k[n] = P + I - spent, with
  P = k[n-2]. The time a move took, in the move list, is k[n-2] + I - k[n].
- **C2. Own turn.** A side times its own turn, from the moment it applied the contact's ply (live, or from a sync) to
  its own move, with a monotonic clock while open and the wall time `tw` (kept at turn start) across a reload or a
  close: its clock runs while its Chess is closed on its turn. Its `move` carries `t`, its own time after the move.
- **C3. Grace.** A round trip runs from this side's send of a frame carrying its ply k to the first `ack {n: k+1}`.
  G = 2 x the median of the last 5, within [300 ms, Gmax], Gmax = 1 s when base < 180 s and 2 s otherwise, and Gmax
  before any sample. G bounds this side's own checks and claims; it never decides whether this side accepts a claim
  (C7), since a contact that delays its acks can raise it up to Gmax.
- **C4. Observer bound.** `ts` is when this side first sent a frame carrying its ply k (a `move`, or the `sync` when
  the move was made while the contact was away). It moves to a later send only when the contact's own `sync` showed it
  lacked that ply; a resync after a bad frame never moves it. The side to move sends `ack {g, n}` ("I hold n plies")
  right after applying a ply (before saving it) and, from ply 2, every 2 s on its own turn while the contact is open:
  each one, and the `move` frame itself (frames are never queued), proves the mover had not moved yet. E = arrival of
  the latest proof - ts. E never starts at an ack. A ply adopted from a `sync` is bounded only by the latest ack before
  it.
- **C5. Checks on a reported t** (`move.t`, or `sync.c[mover]` for a ply caught up from a sync): t <= P + I, else it
  is clamped to P + I; and spent = P + I - t >= E - G, else this side keeps P + I - (E - G). A clamp shows "Your
  contact's clock looks off" once per game (also across a reload). A move is never refused for timing. Each side keeps
  its own measure of its own clock, and a later `sync.c` never raises this side's view of the contact's; the
  contact's later reports are read less the clamp (`ko` in the record), so the two move lists differ by exactly the
  clamp, at the clamped ply only.
- **C6. Self-flag.** When its own time reaches 0 on its turn, a side locks its board and sends `flag {g, n, by: self}`.
  The result is a loss, or a draw when the opponent has only K, K+B or K+N (chess.com's rule; FIDE would also ask
  whether any helpmate exists). A side that comes back past its time flags at once; its `sync` carries the end. A
  resignation, a draw offer or answer, or a takeback ask made on its turn once its time is up (before its next tick)
  sends the flag instead, as a move does: the game was lost on time first. Not while its own takeback ask waits: the
  flag could cross the contact's accept, so it waits for the answer, as its tick does.
- **C7. Claim.** The observer sends `flag {g, n, by: mover}` only with a proof whose E > P + G, or when its clamped
  view of the mover is at or below 0; wall time alone never makes a claim. The mover answers from its own clock for
  ply n: now when it holds n plies, at its move when it already made ply n. It accepts with `flag {by: self, n}` only
  with less than 300 ms left (G's floor, which the contact cannot raise), and a claim about a ply it already made only
  when the claim arrives within Gmax of its own send of that ply, as one that crossed the move does; a later one is
  stale. Otherwise it sends `dispute {g, n}` and a `sync`. Either way the game ends at ply n on both sides (on time,
  or "clocks disagree" with no result): a move that crossed the claim is dropped by its mover and held unapplied by
  the claimer, then discarded, also when that move ended the game on the board. While its claim is unanswered the
  claimer neither resigns nor answers a draw. A claim not yet answered goes again when the mover opens Chess, when
  the mover acks without answering it (every 10 s at most), and with the silence resync of C8.
- **C8. Away.** A side may move while the contact's Chess is closed; the contact's turn starts when it applies that
  ply. If the side to move is away, or silent (from ply 2, no frame about this game that passed its checks for 10 s:
  "Your contact's Chess isn't answering"), there is no proof and so no claim: this side shows that side's clock
  running as an estimate, P - (now - ts), and past P + G keeps a pending claim `pc`: "Their time is running out. It
  ends when their Chess is back." It goes when a proof holds; it is dropped when the contact acks in time, or its sync
  shows it never had our ply (its turn then starts afresh). While the contact is silent with both open, this side
  sends its `sync` and any unanswered claim again at once and every 10 s, and a move, flag, dispute or sync refused
  with the contact open goes again on the next tick, so a lost frame never waits for a reopen.
- **C9. Catch-up.** A `sync` carries `c = [white ms, black ms]` after the last ply: after a missed ply, c[mover] is
  that move's t, so both lists show the same times. With `k`, `tw` and `ts` both sides restart their timers, and the
  screens agree to within one-way latency unless C5 clamped.

Trust: these are honest-peer clocks with bounds. Unseen, a modified client can shave up to G per move, and can stop
its clock while it looks offline (no acks, or a peer that keeps saying it never got the move). Beyond that the other
side sees the warning or makes a claim. A false claim wins on time only against a mover with less than 300 ms left:
on its turn, or at a move it made at most Gmax before the claim arrived. Refusing a valid claim turns a loss on time
into no result, never a win, and so does a false claim the mover disputes: either side can end a game with no result
this way. No peer-to-peer design does better without a trusted clock.

## Storage

Per chat, in the broker's storage:

| Key | Value |
|---|---|
| `game` | `{v: 2, g, me, s, dv, sd?, tc?, r?, m, k?, tw?, ts?, x?, d?, dn?, dl?, dt?, tb?, q?, pc?, fl?, ko?, kj?}`: `dv` is the deal (1 or 2). `dl` is the ply count of this side's draw offer that its own move cleared, with a contact that names no `takeback`, kept until the next move, and `dt` the wall time that move first went out (Draw offers). A 1.0.2 record (`v: 1`) reads as `dv: 1`, untimed, same game id. The clocks' part (`k`, `tw`, `ts`, `pc`, `fl`, `ko`, and `kj`, the ply of the latest clamp) is written at turn boundaries, never on a clock tick. `tb` is the takeback epoch, `q` this side's takeback ask |
| `flip` | `{v: 2, salt, dv, peer?, a, tc?, r?}`: the toss going, the deal it is for and the invitation's terms, so a reload sends the same seek. A 1.0.2 record (`v: 1`) reads as `dv: 1` |
| `prev` | `{g, me, tc?}`: the last finished game, for a rematch's colours |
| `prefs` | The settings. From 2.2.0 the record carries `pm: 1`; `premove` is read only from such a record, since 2.0 and 2.1 wrote `premove: false` without a control for it |
