// Hand-written client bundle in the dsh-client-modules factory format (no build step).
// Redirects left/middle clicks on external http(s) links to the Host route, which opens them in
// Firefox. Runs in the capture phase so Chat's own link handling (Sidebar Browser
// or system browser) never sees the click. If the route fails, falls back to the system browser.
window.__ModuleLoader__.load({
	id: "dsh-firefox-links",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const ROUTE = "/plugins/firefox-links/open";

		function externalLink(event) {
			for (const node of event.composedPath()) {
				if (!(node instanceof HTMLAnchorElement) || !node.href || node.hasAttribute("download")) continue;
				const url = new URL(node.href, location.href);
				if ((url.protocol === "https:" || url.protocol === "http:") && url.origin !== location.origin) return url.href;
				return undefined;
			}
			return undefined;
		}

		function onClick(event) {
			if (event.button > 1 || event.altKey || event.shiftKey) return;
			const url = externalLink(event);
			if (url === undefined) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			fetch(ROUTE, {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ url }),
			})
				.then((res) => {
					if (!res.ok) throw new Error(`HTTP ${res.status}`);
				})
				.catch((error) => {
					console.warn("[dsh-firefox-links] falling back to system browser:", error);
					window.open(url, "_blank", "noopener");
				});
		}

		const inject = [];
		function apply(ctx) {
			ctx.effect(() => {
				window.addEventListener("click", onClick, true);
				window.addEventListener("auxclick", onClick, true);
				return () => {
					window.removeEventListener("click", onClick, true);
					window.removeEventListener("auxclick", onClick, true);
				};
			}, "firefox-links");
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
