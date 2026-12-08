// Hand-written client bundle in the dsh-client-modules factory format (no build step).
// A chip in the composer, left of the model picker: the global answer mode (Auto, Short, Medium,
// Explain). Click opens a small menu; the choice is saved on the host and applies to every chat's
// next answer. Old answers stay as they are.
window.__ModuleLoader__.load({
	id: "dsh-answer-mode",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");
		const h = React.createElement;

		const URL = "/plugins/dsh-answer-mode/mode";
		const MODES = [
			{ id: "auto", label: "Auto", hint: "Normal judgment, no override" },
			{ id: "short", label: "Short", hint: "Tired: answer only, a few lines" },
			{ id: "medium", label: "Medium", hint: "Answer + key reasoning" },
			{ id: "explain", label: "Explain", hint: "Think it through and teach me" },
		];
		const ICON = {
			auto: "M4 12h16M4 6h16M4 18h16",
			short: "M4 12h10",
			medium: "M4 8h16M4 14h10",
			explain: "M4 6h16M4 11h16M4 16h16M4 21h9",
		};

		// one shared store for every chip on the page (each open session renders its own composer)
		let current = "auto";
		const listeners = new Set();
		const publish = (mode) => {
			if (mode === current) return;
			current = mode;
			for (const fn of listeners) fn(mode);
		};
		async function call(method, mode) {
			const res = await fetch(URL, method === "POST" ? { method, body: JSON.stringify({ mode }) } : {});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
			publish(data.mode);
			return data.mode;
		}
		const refresh = () => call("GET").catch(() => {});

		function useMode() {
			const [mode, setMode] = React.useState(current);
			React.useEffect(() => {
				listeners.add(setMode);
				setMode(current);
				return () => listeners.delete(setMode);
			}, []);
			return mode;
		}

		const icon = (d) => h("svg", { viewBox: "0 0 24 24", width: 13, height: 13, fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", "aria-hidden": true }, h("path", { d }));

		function Chip() {
			const mode = useMode();
			const [open, setOpen] = React.useState(false);
			const [error, setError] = React.useState("");
			const ref = React.useRef(null);
			React.useEffect(() => {
				if (!open) return;
				const away = (e) => !ref.current?.contains(e.target) && setOpen(false);
				const esc = (e) => e.key === "Escape" && setOpen(false);
				document.addEventListener("pointerdown", away, true);
				document.addEventListener("keydown", esc, true);
				return () => {
					document.removeEventListener("pointerdown", away, true);
					document.removeEventListener("keydown", esc, true);
				};
			}, [open]);
			const pick = async (id) => {
				setOpen(false);
				setError("");
				const before = current;
				publish(id); // instant feedback; rolled back if the host refuses
				try {
					await call("POST", id);
				} catch (e) {
					publish(before);
					setError(String(e.message ?? e));
				}
			};
			const active = MODES.find((m) => m.id === mode) ?? MODES[0];
			return h("div", { ref, className: "dsh-am" },
				h("button", {
					type: "button",
					className: "dsh-am-chip",
					"data-mode": mode,
					"aria-haspopup": "menu",
					"aria-expanded": open,
					title: error ? `Answer mode: ${error}` : `Answer mode: ${active.label} (all chats). ${active.hint}`,
					onMouseDown: (e) => e.preventDefault(), // keep the composer focused
					onClick: () => setOpen((o) => !o),
				}, icon(ICON[active.id]), h("span", null, active.label)),
				open ? h("div", { className: "dsh-am-menu", role: "menu" },
					h("div", { className: "dsh-am-title" }, "Answer mode · all chats"),
					MODES.map((m) => h("button", {
						key: m.id,
						type: "button",
						role: "menuitemradio",
						"aria-checked": m.id === mode,
						className: "dsh-am-item",
						onMouseDown: (e) => e.preventDefault(),
						onClick: () => pick(m.id),
					}, icon(ICON[m.id]), h("span", { className: "dsh-am-label" }, m.label), h("span", { className: "dsh-am-hint" }, m.hint))),
					h("div", { className: "dsh-am-foot" }, "Applies to new answers; regenerate to redo an old one."),
				) : null);
		}

		const CSS = `
.dsh-am{position:relative;display:inline-flex;align-items:center}
.dsh-am-chip{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border-radius:999px;border:1px solid transparent;
  background:transparent;color:inherit;opacity:.75;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.dsh-am-chip:hover{opacity:1;background:color-mix(in srgb,currentColor 8%,transparent)}
.dsh-am-chip[data-mode="short"]{opacity:1;color:#e0a52c;border-color:color-mix(in srgb,#e0a52c 40%,transparent)}
.dsh-am-chip[data-mode="medium"]{opacity:1;color:#3ba55d;border-color:color-mix(in srgb,#3ba55d 40%,transparent)}
.dsh-am-chip[data-mode="explain"]{opacity:1;color:#4c8df6;border-color:color-mix(in srgb,#4c8df6 40%,transparent)}
.dsh-am-menu{position:absolute;bottom:calc(100% + 6px);right:0;z-index:1000;min-width:250px;padding:6px;border-radius:12px;
  background:var(--dsh-color-bg-elevated,var(--color-bg-elevated,#1e1e1e));color:var(--dsh-color-text,inherit);
  border:1px solid color-mix(in srgb,currentColor 15%,transparent);box-shadow:0 8px 28px rgba(0,0,0,.35)}
.dsh-am-title,.dsh-am-foot{font-size:11px;opacity:.6;padding:4px 8px}
.dsh-am-item{display:grid;grid-template-columns:16px auto 1fr;align-items:center;gap:8px;width:100%;padding:7px 8px;border:0;border-radius:8px;
  background:transparent;color:inherit;font:inherit;font-size:13px;text-align:left;cursor:pointer}
.dsh-am-item:hover{background:color-mix(in srgb,currentColor 9%,transparent)}
.dsh-am-item[aria-checked="true"]{background:color-mix(in srgb,#4c8df6 18%,transparent)}
.dsh-am-label{font-weight:600}
.dsh-am-hint{opacity:.6;font-size:12px}
@media (max-width:640px){.dsh-am-chip span{display:none}.dsh-am-chip{padding:0 7px}}
`;

		function apply(ctx) {
			ctx.effect(() => {
				const style = document.createElement("style");
				style.dataset.dshAnswerMode = "";
				style.textContent = CSS;
				document.head.append(style);
				refresh();
				// stay in sync with the phone / other windows
				const onFocus = () => document.hidden || refresh();
				addEventListener("focus", onFocus);
				document.addEventListener("visibilitychange", onFocus);
				const timer = setInterval(onFocus, 60_000);
				return () => {
					removeEventListener("focus", onFocus);
					document.removeEventListener("visibilitychange", onFocus);
					clearInterval(timer);
					style.remove();
				};
			}, "answer-mode");
			ctx.slots.inject("conversation.input.right", () => ctx.slots.register({
				name: "conversation.input.right", id: "dsh-answer-mode", order: 10,
			}, Chip));
		}

		exports.apply = apply;
		exports.inject = ["slots"];
		return module.exports;
	}
});
