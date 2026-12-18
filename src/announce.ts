/**
 * The page's one polite live region. Moves are announced here in words ("Your contact: knight to f6, check"), with game
 * ends and the notices that are not errors. The status line has no role of its own, so a move is not read twice;
 * errors go to the notice line, which keeps role=alert. What one task says is read together, a line each, in order.
 */
export interface Announcer {
  readonly element: HTMLElement;
  say(text: string): void;
  /** Runs `speak` and keeps all it says: each in a line of its own, read in order, none replacing an earlier one. */
  batch(speak: () => void): void;
}

export function createAnnouncer(): Announcer {
  const element = document.createElement("div");
  element.className = "sr-only announce";
  element.setAttribute("aria-live", "polite");
  element.setAttribute("aria-atomic", "true");
  let last = "";
  let said: string[] | undefined;
  // What the region was given in this task. A screen reader reads it once the task ends, so a second render in the same
  // task (the move a premove plays on the contact's move) adds its lines after these instead of replacing them.
  let task: string[] | undefined;
  const show = (fresh: string[]): void => {
    if (!task) setTimeout(() => (task = undefined));
    const texts = [...(task ?? []), ...fresh];
    task = texts;
    // The same words twice in a row (two "check"s) must still be read: a no-break space makes them new text.
    const again = texts.join("\n") === last;
    last = again ? `${texts.join("\n")} ` : texts.join("\n");
    const lines = again ? [...texts.slice(0, -1), `${texts[texts.length - 1]} `] : texts;
    if (lines.length === 1) element.textContent = lines[0];
    else element.replaceChildren(...lines.map((text) => Object.assign(document.createElement("p"), { textContent: text })));
  };
  return {
    element,
    say(text: string): void {
      if (!text) return;
      if (said) said.push(text);
      else show([text]);
    },
    batch(speak: () => void): void {
      if (said) return speak();
      said = [];
      try {
        speak();
      } finally {
        const texts = said;
        said = undefined;
        if (texts.length) show(texts);
      }
    },
  };
}
