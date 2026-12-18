# Changes

What each published version of Chess changed, newest first. A version is published when its signed bundle,
`app.ghostlyapp`, is committed here and the [Ghostly store](https://github.com/MiguelMedeiros/ghostly-store) lists it
([docs/PUBLISHING.md](docs/PUBLISHING.md)). `sequence` is the number Ghostly orders versions by.

## Unreleased

- A screen reader hears the contact's move when a premove answers it: "Your contact: pawn to e5" and then "You: knight
  to f3", where the premove's move used to replace the contact's before it could be read. A premove that the
  contact's move leaves illegal is said with that move ("Premove cancelled: d1 to d3 is not legal now"), in all 8
  languages; before, only its squares' marks went away while the clock ran.
- The board's coordinates (a to h, 1 to 8) can be read on every square. Each sat in the other square colour, at 2 to
  3:1 against its square on every board, and nearly vanished on a square of the last move or the picked piece (1.3 to
  1.6:1: after castling short, the "e" and "g" under the king and rook). Now each sits on a small chip of its own in
  the board's colours, at 5.6:1 or more whatever the square under it shows.
- Keyboard focus stays in Chess when the game-over card goes away. Before, Rematch, New game, or your contact's
  rematch taking the card's place sent focus back to the top of the page, so a keyboard or screen reader user had to
  find the board again. Now it goes to the invitation's Accept, the new-game panel, or the board.
- When Ghostly cannot give Chess its saved game or the chat's details at start, the page says "Chess could not open"
  and "Close Chess and open it again.", in all 8 languages, with the client's code behind the ⓘ. Before, the board
  gave way to one English word, "failed", or the page stayed blank. The ⓘ is named "Details" for a screen reader,
  and the page follows the device's dark mode when Ghostly could not say which theme to use (it was always light).
- A long timed game stays as quick as a short one. Each move and each review step used to take longer as the game
  went on, since the move list worked out every move's time from scratch: at move 150 a step took three times as long
  as at the start (13 ms instead of 4 ms on a computer, several times that on a phone).
- In a short window with the moves beside the board, such as a phone on its side, no control is drawn under another
  any more. Before, your contact's draw offer or takeback ask covered the Sounds, Flip board and Settings buttons, and in
  French, Spanish, Portuguese and Italian Resign went below the page (at 480x320, the tools sat under Take back even
  with no offer). Now the move list gives way, down to one row, and while your contact's takeback ask stands (its
  words take two lines) the opening's name too.
- A move the chat could not send while your contact still had Chess open goes again by itself a moment later. Before,
  it went again only in a timed game still going on: in an untimed game, or with a move that ended the game (a mate),
  your contact waited for it until one of you opened Chess again.
- What happens at once is heard together: a screen reader's line no longer replaces the news said just before it. A
  rematch the contact accepts while you review the old game says "Back to the game" and then your colour and whose
  move it is; before, only "Back to the game" was left. A game that opens with the contact's draw offer (or takeback
  ask) standing says your colour and turn, then the offer, and a mating move is read before the game's end.
