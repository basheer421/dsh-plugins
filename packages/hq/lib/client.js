// dsh-hq client: sidebar markers. Each workspace's HQ chat = gold star + "HQ" tag (the host sends a flat
// list of HQ session ids, because row seats only receive a sessionId). Each topic chat its HQ opened = a
// colored number badge after the time (always visible; numbering is per workspace), plus a hover card with
// the badge and the brief. Row menus get "Mark as HQ", "Track in HQ" / "Stop tracking in HQ", and on topic chats "Change color".
window.__ModuleLoader__.load({
	id: "dsh-hq",
	factory: (require) => {
		const React = require("react");
		const h = React.createElement;

		const BASE = "/plugins/dsh-hq";
		const GOLD = "#e8a317";
		const POLL_MS = 8000;

		// ---------- shared state (one fetch loop for every row) ----------
		let snapshot = { hq: [], chats: {} };
		const listeners = new Set();
		const publish = (next) => {
			snapshot = next;
			for (const fn of listeners) fn(next);
		};
		async function refresh() {
			try {
				const res = await fetch(`${BASE}/state`, { method: "POST", body: "{}" });
				if (!res.ok) return;
				const next = await res.json();
				const normalized = {
					hq: Array.isArray(next.hq) ? next.hq : next.hq ? [next.hq] : [],
					chats: next.chats ?? {},
				};
				if (JSON.stringify(normalized) !== JSON.stringify(snapshot)) publish(normalized);
			} catch {}
		}
		async function post(path, body) {
			const res = await fetch(`${BASE}/${path}`, { method: "POST", body: JSON.stringify(body) });
			if (res.ok) await refresh();
		}
		function useHq() {
			const [state, setState] = React.useState(snapshot);
			React.useEffect(() => {
				listeners.add(setState);
				setState(snapshot);
				return () => listeners.delete(setState);
			}, []);
			return state;
		}

		// ---------- components ----------
		const stop = (e) => e.stopPropagation();

		function Leading({ sessionId }) {
			const s = useHq();
			if (s.hq.includes(sessionId)) {
				return h("span", { className: "dsh-hq-lead", style: { color: GOLD }, title: "HQ for this workspace", onClick: stop }, "★");
			}
			// Topic chats show their number badge on the right (Trailing), so this cell stays free for DSH's own
			// unread dot and running spinner.
			return null;
		}

		function Trailing({ sessionId }) {
			const s = useHq();
			if (s.hq.includes(sessionId)) return h("span", { className: "dsh-hq-tag", "aria-label": "HQ chat for this workspace" }, "HQ");
			const c = s.chats[sessionId];
			if (!c) return null;
			// Always visible here, unlike the leading cell, which yields to the running/unread dot.
			if (!c.number) return null;
			return h(
				"span",
				{
					className: c.done ? "dsh-hq-num dsh-hq-num--done" : "dsh-hq-num",
					style: c.done ? undefined : { background: c.color },
					title: `Topic chat #${c.number}${c.status ? ` · ${c.status}` : ""}`,
				},
				c.number,
			);
		}

		function Hover({ sessionId }) {
			const s = useHq();
			if (s.hq.includes(sessionId)) {
				return h("div", { className: "dsh-hq-hover" }, h("b", { style: { color: GOLD } }, "★ HQ"), " · this workspace's overview chat");
			}
			const c = s.chats[sessionId];
			if (!c) return null;
			return h(
				"div",
				{ className: "dsh-hq-hover dsh-hq-hover--topic" },
				h("span", { className: c.done ? "dsh-hq-num dsh-hq-num--big dsh-hq-num--done" : "dsh-hq-num dsh-hq-num--big", style: c.done ? undefined : { background: c.color } }, c.number ?? "·"),
				h(
					"div",
					{ className: "dsh-hq-hover__text" },
					h("b", { style: { color: c.done ? undefined : c.color } }, `#${c.number} · ${c.done ? "Done" : c.status === "blocked" ? "Blocked" : c.status === "waiting" ? "Waiting on you" : c.attached ? "Tracked by HQ" : "Opened by HQ"}`),
					c.brief ? ` · ${c.brief}` : "",
				),
			);
		}

		function MenuItem({ sessionId, useMenuOpenState }) {
			const s = useHq();
			const [, setOpen] = useMenuOpenState ? useMenuOpenState() : [null, () => {}];
			const isHq = s.hq.includes(sessionId);
			const topic = isHq ? null : s.chats[sessionId];
			const item = (key, icon, label, onClick, color) =>
				h(
					"button",
					{
						key,
						type: "button",
						role: "menuitem",
						className: "dsh-hq-menuitem",
						onClick: () => {
							setOpen(false);
							onClick();
						},
					},
					h("span", { className: "dsh-hq-menuitem__icon", style: { color } }, icon),
					label,
				);
			return h(
				React.Fragment,
				null,
				item("hq", "★", isHq ? "Unmark HQ" : "Mark as HQ (this workspace)", () => void post("mark", { sessionId, hq: !isHq }), GOLD),
				topic ? item("color", "●", "Change color", () => void post("recolor", { sessionId }), topic.color) : null,
				isHq ? null : topic
					? item("track", "⊖", "Stop tracking in HQ", () => void post("track", { sessionId, track: false }))
					: item("track", "⊕", "Track in HQ", () => void post("track", { sessionId, track: true }), GOLD),
			);
		}

		const CSS = `
.dsh-hq-lead{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;font-size:13px;line-height:1;cursor:default}
.dsh-hq-num{display:inline-flex;align-items:center;justify-content:center;flex:none;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:8px;font-size:10px;font-weight:700;line-height:1;color:#fff;font-variant-numeric:tabular-nums;text-shadow:0 0 1px rgba(0,0,0,.35)}
.dsh-hq-num--done{background:var(--dsw-alias-state-idle-primary,#6b6f76);color:var(--dsw-alias-bg-base,#1c1c1e);opacity:.55;text-shadow:none}
.dsh-hq-num--big{min-width:26px;height:26px;border-radius:13px;font-size:13px}
.dsh-hq-tag{display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:4px;font-size:10px;font-weight:700;letter-spacing:.04em;color:#1b1300;background:${GOLD};line-height:1}
.dsh-hq-hover{font-size:12px;line-height:1.4;color:var(--dsw-alias-label-secondary)}
.dsh-hq-hover--topic{display:flex;gap:8px;align-items:flex-start}
.dsh-hq-hover__text,.dsh-hq-hover:not(.dsh-hq-hover--topic){overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
.dsh-hq-hover b{font-weight:600}
.dsh-hq-menuitem{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.dsh-hq-menuitem:hover,.dsh-hq-menuitem:focus-visible{background:var(--dsw-alias-bg-layer-2);outline:none}
.dsh-hq-menuitem__icon{width:16px;text-align:center}
`;

		return {
			inject: ["slots"],
			apply(ctx) {
				ctx.effect(() => {
					const el = document.createElement("style");
					el.dataset.dshHq = "";
					el.textContent = CSS;
					document.head.appendChild(el);
					return () => el.remove();
				}, "dsh-hq: styles");

				ctx.effect(() => {
					void refresh();
					const timer = setInterval(refresh, POLL_MS);
					const onFocus = () => void refresh();
					window.addEventListener("focus", onFocus);
					return () => {
						clearInterval(timer);
						window.removeEventListener("focus", onFocus);
					};
				}, "dsh-hq: state poll");

				const reg = (name, id, order, component) =>
					ctx.slots.inject(name, () => ctx.slots.register({ name, id, order }, component));
				reg("sidebar.session.row.leading", "dsh-hq-leading", 1, Leading);
				reg("sidebar.session.row.trailing", "dsh-hq-trailing", 1, Trailing);
				reg("sidebar.session.row.hover", "dsh-hq-hover", 1, Hover);
				reg("sidebar.workspaces.session.menu.item", "dsh-hq-mark", 100, MenuItem);
			},
		};
	},
});
