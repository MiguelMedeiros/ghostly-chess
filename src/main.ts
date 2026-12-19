/**
 * Chess, a Ghostly mini-app. The runner gives it `window.ghostly` (the broker, see src/vendor/miniApp.ts); opened
 * outside the runner in a dev server, it plays alone on a stand-in broker that keeps nothing.
 */
import type { MiniAppApi } from "./vendor/miniApp.ts";
import { ChessController } from "./game.ts";
import { pickLanguage, stringsFor, type Strings } from "./strings.ts";
import { PrefsStore } from "./prefs.ts";
import { mountChess } from "./ui.ts";
import "./style.css";

/** A broker that keeps nothing, for `vite` in a browser tab. */
function standIn(): MiniAppApi {
  const store = new Map<string, unknown>();
  return {
    context: async () => ({ version: "dev", inChat: false, peer: null }),
    file: async () => new ArrayBuffer(0),
    storage: {
      get: async (key) => store.get(key) as never,
      set: async (key, value) => void store.set(key, value),
      delete: async (key) => void store.delete(key),
      keys: async () => [...store.keys()],
    },
    chat: { send: async () => Promise.reject(new Error("not in a chat")), on: () => () => {} },
    close: async () => {},
  };
}

async function main(): Promise<void> {
  const root = document.getElementById("app")!;
  const api = (window as { ghostly?: MiniAppApi }).ghostly ?? standIn();
  // Made before anything is awaited: it listens to the chat from the start (see ChessController's constructor).
  const game = new ChessController(api);
  let strings = speak(navigator.language);
  let unmount: (() => void) | undefined;
  try {
    const context = await api.context();
    const dark = context.theme ? context.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    strings = speak(context.locale ?? navigator.language);
    // The settings of this chat (the board's colours, its orientation...), read before the board is drawn.
    const prefs = new PrefsStore(api);
    await prefs.load();
    unmount = mountChess(root, game, strings, prefs);
    await game.start();
  } catch (error) {
    // Nothing half-started stays behind: the board's listeners and the controller's chat subscriptions go.
    unmount?.();
    game.stop();
    // A refused context() gave no theme: the browser's, as the board would have had.
    if (!document.documentElement.dataset.theme) {
      document.documentElement.dataset.theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    // A refused call rejects with a bare code (WISP 1200, "failed"...): Chess says it in its own words, the code
    // behind the ⓘ.
    const code = document.createElement("code");
    code.textContent = String(error instanceof Error ? error.message : error);
    const summary = document.createElement("summary");
    summary.textContent = "ⓘ";
    summary.title = strings.startFailedDetails;
    summary.setAttribute("aria-label", strings.startFailedDetails);
    const details = document.createElement("details");
    details.append(summary, code);
    const title = document.createElement("strong");
    title.textContent = strings.startFailed;
    const text = document.createElement("p");
    text.className = "start-failed";
    text.setAttribute("role", "alert");
    text.append(title, document.createElement("br"), strings.startFailedHint);
    root.replaceChildren(text, details);
  }
}

/** Sets the page's language and direction from a locale; its words. */
function speak(locale: string): Strings {
  const language = pickLanguage(locale);
  document.documentElement.lang = language;
  document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  const strings = stringsFor(language);
  document.title = strings.title;
  return strings;
}

void main();