- A game that starts is spoken: a screen reader says the colour you play and whose move it is ("You play white. Your
  move"), at a first game, a rematch and when a game in progress opens. Before, nothing was said, so a player who got
  white waited for a move that was theirs to make. In all 8 languages.
- Reviewing the game is spoken. Each step of the review (‹ › « », the arrow, Page and Home/End keys) is read
  ("Reviewing move 3 of 4, White: knight to f3"), and its end too ("Back to the game"). The board's name says that it
  shows a past position ("Chessboard, reviewing move 3 of 4"). Enter, Space or a click on the reviewed board says
  why no move is made there and, while the game goes on, how to get back to it. A king in check has "in check" in
  its square's name, not only its red glow. In all 8 languages.
- On a phone, a tap on the pawn and a tap on the last rank open the promotion picker, and it stays open. Before, the
  second tap also picked the queen, which opens right under the finger, so a pawn moved with taps always became a queen.
- With a contact on Chess 1.0.2 (or a build without takebacks, such as 2.0 or 2.1), a draw they accept as you make
  your next move now ends the game agreed on both sides, at the move you offered on: your move is taken back. Before,
  they saw the draw, and you kept playing with "bad message" notices, also after a reconnect. Only an accept that can
  have crossed your move counts (a few seconds, and only until their side shows it has the move), and a move that
  ended the game, such as a mate, is never taken back: then the two games differ. A draw they decline that
  way no longer shows a notice. When they offer and you accept as they move, the two games still end apart: only their
  side can take that move back.
- A new game invited right after a resignation, while the connection comes back, now starts in step on both sides.
  Before, the inviter could read "Your games differ. Start a new one?" on the new game while the contact was playing
  it: a late sync of the game just given up was taken as the contact's current game. Such a sync is now answered with
  the new game, also after a reload.

## 2.3.1 (sequence 5)

- Chess has its own icon (`icon.png` in the bundle, 512 x 512): the Ghostly ghost and a black knight on a green board,
  drawn by `scripts/icon.mjs`. Ghostly showed the generic app mark before. Nothing else changed.

## 2.3.0 (sequence 4)

The first version published from this repository, and the first since 1.0.2. Versions 1.1.0 to 2.2.0 were steps on
the way and were never published: this entry is everything since 1.0.2.

### The board

- Drawn pieces (the cburnett set) on a green board, with coordinates, and the last move, the legal moves and a check
  marked. A second piece set (Classic) and other board colours are in the settings.
- Pieces move by drag and drop, with a mouse or a finger, or by a tap on the piece and a tap on the square. The
  keyboard still plays the whole game.
- A promotion picker over the file, or always a queen (a setting). A Flip button turns the board.
- Settings are kept per chat: board colours, piece set, coordinates, legal moves, sounds, premoves, always a queen.
- The layout fits a 320 px phone, Desktop's 560x640 chat-app window and a wide panel, and the board keeps its size
  while a game goes on.

### The panel

- A move list in SAN with move numbers. Each move is a button: press one to review the game from there, with first,
  back, play, forward and back to live. The contact's moves still arrive while reviewing.
- The opening's name and ECO code, from the position, so transpositions are found.
- The pieces each side took, beside its name, and the lead in material.
- A game-over card with the result and its reason, and Rematch, New game, Copy PGN and Review.
- Copy PGN: the whole game as PGN, with the players, the opening, the time control and each move's clock. It says
  Copied only when the copy worked; otherwise the text stays selected, ready to copy by hand.
- Sounds for moves, captures, checks, castling, promotions, the start and the end, made in the page (no audio file).
  They start after the first tap, and a speaker button mutes them.
- A screen reader hears each move and the end of the game in words.

### Starting a game

- A new-game panel: Unlimited, or a time control. The contact gets an invitation card with the terms, and accepts or
  declines. Who plays white is still tossed by both sides, so neither can choose.
- An invitation or a move made while the contact has Chess closed is kept, and goes when they open it.

### Clocks

- Time controls: 1 min (bullet), 3 min + 2 s and 5 min (blitz), 10 min (rapid), 30 min (classical), or no clock.
- Both clocks show in the players' strips, and the move list shows the time each move took.
- A warning sound and a red clock when time runs low. A side that runs out loses on time, or draws when the other
  side could never mate.
- After a reload or a lost connection the clocks catch up with what both sides agree on.

### During a game

- Offer a draw: the offer stands through your own next move, and one offer per move.
- Takeback: ask to take your last move back; the contact accepts or declines.
- Resign asks first. Before each side has moved, Abort ends the game with no result.
- Rematch from the game-over card: the same time control, colours swapped.
- Premoves: on the contact's turn, queue one move. It is played when theirs arrives, if it is still legal.

### Players

- Each strip shows the player's name as the chat shows it, beside a disc with their initials. Without a name it says
  "You" and "Your contact", as before.
- The PGN's White and Black are the players' names.

### What someone on 1.0.2 should know

- **Chess asks for one more permission, your name.** It reads your display name in the chat to show it to your
  contact, who already sees it in the chat. Ghostly asks before it updates an installed Chess. Someone who declines
  stays on 1.0.2, gets no later version, and can still play with a contact on 2.3.0.
- A game begun on 1.0.2 goes on after either side updates.
- With a contact still on 1.0.2, games are untimed and start by themselves as they did, with no takeback, rematch,
  abort or names, and Chess says the rest comes when the contact updates.

### For developers

- Chess speaks protocol 2 with a contact on Chess 2.0.0 or later, and the protocol of 1.0.2, exactly, with an older
  one. Which is spoken is decided on each open. [docs/protocol.md](docs/protocol.md) describes both, for a bot or
  another client.
- The signed bundle is now published from this repository (`app.ghostlyapp` at the root), and the manifest's `sources`
  names it. The store keeps the listing only.
- The page is one HTML file of 260,648 bytes, under its 256 KiB budget.

### Known limits

- The contact's name is not kept with the game: after a reload with the contact away the strip says "Your contact"
  and the PGN has `?` until they open Chess again.
- Zero-width joiners are removed from names with the other invisible characters, so a few names join differently and
  a joined emoji falls apart.
- The invitation card says "Your contact invites you", without the name.
- On an iPhone's web app the ring/silent switch mutes the sounds.

## 1.0.2 (sequence 3)

Fixes after 1.0.1. Published from the Ghostly repository (`apps/mini/chess`), with the bundle in the store.

## 1.0.1 (sequence 2)

Moves are sent and kept, and the second side to open no longer waits.

## 1.0.0 (sequence 1)

The first Chess: a game with a contact in a 1:1 chat, colours tossed by both sides, kept per chat.
