// @vitest-environment happy-dom
// covers: apps.chess
// A start the client refuses (WISP 1200: a refused call rejects with a bare code such as "failed") leaves Chess's own
// words in the page's language and the next step, not the code alone or a blank page.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fr } from "../src/languages.ts";
import type { MiniAppApi } from "../src/vendor/miniApp.ts";

afterEach(() => {
  delete (window as { ghostly?: MiniAppApi }).ghostly;
  document.documentElement.removeAttribute("lang");
  document.documentElement.removeAttribute("data-theme");
  document.body.replaceChildren();
  vi.resetModules();
  vi.restoreAllMocks();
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
    // A screen reader announces it, as every error in Chess (src/announce.ts).
    expect(root.querySelector(".start-failed[role=alert]")).not.toBeNull();
  });

  it("leaves nothing of the half-started board behind", async () => {
    const off = vi.fn();
    const on = vi.fn(() => off);
    const listen = vi.spyOn(document, "addEventListener");
    const unlisten = vi.spyOn(document, "removeEventListener");
    await open({ chat: { send: refused, on } });
    expect(on).toHaveBeenCalled();
    expect(off).toHaveBeenCalledTimes(on.mock.calls.length);
    const keydowns = (spy: typeof listen) => spy.mock.calls.filter(([type]) => type === "keydown").length;
    expect(keydowns(listen)).toBeGreaterThan(0);
    expect(keydowns(unlisten)).toBe(keydowns(listen));
  });

  it("says so when the client's context itself is refused, in the browser's language", async () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("fr-FR");
    const root = await open({ context: refused });
    expect(document.documentElement.lang).toBe("fr");
    expect(root.textContent).toContain(fr.startFailed);
    expect(root.textContent).toContain(fr.startFailedHint);
  });

  it("keeps the browser's dark theme when the client's context itself is refused", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) => ({ matches: query === "(prefers-color-scheme: dark)", media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList,
    );
    await open({ context: refused });
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("names the ⓘ in the page's language", async () => {
    const root = await open({});
    expect(root.querySelector("details summary")!.getAttribute("aria-label")).toBe(fr.startFailedDetails);
  });

  it("shows the client's code as text", async () => {
    const root = await open({ context: async () => Promise.reject(new Error("<b>x</b>")) });
    expect(root.querySelector("b")).toBeNull();
    expect(root.querySelector("details code")!.textContent).toBe("<b>x</b>");
  });
});
