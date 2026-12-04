// @vitest-environment happy-dom
// covers: apps.chess
// A start the client refuses (WISP 1200: a refused call rejects with a bare code such as "failed") leaves Chess's own
// words in the page's language and the next step, not the code alone or a blank page.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fr } from "../src/languages.ts";
import { en } from "../src/strings.ts";
import type { MiniAppApi } from "../src/vendor/miniApp.ts";

afterEach(() => {
  delete (window as { ghostly?: MiniAppApi }).ghostly;
  document.documentElement.removeAttribute("lang");
  document.body.replaceChildren();
  vi.resetModules();
});

const refused = async (): Promise<never> => Promise.reject(new Error("failed"));

/** Opens Chess (src/main.ts) on a broker and waits until #app shows something. */
async function open(api: Partial<MiniAppApi>): Promise<HTMLElement> {
  const root = document.createElement("div");
  root.id = "app";
  document.body.append(root);
  (window as { ghostly?: Partial<MiniAppApi> }).ghostly = {
    context: async () => ({ version: "2.3.1", inChat: true, peer: null, locale: "fr" }),
    storage: { get: refused, set: refused, delete: refused, keys: refused },
    chat: { send: refused, on: () => () => {} },
    ...api,
  };
  await import("../src/main.ts");
  await vi.waitFor(() => expect(root.querySelector(".start-failed")).not.toBeNull());
  return root;
}

describe("a start the client refuses", () => {
  it("says so in the page's language, with what to do, when the saved game cannot be read", async () => {
    const root = await open({});
    expect(document.documentElement.lang).toBe("fr");
    expect(root.textContent).toContain(fr.startFailed);
    expect(root.textContent).toContain(fr.startFailedHint);
    // The board is gone, and the bare code is only a detail behind the ⓘ.
    expect(root.querySelector(".board")).toBeNull();
    expect(root.querySelector(".start-failed")!.textContent).not.toContain("failed");
    expect(root.querySelector("details code")!.textContent).toBe("failed");
  });

  it("says so when the client's context itself is refused, in the browser's language", async () => {
    const root = await open({ context: refused });
    expect(root.textContent).toContain(en.startFailed);
    expect(root.textContent).toContain(en.startFailedHint);
  });
});
