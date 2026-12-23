"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";

type Entry = { id: string; query: string; title: string; summary: string; parts: number; model: string; createdAt: number };
type Theme = "light" | "dark";
type State =
  | { kind: "idle" }
  | { kind: "choose"; query: string }
  | { kind: "loading"; query: string; stage: string; chars: number; started: number; model?: string; parts?: number; flows?: number }
  | { kind: "ready"; entry: Entry; cached: boolean; theme: Theme }
  | { kind: "error"; query: string; message: string };

const QUICK_START = ["Human Heart", "Knee Joint", "Human Brain", "Human Lungs", "Turbofan Jet Engine"];

const SUGGESTIONS = [
  "Knee joint",
  "Human eye",
  "Kidney nephron",
  "Inner ear",
  "Four-stroke car engine",
  "Toilet cistern",
  "Mechanical watch",
  "Disc brake",
  "Espresso machine",
];

const RECENT_KEY = "anatomy:recent";
// Same rules as normalize() in lib/anatomy/cache.ts, so "The Heart!" and "heart" share one figure.
const norm = (q: string) =>
  q.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, " ").replace(/\s+/g, " ").trim().replace(/^(the|a|an)\s+/, "").slice(0, 80);

function currentTheme(): Theme {
  const saved = localStorage.getItem("anatomy:theme");
  if (saved === "light" || saved === "dark") return saved;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function readRecent(): Entry[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
  } catch {
    return [];
  }
}

type ViewMode = "textbook" | "tap";
const PHONE = "(max-width: 767px), (max-height: 500px)";
/** Textbook overview on computers and tablets, Tap to identify on phones, unless the visitor picked one */
function defaultMode(): ViewMode {
  const saved = localStorage.getItem("anatomy:mode");
  if (saved === "textbook" || saved === "tap") return saved;
  return matchMedia(PHONE).matches ? "tap" : "textbook";
}

/** iPhone Safari cannot hide its own bars for a website; only a Home Screen icon does that */
const inIphoneSafari = () =>
  /iPhone|iPod/.test(navigator.userAgent) &&
  !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent) &&
  !matchMedia("(display-mode: standalone)").matches &&
  !(navigator as Navigator & { standalone?: boolean }).standalone;

const crumbTitle = (q: string) =>
  q.replace(/\s+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());

