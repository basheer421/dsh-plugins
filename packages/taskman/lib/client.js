// Hand-written client bundle in the dsh-client-modules factory format (no build step).
// Task Manager: a left-rail row ("Tasks") and its page in the root `main` slot.
//
// Two sources:
//   host  - /plugins/dsh-taskman/procs: CPU and memory of every DSH process (+10 min history)
//   page  - a passive recorder that is always on and nearly free: slow frames (> 50 ms) with the
//           scripts that caused them (Long Animation Frames API), and every 5 s the list of running
//           animations. Snapshots are taken while the chat is on screen, since opening this page
//           replaces the chat and would hide what the chat was doing.
window.__ModuleLoader__.load({
	id: "dsh-taskman",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const h = react.createElement;

		const PANEL_ID = "dsh-taskman";
		const ROUTE = "/plugins/dsh-taskman/procs";
		const END = "/plugins/dsh-taskman/end";
		const KEEP_MS = 10 * 60 * 1000;

		// ── passive page recorder ──────────────────────────────────────────
		const rec = { frames: [], anim: null, pageOpen: false };

		const plainClass = (el) => {
			const c = (el?.getAttribute?.("class") || "").split(/\s+/).find(Boolean) || el?.tagName?.toLowerCase() || "?";
			return c.replace(/^_?([A-Za-z][\w-]*?)_[a-z0-9]{5}_\d+$/, "$1");
		};
		const whoOwns = (el) => {
			const p = el?.closest?.("[data-plugin]")?.dataset.plugin;
			return p ? `plugin ${p}` : "DSH";
		};
		const sourceName = (url) => {
			if (!url) return "unattributed";
			const m = url.match(/(dsh-[a-z0-9-]+|@deepseek-ai\/[a-z0-9-]+)/);
			if (m && !/dsh-web-frontend/.test(m[1])) return m[1];
			if (/\/assets\/index-/.test(url)) return "DSH core";
			return url.split("/").slice(-2).join("/").slice(0, 60);
		};

		function snapshotAnimations() {
			const list = document.getAnimations().filter((a) => a.playState === "running");
			const groups = new Map();
			for (const a of list) {
				const el = a.effect?.target;
				const name = a.animationName || a.transitionProperty || "script";
				const key = `${name}|${plainClass(el)}`;
				const g = groups.get(key) ?? groups.set(key, { name, element: plainClass(el), owner: whoOwns(el), count: 0, infinite: false, onScreen: 0 }).get(key);
				g.count++;
				if (a.effect?.getTiming?.().iterations === Infinity) g.infinite = true;
				const r = el?.getBoundingClientRect?.();
				if (r && r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && el.checkVisibility?.() !== false) g.onScreen++;
			}
			rec.anim = {
				at: Date.now(),
				total: list.length,
				groups: [...groups.values()].sort((a, b) => b.onScreen - a.onScreen || b.count - a.count),
				dom: document.getElementsByTagName("*").length,
				heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
			};
		}

		function startRecorder() {
			let obs = null;
			if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
				obs = new PerformanceObserver((l) => {
					for (const e of l.getEntries()) {
						rec.frames.push({
							t: performance.timeOrigin + e.startTime,
							dur: e.duration,
							render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0,
							scripts: (e.scripts || []).map((s) => ({ src: sourceName(s.sourceURL), fn: s.sourceFunctionName || s.invoker || "", dur: s.duration, layout: s.forcedStyleAndLayoutDuration || 0 })),
						});
					}
					const cut = Date.now() - KEEP_MS;
					while (rec.frames.length && (rec.frames[0].t < cut || rec.frames.length > 4000)) rec.frames.shift();
				});
				obs.observe({ type: "long-animation-frame", buffered: true });
			}
			const tick = () => {
				if (document.visibilityState === "visible" && !rec.pageOpen) snapshotAnimations();
			};
			tick();
			const timer = setInterval(tick, 5000);
			return () => {
				obs?.disconnect();
				clearInterval(timer);
			};
		}

		function frameSummary(sinceMs) {
			const cut = Date.now() - sinceMs;
			const fr = rec.frames.filter((f) => f.t >= cut);
			const by = new Map();
			let render = 0;
			for (const f of fr) {
				render += f.render;
				for (const s of f.scripts) {
					const k = s.src;
					const g = by.get(k) ?? by.set(k, { src: k, ms: 0, layout: 0, fns: new Map() }).get(k);
					g.ms += s.dur;
					g.layout += s.layout;
					if (s.fn) g.fns.set(s.fn, (g.fns.get(s.fn) || 0) + s.dur);
				}
			}
			const sources = [...by.values()].sort((a, b) => b.ms - a.ms).map((g) => ({ ...g, topFn: [...g.fns.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "" }));
			return { count: fr.length, ms: fr.reduce((a, f) => a + f.dur, 0), render, sources };
		}

		// ── page ───────────────────────────────────────────────────────────
		const T = {
			text: "var(--dsw-alias-label-primary)",
			dim: "var(--dsw-alias-label-secondary)",
			faint: "var(--dsw-alias-label-tertiary)",
			card: "var(--dsw-alias-bg-layer-1)",
			line: "var(--dsw-alias-border-l1)",
			hover: "var(--dsw-alias-interactive-bg-hover)",
			ok: "var(--dsw-alias-state-success-primary)",
			warn: "var(--dsw-alias-state-warn-primary)",
			bad: "var(--dsw-alias-state-error-primary)",
			accent: "var(--dsw-alias-brand-primary)",
		};
		const heat = (cpu) => (cpu >= 50 ? T.bad : cpu >= 15 ? T.warn : T.dim);
		const fmtMem = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);
		const ago = (t) => {
			const s = Math.round((Date.now() - t) / 1000);
			return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
		};

		function Spark({ values, max }) {
			const w = 120, hgt = 22;
			if (values.length < 2) return h("span", { style: { width: w, display: "inline-block" } });
			const m = Math.max(max, 1);
			const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${hgt - (Math.min(v, m) / m) * (hgt - 2) - 1}`).join(" ");
			return h("svg", { width: w, height: hgt, style: { display: "block" } },
				h("polyline", { points: pts, fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinejoin: "round" }));
		}

		const cell = { padding: "7px 10px", borderBottom: `1px solid ${T.line}`, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
		const num = { ...cell, textAlign: "right" };
		const head = { ...cell, color: T.faint, fontWeight: 500, fontSize: 12 };

		function Section({ title, note, children }) {
			return h("section", { style: { marginTop: 22 } },
				h("div", { style: { display: "flex", alignItems: "baseline", gap: 10, marginBottom: 8 } },
					h("h3", { style: { margin: 0, fontSize: 14, fontWeight: 600, color: T.text } }, title),
					note && h("span", { style: { fontSize: 12, color: T.faint } }, note)),
				h("div", { style: { background: T.card, border: `1px solid ${T.line}`, borderRadius: 10, overflow: "hidden" } }, children));
		}

		function verdict(data, frames) {
			if (!data?.now?.length) return "Collecting…";
			const top = [...data.now].sort((a, b) => b.cpu - a.cpu)[0];
			const total = data.now.reduce((a, p) => a + p.cpu, 0);
			if (total < 10) return "Calm. Nothing is using much.";
			const a = rec.anim;
			if ((top.name === "Window (page)" || top.name === "Graphics (GPU)") && a) {
				const live = a.groups.filter((g) => g.onScreen && g.infinite);
				const js = frames.sources[0];
				const parts = [`The window is redrawing (${top.name} ${Math.round(top.cpu)}%).`];
				if (live.length) parts.push(`${live.reduce((n, g) => n + g.onScreen, 0)} endless animation(s) on screen, mostly "${live[0].name}" on ${live[0].element}.`);
				if (js && js.ms > 200) parts.push(`Slowest code lately: ${js.src}${js.topFn ? ` (${js.topFn})` : ""}.`);
				return parts.join(" ");
			}
			return `Top: ${top.name} at ${Math.round(top.cpu)}% CPU.`;
		}

		function report(data) {
			const f = frameSummary(120000);
			const lines = [`DSH Task Manager report, ${new Date().toISOString()}`, `Verdict: ${verdict(data, f)}`, "", "Processes (CPU % of one core, memory):"];
			for (const p of [...(data?.now || [])].sort((a, b) => b.cpu - a.cpu)) lines.push(`  ${p.name.padEnd(26)} ${String(p.cpu).padStart(6)}%  ${fmtMem(p.memMB).padStart(8)}  pid ${p.pid}${p.kind === "agent" ? `  ${p.cmd.slice(0, 110)}` : ""}`);
			const groups = {};
			for (const s of data?.history || []) for (const [k, v] of Object.entries(s.groups)) (groups[k] ??= []).push(v);
			lines.push("", "Last 10 min (avg / max CPU %):");
			for (const [k, v] of Object.entries(groups)) lines.push(`  ${k.padEnd(26)} ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(0).padStart(4)} / ${Math.max(...v).toFixed(0)}`);
			const a = rec.anim;
			if (a) {
				lines.push("", `Chat view (${ago(a.at)}): ${a.total} running animations, ${a.dom} DOM nodes${a.heapMB ? `, ${a.heapMB} MB JS heap` : ""}`);
				for (const g of a.groups.slice(0, 12)) lines.push(`  ${g.name} on ${g.element} (${g.owner}) x${g.count}, on screen ${g.onScreen}${g.infinite ? ", endless" : ""}`);
			}
			lines.push("", `Slow frames, last 2 min: ${f.count} frames, ${Math.round(f.ms)} ms total, ${Math.round(f.render)} ms in style/layout/paint`);
			for (const s of f.sources.slice(0, 8)) lines.push(`  ${s.src}: ${Math.round(s.ms)} ms${s.layout ? ` (forced layout ${Math.round(s.layout)} ms)` : ""}${s.topFn ? `, mostly ${s.topFn}` : ""}`);
			return lines.join("\n");
		}

		function Btn({ onClick, children, quiet }) {
			const [hov, setHov] = react.useState(false);
			return h("button", {
				onClick, onMouseEnter: () => setHov(true), onMouseLeave: () => setHov(false),
				style: { font: "inherit", fontSize: 12.5, padding: quiet ? "3px 8px" : "6px 12px", borderRadius: 7, cursor: "pointer", color: quiet ? T.dim : T.text, background: hov ? T.hover : "transparent", border: `1px solid ${T.line}` },
			}, children);
		}

		function TaskPage() {
			const [data, setData] = react.useState(null);
			const [copied, setCopied] = react.useState(false);
			const [, force] = react.useState(0);
			react.useEffect(() => {
				rec.pageOpen = true;
				let alive = true;
				const load = () => {
					if (document.visibilityState !== "visible") return;
					fetch(ROUTE, { cache: "no-store" }).then((r) => r.json()).then((d) => alive && setData(d), () => {});
				};
				load();
				const t = setInterval(() => { load(); force((n) => n + 1); }, 2500);
				return () => { alive = false; rec.pageOpen = false; clearInterval(t); };
			}, []);

			const procs = [...(data?.now || [])].sort((a, b) => b.cpu - a.cpu);
			const total = procs.reduce((a, p) => a + p.cpu, 0);
			const mem = procs.reduce((a, p) => a + p.memMB, 0);
			const groups = {};
			for (const s of data?.history || []) for (const [k, v] of Object.entries(s.groups)) (groups[k] ??= []).push(v);
			const peak = Math.max(10, ...Object.values(groups).flat());
			const f = frameSummary(120000);
			const a = rec.anim;
			const end = (p) => {
				if (!confirm(`End "${p.name}" (pid ${p.pid})?\n\n${p.cmd}`)) return;
				fetch(END, { method: "POST", body: String(p.pid) }).then((r) => r.text()).then((t) => t !== "ended" && alert(t));
			};

			return h("div", { style: { height: "100%", overflow: "auto", color: T.text, fontSize: 13.5, fontFamily: "var(--dsw-font-family, inherit)" } },
				h("div", { style: { maxWidth: 900, margin: "0 auto", padding: "28px 28px 60px" } },
					h("div", { style: { display: "flex", alignItems: "center", gap: 12 } },
						h("h2", { style: { margin: 0, fontSize: 20, fontWeight: 600, flex: 1 } }, "Task Manager"),
						h(Btn, { onClick: () => navigator.clipboard.writeText(report(data)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }) }, copied ? "Copied" : "Copy report")),
					h("div", { style: { marginTop: 14, padding: "14px 16px", borderRadius: 10, background: T.card, border: `1px solid ${T.line}` } },
						h("div", { style: { display: "flex", gap: 22, alignItems: "baseline", flexWrap: "wrap" } },
							h("span", { style: { fontSize: 26, fontWeight: 600, color: heat(total), fontVariantNumeric: "tabular-nums" } }, `${Math.round(total)}%`),
							h("span", { style: { color: T.dim } }, data ? `CPU, ${(total / 100).toFixed(1)} of ${data.cores} cores` : ""),
							h("span", { style: { color: T.dim } }, data ? `${fmtMem(mem)} memory` : "")),
						h("div", { style: { marginTop: 6, color: T.dim, lineHeight: 1.5 } }, verdict(data, f))),

					h(Section, { title: "Processes", note: "live, every 2.5 s" },
						h("table", { style: { width: "100%", borderCollapse: "collapse" } },
							h("thead", null, h("tr", null, h("th", { style: { ...head, textAlign: "left" } }, "Name"), h("th", { style: { ...head, textAlign: "right" } }, "CPU"), h("th", { style: { ...head, textAlign: "right" } }, "Memory"), h("th", { style: head }))),
							h("tbody", null, procs.map((p) => h("tr", { key: p.pid, title: `pid ${p.pid}\n${p.cmd}` },
								h("td", { style: { ...cell, maxWidth: 420, overflow: "hidden", textOverflow: "ellipsis" } },
									p.name, p.kind === "agent" && h("span", { style: { marginLeft: 8, fontSize: 11, color: T.faint } }, "started by agent")),
								h("td", { style: { ...num, color: heat(p.cpu), fontWeight: p.cpu >= 15 ? 600 : 400 } }, `${p.cpu.toFixed(1)}%`),
								h("td", { style: { ...num, color: T.dim } }, fmtMem(p.memMB)),
								h("td", { style: { ...cell, textAlign: "right", width: 60 } }, p.kind === "agent" && h(Btn, { quiet: true, onClick: () => end(p) }, "End"))))))),

					h(Section, { title: "Last 10 minutes", note: "CPU %, sampled every 5 s even when this page is closed" },
						h("table", { style: { width: "100%", borderCollapse: "collapse" } },
							h("thead", null, h("tr", null, ...["", "Now", "Avg", "Max", ""].map((x, i) => h("th", { key: i, style: { ...head, textAlign: i ? "right" : "left" } }, x)))),
							h("tbody", null, Object.entries(groups).sort((x, y) => Math.max(...y[1]) - Math.max(...x[1])).map(([k, v]) => {
								const avg = v.reduce((s, x) => s + x, 0) / v.length, mx = Math.max(...v);
								return h("tr", { key: k },
									h("td", { style: cell }, k),
									h("td", { style: { ...num, color: heat(v[v.length - 1]) } }, Math.round(v[v.length - 1])),
									h("td", { style: { ...num, color: heat(avg) } }, Math.round(avg)),
									h("td", { style: { ...num, color: heat(mx) } }, Math.round(mx)),
									h("td", { style: { ...cell, width: 130, color: heat(avg) } }, h(Spark, { values: v, max: peak })));
							})))),

					h(Section, { title: "Chat view", note: a ? `last seen ${ago(a.at)} · ${a.dom.toLocaleString()} elements${a.heapMB ? ` · ${a.heapMB} MB JS heap` : ""}` : "open a chat, then come back" },
						a && a.groups.length
							? h("table", { style: { width: "100%", borderCollapse: "collapse" } },
								h("thead", null, h("tr", null, ...["Animation", "On", "Owner", "Count", "On screen"].map((x, i) => h("th", { key: i, style: { ...head, textAlign: i >= 3 ? "right" : "left" } }, x)))),
								h("tbody", null, a.groups.slice(0, 15).map((g, i) => h("tr", { key: i },
									h("td", { style: cell }, g.name, g.infinite && h("span", { style: { marginLeft: 8, fontSize: 11, color: T.warn } }, "endless")),
									h("td", { style: { ...cell, color: T.dim } }, g.element),
									h("td", { style: { ...cell, color: T.dim } }, g.owner),
									h("td", { style: num }, g.count),
									h("td", { style: { ...num, color: g.onScreen && g.infinite ? T.warn : T.dim } }, g.onScreen)))))
							: h("div", { style: { padding: 14, color: T.dim } }, a ? "No animations were running." : "No snapshot yet.")),

					h(Section, { title: "Slow frames", note: `frames over 50 ms in the last 2 min: ${f.count}, ${Math.round(f.ms)} ms total, ${Math.round(f.render)} ms drawing` },
						f.sources.length
							? h("table", { style: { width: "100%", borderCollapse: "collapse" } },
								h("thead", null, h("tr", null, ...["Code", "Mostly in", "Time", "Forced layout"].map((x, i) => h("th", { key: i, style: { ...head, textAlign: i >= 2 ? "right" : "left" } }, x)))),
								h("tbody", null, f.sources.slice(0, 10).map((s) => h("tr", { key: s.src },
									h("td", { style: cell }, s.src),
									h("td", { style: { ...cell, color: T.dim, maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis" } }, s.topFn),
									h("td", { style: { ...num, color: heat(s.ms / 20) } }, `${Math.round(s.ms)} ms`),
									h("td", { style: { ...num, color: T.dim } }, s.layout ? `${Math.round(s.layout)} ms` : "")))))
							: h("div", { style: { padding: 14, color: T.dim } }, PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame") ? "None. The page itself is responsive." : "This browser can't report slow frames."))));
		}

		// Hot dot: DSH above HOT_CPU % (all its processes) on average over the last minute. One small
		// fetch every 15 s while the window is visible; the host samples anyway.
		const HOT_CPU = 50;
		const hot = { on: false, subs: new Set() };
		function checkHot() {
			if (document.visibilityState !== "visible") return;
			fetch(ROUTE, { cache: "no-store" }).then((r) => r.json()).then((d) => {
				const last = (d.history || []).slice(-12);
				const avg = last.length >= 6 ? last.reduce((a, s) => a + Object.values(s.groups).reduce((x, y) => x + y, 0), 0) / last.length : 0;
				const on = avg >= HOT_CPU;
				if (on !== hot.on) { hot.on = on; hot.subs.forEach((f) => f()); }
			}, () => {});
		}
		function startHot() {
			checkHot();
			const t = setInterval(checkHot, 15000);
			return () => clearInterval(t);
		}
		function TasksIcon({ size }) {
			const on = react.useSyncExternalStore((f) => { hot.subs.add(f); return () => hot.subs.delete(f); }, () => hot.on);
			return h("span", { style: { position: "relative", display: "inline-flex" }, title: on ? `DSH has used over ${HOT_CPU}% CPU for the last minute` : undefined },
				h("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round", strokeLinejoin: "round" },
					h("path", { d: "M1.5 8.5h3l1.5-4 3 8 1.5-4h4" })),
				on && h("span", { style: { position: "absolute", top: -2, right: -3, width: 7, height: 7, borderRadius: "50%", background: "var(--dsw-alias-state-warn-primary)", boxShadow: "0 0 0 1.5px var(--dsw-alias-bg-base)" } }));
		}

		const inject = ["slots"];
		function apply(ctx) {
			ctx.effect(startRecorder, "dsh-taskman.recorder");
			ctx.effect(startHot, "dsh-taskman.hot");
			ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, TaskPage));
			ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 30, label: "Tasks" }, TasksIcon));
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
