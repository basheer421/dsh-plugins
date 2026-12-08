// Hand-written client bundle in the dsh-client-modules factory format (no build step).
// Phone polish for the DSH page; everything is gated on a touch screen (pointer: coarse), so the
// desktop app and mouse browsers are untouched.
//   - finger-sized tap areas for the composer, header, sidebar and session rows (stock is 24-28px)
//   - viewport resizes with the keyboard, so the composer sits on top of it like a chat app
//   - no pull-to-refresh (it reloads the page mid-session) and no grey tap flash
//   - <link rel="manifest"> points at the host route with the live background color, so the
//     installed app's splash screen and status bar match the theme
//   - gestures: swipes open and close the left sidebar and the right panel, back closes them
// Layout parts use hashed CSS-module classes, so they are matched by their stable local names.
window.__ModuleLoader__.load({
	id: "dsh-mobile",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const TAG = "dsh-mobile";
		const MANIFEST_ROUTE = "/plugins/dsh-mobile/manifest.webmanifest";
		const VIEWPORT = "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content";

		const css = `
@media (pointer: coarse) {
	html { -webkit-tap-highlight-color: transparent; }
	html, body { overscroll-behavior: none; }

	/* composer toolbar: 28px icons get 40px targets, the send button grows to match */
	html body [class*="_composerSeat"] [class*="_tools"] > button,
	html body [class*="_composerSeat"] [class*="_modes"] button,
	html body [class*="_composerSeat"] [class*="_activity"] button,
	html body [class*="_composerSeat"] [class*="_trailing"] > button { min-width: 40px; min-height: 40px; }
	html body [class*="_composerSeat"] [class*="_standardControls"] button { min-height: 40px; }

	/* conversation header: 36px keeps room for the session title (the Chat/Trajectory tabs stay
	   stock; taller tabs cost a lot of screen) */
	html body [class*="_titleRow"] [class*="_headerUtilities"] button,
	html body [class*="_titleRow"] [class*="_headerActions"] button,
	html body [class*="_titleRow"] [class*="_headerCorner"] button,
	html body [data-sidebar-opener] { min-width: 36px; min-height: 36px; }

	/* sidebar: list rows like a native list (the Workspaces header icons stay stock: wider ones
	   push "Add workspace" off the drawer edge) */
	html body [class*="_panelRow"],
	html body [class*="_sessionRow"] { min-height: 44px; }
	html body [class*="_rowActions"] [class*="_iconButton"] { width: 36px; height: 36px; }
	html body [class*="_logoRow"] [class*="_iconButton"] { min-width: 36px; min-height: 36px; }

	/* message actions under each reply */
	html body [class*="_actions"] > [class*="_action"] { min-width: 40px; min-height: 40px; }

	/* dsh-themes turns on Inter's cv11/ss03; phone system fonts (MiSans on Xiaomi) map ss03 to a
	   small-caps capital B, so "Browse" renders as "ʙrowse" */
	html body, html body[data-ds-dark-theme] { font-feature-settings: normal !important; }
}
@media (pointer: coarse) and (max-width: 700px) {
	/* the floating sidebar button sits on top of the right panel's first tab; swipe right closes
	   the panel instead */
	html[data-dsh-mobile-right] body [class*="_leadingSeat"] { display: none; }
}
`;

		// the live background as #rrggbb, whatever form the token takes (hex, rgb, color-mix, color())
		function baseColor() {
			const probe = document.createElement("i");
			probe.style.cssText = "position:absolute;visibility:hidden;color:var(--dsw-alias-bg-base)";
			document.body.appendChild(probe);
			const canvas = document.createElement("canvas");
			canvas.width = canvas.height = 1;
			const g = canvas.getContext("2d");
			g.fillStyle = getComputedStyle(probe).color;
			probe.remove();
			g.fillRect(0, 0, 1, 1);
			const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
			return "#" + [r, gr, b].map((v) => v.toString(16).padStart(2, "0")).join("");
		}

		// ── gestures ─────────────────────────────────────────────────────────
		// The left drawer and the right panel slide in from their sides: swipe right opens the drawer
		// or closes the right panel, swipe left opens the right panel or closes the drawer, and Android
		// back closes whichever is open instead of leaving the app. DSH keeps no browser history (the
		// URL stays "/"), so one marker entry pushed while a panel is open is the only thing back pops.
		const EDGE = 24; // Android's system back gesture owns the screen edges
		const MIN_DX = 60;
		const MAX_MS = 600;
		const MARK = "dshMobilePanel";

		const drawerOpen = () => document.querySelector('[data-shortcut-modal="sidebar"][aria-modal="true"]') !== null;
		const openDrawer = () => document.querySelector("[data-sidebar-opener]")?.click();
		const closeDrawer = () => document.querySelector('[data-shortcut-modal="sidebar"] [data-sidebar-toggle]')?.click();
		// the open/closed state is shared with the desktop, which may leave the panel "open" but parked
		// off-screen at phone width; only a panel on screen counts
		const rightOpen = () => {
			const r = document.querySelector("[data-sidebar-right-toggle]")?.getBoundingClientRect();
			return r !== undefined && r.width > 0 && r.left < innerWidth && r.right > 0;
		};
		const openRight = () => document.querySelector('[class*="_headerCorner"] button, [aria-label="Open right sidebar"]')?.click();
		const closeRight = () => document.querySelector("[data-sidebar-right-toggle]")?.click();
		const panelOpen = () => drawerOpen() || rightOpen();
		const closePanel = () => (drawerOpen() ? closeDrawer() : closeRight());

		// a swipe that starts on these belongs to them: text editing, sideways scrollers, sliders,
		// the terminal
		function ownsSwipe(el) {
			for (let n = el; n && n !== document.body; n = n.parentElement) {
				if (n.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName) || n.getAttribute("role") === "slider") return true;
				if (n.classList.contains("xterm") || n.hasAttribute("data-owns-swipe")) return true;
				if (n.scrollWidth > n.clientWidth + 2) {
					const x = getComputedStyle(n).overflowX;
					if (x === "auto" || x === "scroll") return true;
				}
			}
			return false;
		}

		function gestures() {
			let start = null;
			const onStart = (e) => {
				const t = e.touches[0];
				start = e.touches.length === 1 && t.clientX > EDGE && t.clientX < innerWidth - EDGE && !ownsSwipe(e.target)
					? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null;
			};
			const onEnd = (e) => {
				if (!start) return;
				const t = e.changedTouches[0];
				const dx = t.clientX - start.x, dy = t.clientY - start.y, dt = e.timeStamp - start.at;
				start = null;
				if (dt > MAX_MS || Math.abs(dx) < MIN_DX || Math.abs(dx) < 2 * Math.abs(dy)) return;
				if (getSelection()?.toString()) return; // the finger was selecting text
				if (dx > 0) {
					if (drawerOpen()) return;
					if (rightOpen()) closeRight();
					else openDrawer();
				} else {
					if (rightOpen()) return;
					if (drawerOpen()) closeDrawer();
					else openRight();
				}
			};
			const onCancel = () => (start = null);

			// back closes the open panel: push a marker while one is open, drop it when it closes another way
			let dropping = false;
			const sync = () => {
				// read by the CSS that hides the floating sidebar button over the right panel
				if (rightOpen()) document.documentElement.dataset.dshMobileRight = "";
				else delete document.documentElement.dataset.dshMobileRight;
				// history.back() lands asynchronously: until its popstate arrives the marker still looks
				// current, and a second back() would leave the app
				if (dropping) return;
				const marked = history.state?.[MARK] === true;
				if (panelOpen() && !marked) history.pushState({ [MARK]: true }, "");
				else if (!panelOpen() && marked) {
					dropping = true;
					history.back();
				}
			};
			const onPop = () => {
				if (dropping) {
					dropping = false;
					return;
				}
				if (panelOpen()) closePanel();
			};
			// at most one check per frame: streaming replies mutate the DOM constantly
			let queued = false;
			const resync = () => {
				if (queued) return;
				queued = true;
				requestAnimationFrame(() => {
					queued = false;
					sync();
				});
			};
			const watch = new MutationObserver(resync);
			watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["aria-modal", "data-sidebar-right-toggle", "style", "class"], childList: true });
			// the panel slides in with a transition; look again once it settles
			document.addEventListener("transitionend", resync, true);
			window.addEventListener("resize", resync);
			resync();

			document.addEventListener("touchstart", onStart, { passive: true, capture: true });
			document.addEventListener("touchend", onEnd, { passive: true, capture: true });
			document.addEventListener("touchcancel", onCancel, { passive: true, capture: true });
			window.addEventListener("popstate", onPop);
			return () => {
				watch.disconnect();
				document.removeEventListener("transitionend", resync, true);
				window.removeEventListener("resize", resync);
				delete document.documentElement.dataset.dshMobileRight;
				document.removeEventListener("touchstart", onStart, { capture: true });
				document.removeEventListener("touchend", onEnd, { capture: true });
				document.removeEventListener("touchcancel", onCancel, { capture: true });
				window.removeEventListener("popstate", onPop);
			};
		}

		function apply(ctx) {
			ctx.effect(() => {
				const style = document.createElement("style");
				style.dataset.plugin = TAG;
				style.textContent = css;
				document.head.append(style);
				if (!matchMedia("(pointer: coarse)").matches) return () => style.remove();

				const viewport = document.querySelector('meta[name="viewport"]');
				const stockViewport = viewport?.content;
				if (viewport) viewport.content = VIEWPORT;

				const link = document.querySelector('link[rel="manifest"]');
				const stockManifest = link?.getAttribute("href");
				let last = "";
				const syncManifest = () => {
					if (!link) return;
					const bg = baseColor();
					if (bg === last) return;
					last = bg;
					link.setAttribute("href", `${MANIFEST_ROUTE}?bg=${encodeURIComponent(bg)}`);
				};
				syncManifest();
				// light/dark and theme switches change the background
				const watch = new MutationObserver(() => requestAnimationFrame(syncManifest));
				watch.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme", "class", "style"] });
				watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-dsh-theme", "class", "style"] });

				const stopGestures = gestures();

				return () => {
					stopGestures();
					watch.disconnect();
					style.remove();
					if (viewport && stockViewport !== undefined) viewport.content = stockViewport;
					if (link && stockManifest) link.setAttribute("href", stockManifest);
				};
			}, "mobile");
		}

		exports.apply = apply;
		exports.inject = [];
		return module.exports;
	}
});