export default function Explorer() {
  const [query, setQuery] = useState("");
  /** the broader view a detailed one was opened from (breadcrumb back to it) */
  const [crumb, setCrumb] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const exportMenu = useRef<HTMLDetailsElement>(null);
  const exportSheet = (blank: boolean) => {
    exportMenu.current?.removeAttribute("open");
    setExporting(true);
    frameRef.current?.contentWindow?.postMessage({ type: "anatomy:export", blank }, "*");
    setTimeout(() => setExporting(false), 8000);
  };
  const [state, setState] = useState<State>({ kind: "idle" });
  const [recent, setRecent] = useState<Entry[]>([]);
  const [theme, setTheme] = useState<Theme>("light");
  const [mode, setModeState] = useState<ViewMode>("textbook");
  const pickMode = (m: ViewMode) => {
    setModeState(m);
    try { localStorage.setItem("anatomy:mode", m); } catch {}
  };
  const [immersiveOn, setImmersive] = useState(false);
  const immersive = immersiveOn && state.kind === "ready"; // only a model fills the screen, never the search or progress pages
  const [menu, setMenu] = useState(false);
  const appRef = useRef<HTMLDivElement>(null);
  /** tells the figure how much of it the floating phone header and the phone's safe areas cover */
  const sendChrome = useCallback(() => {
    if (!appRef.current) return;
    const cs = getComputedStyle(appRef.current);
    const phone = matchMedia(PHONE).matches;
    frameRef.current?.contentWindow?.postMessage({
      type: "anatomy:chrome",
      full: immersive,
      top: phone ? (parseFloat(cs.paddingTop) || 0) + (immersive ? 0 : 56) : 0,
      bottom: phone ? parseFloat(cs.paddingBottom) || 0 : 0,
    }, "*");
  }, [immersive]);
  useEffect(() => {
    sendChrome();
    addEventListener("resize", sendChrome);
    return () => removeEventListener("resize", sendChrome);
  }, [sendChrome]);
  const [now, setNow] = useState(0);
  const viewerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const memo = useRef(new Map<string, Entry>());

  // ---------- theme
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only state, read once after hydration
    setTheme(currentTheme());
    setModeState(defaultMode());
  }, []);
  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ type: "anatomy:mode", mode }, "*");
  }, [mode]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    frameRef.current?.contentWindow?.postMessage({ type: "anatomy:theme", theme }, "*");
  }, [theme]);

  // ---------- recent list: local first, then the server's cache
  const remember = useCallback((list: Entry[]) => {
    const seen = new Set<string>();
    const merged = list.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true))).slice(0, 24);
    merged.forEach((e) => memo.current.set(norm(e.query), e));
    setRecent(merged);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(merged));
    } catch {}
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only state, read once after hydration
    remember(readRecent());
    fetch("/api/diagrams")
      .then((r) => r.json())
      .then((d: { entries: Entry[] }) => {
        // The server's cache is the source of truth: drop anything only this
        // browser remembers (deleted or cleared on the server), so a click
        // never points at a figure that is gone or out of date.
        memo.current.clear();
        remember(d.entries ?? []);
      })
      .catch(() => {});
  }, [remember]);

  // ---------- "View in detail" from inside a model opens that part as its own model
  const runRef = useRef<(q: string) => void>(() => {});
  const shownRef = useRef<string | null>(null);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      const d = e.data as { type?: string; query?: unknown };
      if (d?.type === "anatomy:detail" && typeof d.query === "string" && d.query.length < 120) runRef.current(d.query);
      // the Labels button inside the figure switched the view mode: keep the toggle up here in step
      const m = (e.data as { type?: string; mode?: unknown })?.mode;
      if (d?.type === "anatomy:mode" && (m === "tap" || m === "textbook")) pickMode(m);
      // a study sheet the figure drew: save it (the sandboxed frame cannot download by itself)
      const x = e.data as { type?: string; url?: unknown; name?: unknown; error?: unknown };
      if (x?.type === "anatomy:exported") {
        setExporting(false);
        if (typeof x.url !== "string" || !x.url.startsWith("data:image/png;base64,")) return;
        const a = document.createElement("a");
        a.href = x.url;
        a.download = typeof x.name === "string" ? x.name.slice(0, 120) : "anatomy.png";
        document.body.append(a);
        a.click();
        a.remove();
      }
    };
    addEventListener("message", on);
    return () => removeEventListener("message", on);
  }, []);

  // ---------- opening a model: phones go straight to full screen
  const show = useCallback((entry: Entry, cached: boolean) => {
    setState({ kind: "ready", entry, cached, theme: currentTheme() });
    if (matchMedia(PHONE).matches) setImmersive(true);
  }, []);
  /** back to a normal page (search, view choice) */
  const leave = useCallback(() => {
    abortRef.current?.abort();
    setImmersive(false);
    setMenu(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }, []);

  // ---------- a model was picked: ask how to show it before opening or building it
  const choose = useCallback((raw: string, push = true) => {
    const q = raw.trim();
    if (!q) return;
    leave();
    setQuery(q);
    setCrumb(null);
    setState({ kind: "choose", query: q });
    scrollTo(0, 0);
    if (push) history.pushState({}, "", `${location.pathname}?${new URLSearchParams({ pick: q })}`);
  }, [leave]);

  // ---------- generation
  const run = useCallback(
    async (raw: string, opts: { force?: boolean; push?: boolean; replace?: boolean; from?: string | null } = {}) => {
      const q = raw.trim();
      if (!q) return;
      setQuery(q);
      if (!opts.force) setCrumb(opts.from ?? null); // a regenerate keeps the trail; anything else starts its own
      if (opts.push !== false) {
        const url = new URL(location.href);
        url.searchParams.delete("pick");
        url.searchParams.set("q", q);
        if (opts.from) url.searchParams.set("from", opts.from);
        else url.searchParams.delete("from");
        // the view choice gives way to the model, so Back from a model skips it
        if (opts.replace) history.replaceState({ q }, "", url);
        else history.pushState({ q }, "", url);
      }
      // Instant path: already seen in this browser.
      const known = !opts.force && memo.current.get(norm(q));
      if (known) {
        show(known, true);
        return;
      }
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setState({ kind: "loading", query: q, stage: "starting", chars: 0, started: Date.now() });
      try {
        const res = await fetch("/api/generate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: q, force: !!opts.force }),
          signal: ac.signal,
        });
        if (!res.body) throw new Error("No response from the server.");
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = block.match(/^event: (.*)$/m)?.[1];
            const data = block.match(/^data: (.*)$/m)?.[1];
            if (!ev || !data) continue;
            const d = JSON.parse(data);
            if (ev === "progress") {
              setState((s) =>
                s.kind === "loading"
                  ? {
                      ...s,
                      stage: d.stage ?? s.stage,
                      chars: d.chars ?? s.chars,
                      model: d.model ?? s.model,
                      parts: d.parts ?? s.parts,
                      flows: d.flows ?? s.flows,
                    }
                  : s,
              );
            } else if (ev === "done") {
              const entry = d.entry as Entry;
              memo.current.set(norm(q), entry);
              remember([entry, ...readRecent()]);
              show(entry, !!d.cached);
            } else if (ev === "error") {
              setState({ kind: "error", query: q, message: d.message });
            }
          }
        }
        setState((s) => (s.kind === "loading" ? { kind: "error", query: q, message: "The connection closed early. Try again." } : s));
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        setState({ kind: "error", query: q, message: (e as Error).message || "Something went wrong." });
      }
    },
    [remember, show],
  );
  const start = (m: ViewMode) => {
    if (state.kind !== "choose") return;
    pickMode(m);
    // browsers with real full screen only allow it during a tap, so ask now when the model opens at once
    if (matchMedia(PHONE).matches && document.fullscreenEnabled && memo.current.has(norm(state.query)))
      appRef.current?.requestFullscreen?.({ navigationUI: "hide" }).catch(() => {});
    run(state.query, { replace: true });
  };
  useEffect(() => {
    runRef.current = (q) => void run(q, { from: shownRef.current });
  }, [run]);
  useEffect(() => {
    shownRef.current = state.kind === "ready" ? state.entry.query : null;
  }, [state]);

  // ---------- URL (?q=) and back/forward
  useEffect(() => {
    const u = new URL(location.href);
    const q = u.searchParams.get("q");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only state, read once after hydration
    if (q) run(q, { push: false, from: u.searchParams.get("from") });
    else if (u.searchParams.get("pick")) choose(u.searchParams.get("pick")!, false);
    const onPop = () => {
      const u2 = new URL(location.href);
      const q2 = u2.searchParams.get("q");
      const pick = u2.searchParams.get("pick");
      if (q2) run(q2, { push: false, from: u2.searchParams.get("from") });
      else if (pick) choose(pick, false);
      else {
        leave();
        setState({ kind: "idle" });
        setQuery("");
      }
    };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, [run, choose, leave]);

  // ---------- elapsed timer while loading
  useEffect(() => {
    if (state.kind !== "loading") return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [state.kind]);

  // ---------- phones: the browser's own bars take the viewer's dark colour while a model is open
  useEffect(() => {
    if (state.kind !== "ready" || !matchMedia(PHONE).matches) return;
    const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const before = metas.map((m) => m.content);
    metas.forEach((m) => { m.content = "#0b0b0d"; });
    return () => metas.forEach((m, i) => { m.content = before[i]; });
  }, [state.kind]);

  // ---------- full screen
  const toggleImmersive = useCallback(async () => {
    // phones keep the two floating buttons in view, so the whole app goes full screen there
    const el = matchMedia(PHONE).matches ? appRef.current : viewerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      return;
    }
    if (immersive) {
      setImmersive(false);
      return;
    }
    if (document.fullscreenEnabled && el.requestFullscreen) {
      try {
        await el.requestFullscreen({ navigationUI: "hide" });
        return;
      } catch {}
    }
    setImmersive(true); // iPhone Safari: no element fullscreen, fill the window instead
  }, [immersive]);
  useEffect(() => {
    const on = () => setImmersive(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setImmersive(false);
    addEventListener("keydown", key);
    return () => {
      document.removeEventListener("fullscreenchange", on);
      removeEventListener("keydown", key);
    };
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    choose(query);
  };
  const home = () => {
    leave();
    setState({ kind: "idle" });
    setQuery("");
    history.pushState({}, "", location.pathname);
  };
  const forget = async (id: string) => {
    await fetch(`/api/diagram/${id}`, { method: "DELETE" }).catch(() => {});
    memo.current.forEach((v, k) => v.id === id && memo.current.delete(k));
    remember(readRecent().filter((e) => e.id !== id));
  };

  const loading = state.kind === "loading";
  const elapsed = loading ? Math.max(0, Math.round(((now || state.started) - state.started) / 1000)) : 0;

  return (
    <div className={`app ${immersive ? "immersive" : ""} ${state.kind === "ready" ? "viewing" : ""}`} ref={appRef}>
      <header className="bar">
        <button className="brand" onClick={home} aria-label="Home">
          <IsoMark />
          <span>3D Visualizer</span>
        </button>
        <form className="search" onSubmit={submit} role="search">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" />
            <path d="M16 16l4 4" />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Any body part or machine: heart, jet engine, knee…"
            aria-label="Body part or machine"
            enterKeyHint="search"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={120}
          />
          <button type="submit" disabled={!query.trim() || loading}>
            {loading ? "Building…" : "Generate"}
          </button>
        </form>
        <button
          className="icon"
          onClick={() => {
            const t = theme === "light" ? "dark" : "light";
            setTheme(t);
            localStorage.setItem("anatomy:theme", t);
          }}
          aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}
        >
          {theme === "light" ? (
            <svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" /></svg>
          ) : (
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
          )}
        </button>
      </header>

      <main className="main">
        {state.kind === "idle" && (
          <section className="home">
            <div className="quick" aria-label="Quick start">
              <span className="quick-k">Quick start</span>
              {QUICK_START.map((s) => (
                <button key={s} className="pill" onClick={() => choose(s)}>
                  {s}
                  {recent.some((e) => norm(e.query) === norm(s)) && <span className="dot" title="Cached, opens instantly" />}
                </button>
              ))}
            </div>
            <h1>See inside anything.</h1>
            <p className="lede phone-only">Type any body part or machine, or start with one of these.</p>
            <p className="lede wide-only">
              Type a body part or a machine. Gemini builds a 3D model you can spin all the way round, cut open, and explore
              with clickable parts, callout lines and animated flow. Searches you have made before open instantly from the local cache.
            </p>
            <h2>More ideas</h2>
            <div className="chips">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="chip" onClick={() => choose(s)}>
                  {s}
                </button>
              ))}
            </div>
            {recent.length > 0 && (
              <>
                <h2>Cached figures</h2>
                <ul className="recent">
                  {recent.map((e) => (
                    <li key={e.id}>
                      <button className="card" onClick={() => choose(e.query)}>
                        <span className="t">{e.title}</span>
                        <span className="m">
                          {e.parts} parts · {e.query}
                        </span>
                      </button>
                      <button className="x" aria-label={`Remove ${e.title} from cache`} onClick={() => forget(e.id)}>
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}

        {state.kind === "choose" && (
          <ViewChoice
            title={recent.find((e) => norm(e.query) === norm(state.query))?.title ?? crumbTitle(state.query)}
            saved={recent.some((e) => norm(e.query) === norm(state.query))}
            onPick={start}
            onBack={home}
          />
        )}

        {state.kind === "loading" && (
          <section className="status" aria-live="polite">
            <Drafting />
            <h2>Building “{state.query}” in 3D</h2>
            <Steps state={state} />
            <p className="muted">
              {elapsed}s{state.model ? ` · ${state.model}` : ""} · instant next time
            </p>
            <button className="ghost" onClick={home}>
              Cancel
            </button>
          </section>
        )}

        {state.kind === "error" && (
          <section className="status">
            <h2>Couldn’t draw “{state.query}”</h2>
            <p>{state.message}</p>
            <button className="primary" onClick={() => run(state.query, { force: true, push: false })}>
              Try again
            </button>
          </section>
        )}

        {state.kind === "ready" && (
          <section className="viewer-wrap">
            <div className="viewer-head">
              {crumb && norm(crumb) !== norm(state.entry.query) ? (
                <nav className="crumbs" aria-label="Breadcrumb">
                  <button type="button" onClick={() => run(crumb, { from: null })} title={`Back to ${crumbTitle(crumb)}`}>
                    {crumbTitle(crumb)}
                  </button>
                  <span aria-hidden="true">›</span>
                  <h1 title={state.entry.summary} aria-current="page">{state.entry.title}</h1>
                </nav>
              ) : (
                <h1 title={state.entry.summary}>{state.entry.title}</h1>
              )}
              {state.cached && <span className="badge">cached</span>}
              <span className="spacer" />
              <ModeToggle mode={mode} onPick={pickMode} compact />
              <details className="export" ref={exportMenu}>
                <summary className="ghost sm" aria-busy={exporting}>
                  {exporting ? "Exporting…" : <>Export<span className="wide-only">&nbsp;PNG</span></>}
                </summary>
                <div className="menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => exportSheet(false)}>
                    <b>Labeled plate</b>
                    <span>This view with every line, number and name</span>
                  </button>
                  <button type="button" role="menuitem" onClick={() => exportSheet(true)}>
                    <b>Blank worksheet</b>
                    <span>Same lines and numbers, names left blank to fill in</span>
                  </button>
                </div>
              </details>
              <button className="ghost sm" onClick={() => run(state.entry.query, { force: true, push: false })}>
                Regenerate
              </button>
              <a className="ghost sm hide-sm" href={`/api/diagram/${state.entry.id}?v=${state.entry.createdAt}&theme=${theme}`} target="_blank" rel="noreferrer">
                Open
              </a>
              <button className="icon" onClick={toggleImmersive} aria-label="Full screen">
                <svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
              </button>
            </div>
            {/* phones: a slim header floating over the model instead of the site bar and the row above */}
            <div className="phone-head">
              <button
                type="button"
                className="round"
                aria-label={crumb ? `Back to ${crumbTitle(crumb)}` : "Back to search"}
                onClick={() => (crumb && norm(crumb) !== norm(state.entry.query) ? run(crumb, { from: null }) : home())}
              >
                <svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" /></svg>
              </button>
              {/* long formal titles do not fit a phone: show what was searched for instead */}
              <h1>{state.entry.title.length > 26 && state.entry.query.length < state.entry.title.length ? crumbTitle(state.entry.query) : state.entry.title}</h1>
              <button type="button" className="round" onClick={toggleImmersive} aria-label={immersive ? "Exit full screen" : "Full screen"}>
                <svg viewBox="0 0 24 24"><path d={immersive ? "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" : "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"} /></svg>
              </button>
              <button type="button" className="round more" onClick={() => setMenu(!menu)} aria-label="Menu" aria-expanded={menu}>
                <svg viewBox="0 0 24 24"><path d="M5 8h14M5 16h14" /></svg>
              </button>
              {menu && (
                <>
                  <button type="button" className="phone-veil" aria-label="Close menu" onClick={() => setMenu(false)} />
                  <div className="phone-menu">
                    <ModeToggle mode={mode} onPick={(m) => { pickMode(m); setMenu(false); }} />
                    <button type="button" onClick={() => { setMenu(false); exportSheet(false); }}>Save labelled image</button>
                    <button type="button" onClick={() => { setMenu(false); exportSheet(true); }}>Save blank worksheet</button>
                    <button type="button" onClick={() => { setMenu(false); run(state.entry.query, { force: true, push: false }); }}>Build this model again</button>
                    <button type="button" onClick={() => { setMenu(false); home(); }}>Search for something else</button>
                  </div>
                </>
              )}
            </div>
            <div className="viewer" ref={viewerRef}>
              <iframe
                ref={frameRef}
                key={`${state.entry.id}-${state.entry.createdAt}`}
                src={`/api/diagram/${state.entry.id}?v=${state.entry.createdAt}&theme=${state.theme}`}
                onLoad={(e) => {
                  e.currentTarget.contentWindow?.postMessage({ type: "anatomy:theme", theme }, "*");
                  e.currentTarget.contentWindow?.postMessage({ type: "anatomy:mode", mode }, "*");
                  sendChrome();
                }}
                title={`${state.entry.title}, interactive cutaway`}
                sandbox="allow-scripts"
                allow="fullscreen"
                referrerPolicy="no-referrer"
              />
              {immersive && (
                <button className="exit" onClick={toggleImmersive} aria-label="Exit full screen">
                  ×
                </button>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

type Loading = Extract<State, { kind: "loading" }>;
const STEPS = [
  { key: "connecting", label: "Connecting to the model" },
  { key: "drawing", label: "Planning the 3D model and cutaway" },
  { key: "parts", label: "Shaping the named parts in 3D" },
  { key: "flows", label: "Adding animated flow" },
  { key: "checking", label: "Checking the model" },
  { key: "saving", label: "Saving to the local cache" },
];

function Steps({ state }: { state: Loading }) {
  const at = Math.max(0, STEPS.findIndex((s) => s.key === state.stage));
  const k = state.chars / 1000;
  // Rough progress: fixed points per step, the drawing steps fill with streamed characters.
  const pct = [4, 8 + Math.min(10, k * 4), 18 + Math.min(64, k * 2), 84 + Math.min(6, k * 0.3), 93, 98][at] ?? 4;
  const detail = (key: string) =>
    key === "connecting" && state.model
      ? state.model
      : key === "drawing" && state.chars
        ? `${k.toFixed(1)}k characters`
        : key === "parts" && state.parts
          ? `${state.parts} so far`
          : key === "flows" && state.flows
            ? `${state.flows} path${state.flows > 1 ? "s" : ""}`
            : "";
  return (
    <div className="steps">
      <div className="bar-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
        <div className="bar-fill" style={{ width: `${pct}%` }} />
      </div>
      <ol>
        {STEPS.map((s, i) => (
          <li key={s.key} className={i < at ? "done" : i === at ? "now" : ""}>
            <span className="tick" aria-hidden="true">{i < at ? "✓" : i === at ? "" : ""}</span>
            <span className="lbl">{s.label}</span>
            {i <= at && detail(s.key) && <span className="det">{detail(s.key)}</span>}
          </li>
        ))}
      </ol>
      {state.stage === "retrying" && <p className="muted">The first model was unusable, asking again…</p>}
    </div>
  );
}

function IsoMark() {
  return (
    <svg viewBox="0 0 32 32" className="mark" aria-hidden="true">
      <path d="M16 4l11 6.3v12.6L16 29 5 22.9V10.3z" className="m-side" />
      <path d="M16 4l11 6.3L16 16.6 5 10.3z" className="m-top" />
      <path d="M16 16.6V29M5 10.3l11 6.3 11-6.3" className="m-edge" />
    </svg>
  );
}

function Drafting() {
  return (
    <svg viewBox="0 0 200 130" className="drafting" aria-hidden="true">
      <ellipse cx="100" cy="112" rx="70" ry="10" className="d-halo" />
      <g className="d-base">
        <path d="M30 80l70 30 70-30-70-30z" className="d-top" />
        <path d="M30 80v8l70 30v-8z" className="d-s1" />
        <path d="M170 80v8l-70 30v-8z" className="d-s2" />
      </g>
      <g className="d-block">
        <path d="M70 58l30 13 30-13-30-13z" className="d-top" />
        <path d="M70 58v22l30 13V71z" className="d-s1" />
        <path d="M130 58v22l-30 13V71z" className="d-s2" />
      </g>
      <path d="M40 40 C 70 20, 130 20, 160 44" className="d-flow" />
    </svg>
  );
}

/** Between picking a model and opening it: the labelled plate, or the bare model with parts to tap */
function ViewChoice({ title, saved, onPick, onBack }: { title: string; saved: boolean; onPick: (m: ViewMode) => void; onBack: () => void }) {
  const last = localStorage.getItem("anatomy:mode"); // only ever rendered in the browser, after a pick
  return (
    <section className="choice" aria-labelledby="choice-h">
      <button type="button" className="choice-back" onClick={onBack}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
        Back
      </button>
      <p className="choice-t">{title}</p>
      <h1 id="choice-h">How do you want to see it?</h1>
      <div className="choice-cards">
        <button type="button" onClick={() => onPick("textbook")}>
          <ChoiceArt labelled />
          <span className="tx">
            <b>Textbook labelled diagram</b>
            <span>The main parts named at once, with lines pointing to them</span>
          </span>
          {last === "textbook" && <em>Last used</em>}
        </button>
        <button type="button" onClick={() => onPick("tap")}>
          <ChoiceArt />
          <span className="tx">
            <b>Tap to see each part</b>
            <span>A clear model with no labels. Tap a part to learn about it</span>
          </span>
          {last === "tap" && <em>Last used</em>}
        </button>
      </div>
      <p className="choice-n">
        {saved ? "" : "This model is new, so it is built after you choose. "}You can switch views at any time with the Labels button.
      </p>
      {inIphoneSafari() && (
        <p className="choice-n">
          To hide Safari’s own bars too, tap Share, then Add to Home Screen, and open 3D Visualizer from its icon.
        </p>
      )}
    </section>
  );
}

function ChoiceArt({ labelled = false }: { labelled?: boolean }) {
  return (
    <svg viewBox="0 0 200 120" className="choice-art" aria-hidden="true">
      <path d="M100 26l32 18v36l-32 18-32-18V44z" className="a-side" />
      <path d="M100 26l32 18-32 18-32-18z" className={labelled ? "a-top" : "a-top hot"} />
      <path d="M100 62v36M68 44l32 18 32-18" className="a-edge" />
      {labelled ? (
        <>
          <path d="M82 44L50 24M80 72L50 72M118 44l32-20M120 72h30M110 90l40 10" className="a-lead" />
          <path d="M18 24h28M18 72h28M154 24h28M154 72h28M154 100h20" className="a-word" />
          <g className="a-dot"><circle cx="82" cy="44" r="2.5" /><circle cx="80" cy="72" r="2.5" /><circle cx="118" cy="44" r="2.5" /><circle cx="120" cy="72" r="2.5" /><circle cx="110" cy="90" r="2.5" /></g>
        </>
      ) : (
        <>
          <circle cx="100" cy="44" r="5" className="a-tap" />
          <circle cx="100" cy="44" r="11" className="a-ring" />
          <rect x="62" y="92" width="76" height="22" rx="7" className="a-card" />
          <path d="M72 100h34M72 107h54" className="a-word" />
        </>
      )}
    </svg>
  );
}

/** Textbook overview (every label at once) or Tap to identify (a clean model, tap for names) */
function ModeToggle({ mode, onPick, compact = false }: { mode: ViewMode; onPick: (m: ViewMode) => void; compact?: boolean }) {
  return (
    <div className={`modes ${compact ? "compact" : ""}`} role="group" aria-label="How to show labels">
      {!compact && <span className="quick-k">View</span>}
      <button type="button" aria-pressed={mode === "textbook"} onClick={() => onPick("textbook")} title="Every label and leader line at once">
        Textbook{compact ? "" : " overview"}
      </button>
      <button type="button" aria-pressed={mode === "tap"} onClick={() => onPick("tap")} title="A clean model: tap any part to see its name">
        Tap{compact ? "" : " to identify"}
      </button>
    </div>
  );
}
