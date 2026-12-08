// Hand-written client bundle in the dsh-client-modules factory format (no build step).
// Theme pack: muted palettes over glass panels, one hand-drawn motif per theme, and a picker
// opened by clicking the brand seal (top of the sidebar). The choice is stored per browser.
//
// Tokens are overridden with `html body` / `html body[data-ds-dark-theme]`, one specificity step
// above the design-platform sheet (`body` / `body[data-ds-dark-theme]`). Layout columns use hashed
// CSS-module classes, so they are matched by their stable local names (`_sidebarCol`, ...).
// Ambient motion: off with prefers-reduced-motion or the picker's "Ambient motion" row.
window.__ModuleLoader__.load({
	id: "dsh-themes",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const TAG = "dsh-themes";
		const THEME_KEY = "dsh-themes.theme";
		const AMBIENT_KEY = "dsh-themes.ambient";
		const GLASS_KEY = "dsh-themes.glass";
		// Battery saver (default on): no live blur, no ambient motion, no window glass. The blur was the
		// big cost: every frame DSH's working spinner/shimmer repaints, the GPU re-blurs the whole column
		// (measured ~50% renderer + ~50% GPU while an agent works, ~0 when idle).
		const SAVER_KEY = "dsh-themes.saver";
		const saverOn = () => localStorage.getItem(SAVER_KEY) !== "off";

		// Window glass: the macOS desktop app window has native vibrancy (blurred desktop behind it) under
		// a transparent page; a see-through body lets it show. In a plain browser there is nothing behind.
		const DESKTOP = /Electron/.test(navigator.userAgent);
		const GLASS = [{ id: "off", name: "Off", opaque: 100 }, { id: "subtle", name: "Subtle", opaque: 72 }, { id: "clear", name: "Clear", opaque: 40 }];
		const glassLevel = () => (DESKTOP && !saverOn() && GLASS.find((g) => g.id === localStorage.getItem(GLASS_KEY))) || GLASS[0];

		const n = (v) => Math.round(v * 10) / 10;
		const svgUrl = (viewBox, body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`)}")`;
		const rgba = (ink, a) => `rgba(${ink}, ${a})`;

		// ── motifs ───────────────────────────────────────────────────────────

		// Sakura: ink branch, tapered filled strokes plus five-ellipse blossoms.
		function sakuraBranch(wood, bloom, opacity) {
			const b = [[560, 128, 1.2, 10], [526, 222, 1, 40], [384, 110, .9, -20], [410, 128, .7, 15], [296, 270, 1.1, 5], [310, 344, .85, 30],
				[758, 186, 1, -12], [690, 100, .75, 50], [456, 178, .65, 0], [640, 110, .6, 22], [350, 300, .6, -35]];
			const petal = [0, 72, 144, 216, 288].map((r) => `<ellipse cx="0" cy="-7" rx="4.2" ry="6.5" transform="rotate(${r})"/>`).join("");
			return svgUrl("0 0 900 560", `<defs><g id="b">${petal}</g></defs><g opacity="${opacity}">`
				+ `<g fill="${wood}">`
				+ `<path d="M900 40 C 780 60, 700 110, 610 120 C 540 128, 470 170, 400 230 C 370 256, 330 270, 290 272 L 292 266 C 330 262, 362 248, 392 222 C 462 160, 532 116, 606 108 C 690 98, 776 48, 900 26 Z"/>`
				+ `<path d="M612 116 C 590 160, 560 200, 520 230 L 516 226 C 552 196, 580 160, 600 114 Z"/>`
				+ `<path d="M470 168 C 450 140, 420 120, 380 112 L 381 107 C 424 114, 456 134, 476 162 Z"/>`
				+ `<path d="M760 66 C 740 110, 744 150, 760 190 L 755 192 C 738 152, 734 110, 752 64 Z"/>`
				+ `<path d="M400 230 C 380 280, 350 320, 300 350 L 297 346 C 344 316, 372 278, 392 228 Z"/>`
				+ `<path d="M840 44 C 830 20, 812 6, 790 0 L 793 -4 C 818 4, 838 18, 848 42 Z"/>`
				+ `</g><g fill="${bloom}">`
				+ b.map(([x, y, s, r]) => `<use href="#b" transform="translate(${x} ${y}) scale(${s}) rotate(${r})"/>`).join("")
				+ `</g></g>`) + ` no-repeat fixed right -60px top -30px / 1150px auto`;
		}

		// Desert Night: dune contour lines along the bottom and a thin crescent high on the right.
		function dunes(ink, moon, moonOpacity) {
			let lines = "";
			for (let i = 0; i < 7; i++) {
				const y = 150 + i * 40;
				lines += `<path d="M-20 ${y} C 300 ${y - 46 + i * 4}, 540 ${y + 34}, 780 ${y - 8} S 1180 ${y - 54 + i * 6}, 1460 ${y + 12}" stroke="${rgba(ink, n(.05 + i * .035))}" stroke-width="1.1" fill="none"/>`;
			}
			const crescent = svgUrl("0 0 100 100", `<mask id="m"><rect width="100" height="100" fill="white"/><circle cx="64" cy="41" r="35" fill="black"/></mask>`
				+ `<circle cx="50" cy="50" r="38" fill="${moon}" opacity="${moonOpacity}" mask="url(#m)"/>`);
			return `${crescent} no-repeat fixed right 120px top 240px / 58px auto, ${svgUrl("0 0 1440 420", lines)} no-repeat fixed center bottom / 100% auto`;
		}

		// Damascus: faint eight-point star lattice (fading out from the corner) under a jasmine vine.
		function damascus(ink, flower, flowerStroke, bud, brass, opacity) {
			const R = 13, d = n(R / Math.SQRT2);
			const tile = `<pattern id="p" width="60" height="60" patternUnits="userSpaceOnUse"><g fill="none" stroke="${ink}" stroke-width=".7">`
				+ `<path d="M30 ${30 - R} L${30 + R} 30 L30 ${30 + R} L${30 - R} 30 Z"/>`
				+ `<path d="M${30 - d} ${30 - d} H${30 + d} V${30 + d} H${30 - d} Z"/>`
				+ `<path d="M30 0 V${30 - R} M30 ${30 + R} V60 M0 30 H${30 - R} M${30 + R} 30 H60"/>`
				+ [[0, 0], [60, 0], [0, 60], [60, 60]].map(([x, y]) => `<path d="M${x} ${y - 6} L${x + 6} ${y} L${x} ${y + 6} L${x - 6} ${y} Z"/>`).join("")
				+ `</g></pattern>`;
			const fade = `<radialGradient id="g" cx="900" cy="0" r="760" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="white"/><stop offset=".5" stop-color="white" stop-opacity=".45"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient><mask id="fm"><rect width="900" height="700" fill="url(#g)"/></mask>`;
			const petal = [0, 72, 144, 216, 288].map((r) => `<path transform="rotate(${r + 8})" d="M0 0 C -3 -3, -3.6 -10, 0 -12 C 3 -10, 2.6 -3, 0 0 Z"/>`).join("");
			const flowerDef = `<g id="f"><g fill="${flower}" stroke="${flowerStroke}" stroke-width=".6">${petal}</g><circle r="1.3" fill="${brass}"/></g>`;
			const leafDef = `<path id="l" d="M0 0 C 4 -5, 16 -5, 22 0 C 16 4, 4 4, 0 0 Z"/>`;
			const flowers = [[560, 246, 1.1, 0], [578, 230, .9, 20], [546, 264, .85, 40], [594, 254, .8, 10], [730, 322, 1, 15], [712, 304, .85, 50],
				[748, 308, .75, 30], [768, 154, .95, 5], [786, 164, .75, 35], [640, 200, .8, 25], [662, 180, .7, 60], [852, 50, .85, 12]];
			const leaves = [[620, 216, 150], [652, 198, -30], [690, 160, 140], [736, 120, -40], [790, 84, 160], [700, 210, 70], [716, 262, 110], [710, 280, 60], [778, 104, 100], [860, 46, 200]];
			const buds = [[588, 224, -20], [722, 330, 10], [778, 146, 30], [540, 252, -50]];
			return svgUrl("0 0 900 700", `<defs>${tile}${fade}${flowerDef}${leafDef}</defs>`
				+ `<rect width="900" height="700" fill="url(#p)" mask="url(#fm)" opacity="${n(opacity * .22)}"/>`
				+ `<g opacity="${opacity}"><g fill="${ink}">`
				+ `<path d="M900 22 C 820 40, 760 90, 700 150 C 660 190, 610 225, 556 244 L 558 249 C 614 232, 666 196, 706 156 C 764 98, 824 50, 900 34 Z"/>`
				+ `<path d="M702 152 C 700 210, 712 262, 730 318 L 725 320 C 706 264, 694 210, 696 152 Z"/>`
				+ `<path d="M806 62 C 790 90, 776 116, 770 150 L 765 149 C 770 114, 784 86, 800 58 Z"/>`
				+ leaves.map(([x, y, r]) => `<use href="#l" transform="translate(${x} ${y}) rotate(${r})"/>`).join("")
				+ `</g>`
				+ buds.map(([x, y, r]) => `<ellipse cx="0" cy="-4" rx="1.8" ry="4.5" fill="${bud}" transform="translate(${x} ${y}) rotate(${r})"/>`).join("")
				+ flowers.map(([x, y, s, r]) => `<use href="#f" transform="translate(${x} ${y}) scale(${s}) rotate(${r})"/>`).join("")
				+ `</g>`) + ` no-repeat fixed right -50px top -20px / 1100px auto`;
		}

		// ── themes ───────────────────────────────────────────────────────────
		// Per mode: surfaces (base, l1-l3, platform, panel, panelSolid, menu), ink (rgb triple for lines and
		// hovers), text ramp (text, text2, dim, caption), accent (active bar, seal), button + hover, link,
		// soft/warm (syntax), blossom (ambient color), code + banner, motif (background layers).

		const THEMES = [
			{
				id: "sakura", name: "Sakura", note: "ink branch, shu red", frost: 14, glyph: "桜", glyphFont: `600 13px/1 "Hiragino Mincho ProN", "Yu Mincho", serif`, ambient: "petals",
				light: { base: "#f4efe6", l1: "#f8f5ef", l2: "#faf8f4", l3: "#fdfcfa", platform: "#ece6dc", panel: "rgba(251, 249, 244, .55)", panelSolid: "rgba(252, 250, 246, .85)", menu: "#faf8f4", ink: "40, 32, 28",
					text: "#2a2522", text2: "#5c544d", dim: "#847a70", caption: "#a69c91", accent: "#b44a33", hover: "#c1563d", soft: "#8f5a5a", warm: "#8a6a3c", blossom: "#c69090",
					code: "rgba(235, 229, 219, .6)", banner: "rgba(228, 221, 210, .7)", motif: sakuraBranch("#2a2522", "#c69090", .55) },
				dark: { base: "#1a1817", l1: "#221f1e", l2: "#292624", l3: "#312d2b", platform: "#252220", panel: "rgba(30, 28, 26, .55)", panelSolid: "rgba(42, 39, 37, .82)", menu: "#2a2625", ink: "232, 222, 210",
					text: "#ede7dd", text2: "#c5bdb2", dim: "#9b9288", caption: "#7a7268", accent: "#cd5f44", hover: "#d86e55", link: "#de8b74", soft: "#d6adab", warm: "#c9a27a", blossom: "#d6adab",
					code: "rgba(10, 9, 9, .5)", banner: "rgba(10, 9, 9, .65)", motif: sakuraBranch("#ede7dd", "#d6adab", .62) },
			},
			{
				id: "damascus", name: "Damascus", note: "jasmine, damask rose", glyph: "ش", glyphFont: `500 14px/1 Damascus, "Geeza Pro", serif`, ambient: "jasmine",
				light: { base: "#f3eee6", l1: "#f7f3ed", l2: "#faf7f2", l3: "#fdfbf8", platform: "#ebe4d9", panel: "rgba(250, 247, 241, .55)", panelSolid: "rgba(252, 250, 246, .85)", menu: "#faf7f2", ink: "42, 32, 30",
					text: "#2b2321", text2: "#5d514c", dim: "#877a72", caption: "#aa9d94", accent: "#9a4456", hover: "#a85062", soft: "#8a6a2c", warm: "#7d5f2a", blossom: "#fffdf8",
					code: "rgba(236, 229, 218, .6)", banner: "rgba(229, 221, 209, .7)", motif: damascus("#2b2321", "#fffdf8", "rgba(42, 32, 30, .4)", "#d6a0ad", "#a8823a", .55) },
				dark: { base: "#181514", l1: "#201c1a", l2: "#262220", l3: "#2e2926", platform: "#221e1c", panel: "rgba(29, 25, 23, .55)", panelSolid: "rgba(40, 35, 32, .82)", menu: "#2a2522", ink: "236, 226, 214",
					text: "#ece4d8", text2: "#c8bdaf", dim: "#988c7e", caption: "#75695d", accent: "#c26a7a", button: "#a9505f", hover: "#b85e6d", link: "#d993a0", soft: "#c9a663", warm: "#d4b07a", blossom: "#efe8dc",
					code: "rgba(10, 8, 7, .5)", banner: "rgba(10, 8, 7, .65)", motif: damascus("#ece4d8", "#efe8dc", "none", "#c9909c", "#c9a663", .6) },
			},
			{
				id: "desert", name: "Desert Night", note: "dunes, crescent, brass", glyph: "☾", glyphFont: `400 14px/1 "Apple Symbols", serif`, ambient: "stars",
				light: { base: "#f2ece0", l1: "#f6f1e8", l2: "#f9f6ef", l3: "#fcfaf6", platform: "#e9e1d2", panel: "rgba(250, 246, 238, .55)", panelSolid: "rgba(252, 249, 243, .85)", menu: "#f9f6ef", ink: "44, 38, 30",
					text: "#2b2620", text2: "#5c5448", dim: "#857b6c", caption: "#a89e8e", accent: "#9a6b2c", hover: "#a8783a", link: "#8a5f25", soft: "#4f5a8a", warm: "#9a6b2c", blossom: "#9a6b2c",
					code: "rgba(233, 225, 210, .6)", banner: "rgba(226, 217, 200, .7)", motif: dunes("44, 38, 30", "#9a6b2c", .3) },
				dark: { base: "#16161c", l1: "#1d1d25", l2: "#23232c", l3: "#2a2a34", platform: "#1f1f27", panel: "rgba(28, 28, 36, .55)", panelSolid: "rgba(38, 38, 48, .82)", menu: "#262630", ink: "226, 220, 206",
					text: "#e8e3d8", text2: "#c2bcb0", dim: "#918b80", caption: "#6f6a62", accent: "#d1a866", button: "#a47a3c", hover: "#b38846", link: "#d9b77a", soft: "#a6aed0", warm: "#d1a866", blossom: "#efe6d0",
					code: "rgba(8, 8, 12, .5)", banner: "rgba(8, 8, 12, .65)", motif: dunes("226, 220, 206", "#efe2c2", .7) },
			},
			{
				id: "pocket", name: "Pocket", note: "graphite, peach aurora", ambient: "aurora", glyph: "›_", glyphFont: `600 12px/1 "SF Mono", Menlo, monospace`,
				light: { base: "#f7f6f3", l1: "#ffffff", l2: "#f0efeb", l3: "#e8e7e2", platform: "#efeee9", panel: "#efeee9", panelSolid: "rgba(255, 255, 255, .94)", menu: "#ffffff", ink: "28, 28, 30",
					text: "#1c1c1e", text2: "#45453f", dim: "#73736e", caption: "#999994", accent: "#c4763f", hover: "#b0672f", link: "#b0672f", soft: "#4f68a8", warm: "#b0672f", blossom: "#c4763f",
					code: "rgba(232, 231, 226, .7)", banner: "rgba(222, 221, 215, .8)", motif: "none" },
				dark: { base: "#18181b", l1: "#27272b", l2: "#303035", l3: "#3a3a40", platform: "#131316", panel: "#131316", panelSolid: "rgba(39, 39, 43, .94)", menu: "#27272b", ink: "239, 239, 236",
					text: "#efefec", text2: "#ccccc7", dim: "#999994", caption: "#73736e", accent: "#e8a87c", button: "#b8764a", hover: "#c4825a", link: "#e8a87c", soft: "#9fb4d9", warm: "#e8a87c", blossom: "#e8a87c",
					code: "rgba(10, 10, 12, .5)", banner: "rgba(10, 10, 12, .65)", motif: "none" },
			},
		];
		const byId = (id) => THEMES.find((t) => t.id === id) ?? THEMES[0];

		function vars(m, dark) {
			const line = dark ? .09 : .08, strong = dark ? .15 : .14;
			return `
	--sk-base: ${m.base}; --sk-l1: ${m.l1}; --sk-l2: ${m.l2}; --sk-l3: ${m.l3}; --sk-platform: ${m.platform};
	--sk-panel: ${m.panel}; --sk-panel-solid: ${m.panelSolid}; --sk-menu: ${m.menu};
	--sk-line-faint: ${rgba(m.ink, .06)}; --sk-line: ${rgba(m.ink, line)}; --sk-line-strong: ${rgba(m.ink, strong)}; --sk-line-max: ${rgba(m.ink, .2)};
	--sk-hover-bg: ${rgba(m.ink, dark ? .06 : .05)}; --sk-active-bg: ${rgba(m.ink, dark ? .1 : .09)}; --sk-scroll-hover: ${rgba(m.ink, .24)}; --sk-inline-code: ${rgba(m.ink, dark ? .07 : .06)};
	--sk-text: ${m.text}; --sk-text2: ${m.text2}; --sk-dim: ${m.dim}; --sk-caption: ${m.caption};
	--sk-accent: ${m.accent}; --sk-button: ${m.button ?? m.accent}; --sk-hover: ${m.hover}; --sk-link: ${m.link ?? m.accent};
	--sk-tint: color-mix(in srgb, ${m.accent} ${dark ? 16 : 12}%, transparent); --sk-tint-hover: color-mix(in srgb, ${m.accent} ${dark ? 12 : 8}%, transparent);
	--sk-soft: ${m.soft}; --sk-warm: ${m.warm}; --sk-blossom: ${m.blossom}; --sk-code: ${m.code}; --sk-banner: ${m.banner};
	--sk-motif: ${m.motif};`;
		}

		function themeCss(t, glass) {
			return `
html body {
	--sk-frost: ${t.frost ?? 2}px;${vars(t.light, false)}
}
html body[data-ds-dark-theme] {${vars(t.dark, true)}
}
/* both selectors, so the mapping also outranks the platform's body[data-ds-dark-theme] sheet */
html body, html body[data-ds-dark-theme] {
	--dsw-alias-bg-base: var(--sk-base);
	--dsw-alias-bg-layer-1: var(--sk-l1);
	--dsw-alias-bg-layer-2: var(--sk-l2);
	--dsw-alias-bg-layer-3: var(--sk-l3);
	--dsw-alias-bg-module-platform: var(--sk-platform);
	--dsw-alias-border-l1: var(--sk-line-faint);
	--dsw-alias-border-l2: var(--sk-line);
	--dsw-alias-border-l3: var(--sk-line-strong);
	--dsw-alias-border-l4: var(--sk-line-max);
	--dsw-alias-label-primary: var(--sk-text);
	--dsw-alias-label-secondary: var(--sk-text2);
	--dsw-alias-label-tertiary: var(--sk-dim);
	--dsw-alias-label-caption: var(--sk-caption);
	--dsw-alias-link: var(--sk-link);
	--dsw-alias-state-business-primary: var(--sk-accent);
	--dsw-alias-state-business-tertiary: var(--sk-tint);
	--dsw-alias-brand-primary: var(--sk-accent);
	--dsw-alias-button-primary-fill: var(--sk-button);
	--dsw-alias-button-primary-hover: var(--sk-hover);
	--dsw-alias-button-info-fill: var(--sk-button);
	--dsw-alias-button-info-hover: var(--sk-hover);
	--dsw-alias-interactive-bg-hover: var(--sk-hover-bg);
	--dsw-alias-interactive-bg-active: var(--sk-active-bg);
	--dsw-alias-interactive-bg-hover-accent: var(--sk-tint-hover);
	--dsw-alias-markdown-code-block: var(--sk-code);
	--dsw-alias-markdown-code-block-banner: var(--sk-banner);
	--dsw-alias-markdown-inline-code: var(--sk-inline-code);
	--dsw-alias-scrollbar-bg-l1: var(--sk-line-strong);
	--dsw-alias-scrollbar-bg-l2: var(--sk-line-strong);
	--dsw-alias-scrollbar-hover-l1: var(--sk-scroll-hover);
	--dsw-alias-scrollbar-hover-l2: var(--sk-scroll-hover);
	--dsw-specific-bubble: var(--sk-panel-solid);
	--dsw-specific-bubble-highlight: var(--sk-tint);
	--dsw-specific-input-major: var(--sk-panel-solid);
	--dsw-specific-sidebar-fill: var(--sk-panel);
	--dsw-specific-sidebar-nav-item-active: var(--sk-line);
	--dsw-specific-sidebar-nav-item-hover: var(--sk-hover-bg);
	--dsw-specific-sidebar-nav-item-active-accent: var(--sk-accent);
	--dsw-specific-menu: var(--sk-menu);
	--dsw-menu-surface-fill: var(--sk-menu);
	--dsw-specific-selector: var(--sk-line);
	--dsw-linear-gradient-think: linear-gradient(180deg, var(--sk-base) 20%, transparent 100%);

	--shiki-token-keyword: var(--sk-soft);
	--shiki-token-string: var(--sk-link);
	--shiki-token-string-expression: var(--sk-link);
	--shiki-token-comment: var(--sk-dim);
	--shiki-token-function: var(--sk-text);
	--shiki-token-constant: var(--sk-warm);
	--shiki-token-parameter: var(--sk-text2);
	--shiki-token-punctuation: var(--sk-dim);
	--shiki-token-link: var(--sk-link);

	/* readable defaults; Settings > General fonts still win */
	--dsh-font-family-text-default: "Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Geeza Pro", sans-serif;
	--dsh-font-family-code-default: "IBM Plex Mono", "SF Mono", Menlo, monospace;
	font-feature-settings: "cv11", "ss03";

	background: var(--sk-motif) !important;
	background-color: color-mix(in srgb, var(--sk-base) ${glass.opaque}%, transparent) !important;
}
html body [class*="_brandMark"]::before { content: "${t.glyph}"; font: ${t.glyphFont}; }
${glass.opaque < 100 ? `html { background: transparent !important; }
html body [class*="_sidebarCol"], html body [class*="_centerCol"], html body [class*="_rightbarCol"], html body [class*="_bottomRow"] {
	background: color-mix(in srgb, var(--sk-panel) ${glass.opaque}%, transparent) !important;
}` : ""}
`;
		}

		const baseCss = `
/* glass: the motif on body shows, blurred, through the layout columns.
   kiGsTW_root is the conversation pane root (dsh-client-ui-conversation); it paints bg-base and hid the motif */
html body [class*="_frame"]:has(> [class*="_centerCol"]),
html body [class*="kiGsTW_root"] { background: transparent !important; }
html body [class*="_sidebarCol"],
html body [class*="_centerCol"],
html body [class*="_rightbarCol"],
html body [class*="_bottomRow"] {
	background: var(--sk-panel) !important;
	backdrop-filter: blur(6px) saturate(110%);
	-webkit-backdrop-filter: blur(6px) saturate(110%);
}
html body [class*="_sidebarCol"] { border-right: .5px solid var(--sk-line) !important; }
/* reading layer: per-theme frost behind the chat; filled motifs (sakura) need more than line art */
html body [class*="_centerCol"] {
	border-left: none !important;
	backdrop-filter: blur(var(--sk-frost)) saturate(115%);
	-webkit-backdrop-filter: blur(var(--sk-frost)) saturate(115%);
}

/* outlined New session, accent on hover (_newSessionRow is the 0.2.2-rc.3 wrapper, not the button) */
html body [class*="_newSession"]:not([class*="_newSessionL"]):not([class*="_newSessionC"]):not([class*="_newSessionS"]):not([class*="_newSessionR"]) {
	background: transparent !important;
	border: 1px solid var(--sk-line-strong) !important;
}
html body [class*="_newSession"]:not([class*="_newSessionL"]):not([class*="_newSessionC"]):not([class*="_newSessionS"]):not([class*="_newSessionR"]):hover { border-color: var(--sk-accent) !important; }

/* seal in place of the whale mark; clicking it opens the theme picker. On the macOS desktop the
   logo row is a window drag region (data-window-drag), which swallows clicks unless the seal opts out */
html body [class*="_brandMark"] { cursor: pointer; -webkit-app-region: no-drag; }

/* composer: cap the text area (default 336px) so the whole box stays near 35% of the window; the
   ~96px covers the toolbar and padding around the text */
html body [class*="_composerSeat"] { --dsh-composer-text-max-height: max(96px, calc(35vh - 96px)) !important; }
html body [class*="_brandMark"] > * { display: none; }
html body [class*="_brandMark"]::before {
	width: 22px; height: 22px; border-radius: 3px;
	display: grid; place-items: center;
	background: var(--sk-button); color: #f6f1e8;
}

/* battery saver: solid-ish panels, no backdrop blur (the motif still shows faintly) */
html[data-dsh-saver="on"] body [class*="_sidebarCol"],
html[data-dsh-saver="on"] body [class*="_centerCol"],
html[data-dsh-saver="on"] body [class*="_rightbarCol"],
html[data-dsh-saver="on"] body [class*="_bottomRow"] {
	background: var(--sk-panel-solid) !important;
	backdrop-filter: none !important;
	-webkit-backdrop-filter: none !important;
}

/* Pocket: flat columns, the chat column clear so the glow on body shows, no blur at all */
html[data-dsh-theme="pocket"] body [class*="_sidebarCol"],
html[data-dsh-theme="pocket"] body [class*="_rightbarCol"],
html[data-dsh-theme="pocket"] body [class*="_bottomRow"] { background: var(--sk-panel) !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
html[data-dsh-theme="pocket"] body [class*="_centerCol"] { background: transparent !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }

html body ::selection { background: color-mix(in srgb, var(--sk-accent) 30%, transparent); }

.dt-ambient { position: fixed; inset: 0; pointer-events: none; z-index: 2147483000; overflow: hidden; }
.dt-fall {
	position: absolute; top: -20px; opacity: .45; background: var(--sk-blossom);
	animation: dt-fall linear infinite, dt-drift ease-in-out infinite alternate;
}
.dt-petal { width: 7px; height: 5px; border-radius: 7px 0 7px 0; }
.dt-jasmine {
	width: 9px; height: 9px; opacity: .6;
	mask: ${svgUrl("-12 -12 24 24", [0, 72, 144, 216, 288].map((r) => `<path transform="rotate(${r + 8})" d="M0 0 C -3.4 -3, -4 -10, 0 -12 C 3.4 -10, 3 -3, 0 0 Z"/>`).join(""))} center / contain no-repeat;
}
.dt-star {
	position: absolute; width: 2px; height: 2px; border-radius: 50%; background: var(--sk-blossom);
	animation: dt-twinkle ease-in-out infinite alternate;
}
body:not([data-ds-dark-theme]) .dt-star { display: none; }
@keyframes dt-fall { to { transform: translateY(105vh) rotate(380deg); } }
@keyframes dt-drift { from { margin-left: -60px; } to { margin-left: 20px; } }
@keyframes dt-twinkle { from { opacity: .08; } to { opacity: .55; } }
@media (prefers-reduced-motion: reduce) { .dt-ambient { display: none; } }

/* Pocket aurora: the phone app's shader (React Bits "Aurora", simplex-noise band) in WebGL, behind
   the app (z-index -1, under the transparent chat column). Only on the empty new-chat screen. */
.dt-aurora { z-index: -1; top: auto; height: 45vh; }
.dt-aurora canvas { display: block; width: 100%; height: 100%; }
.dt-aurora { transition: opacity .5s ease; }
body:not([data-ds-dark-theme]) .dt-aurora { opacity: .6; }
html:not([data-dsh-hero]) body .dt-aurora { opacity: 0; }

/* Pocket composer: peach send button with a dark arrow, soft peach ring while typing */
html[data-dsh-theme="pocket"] body [class*="_card"] [class*="_primary"] { background: var(--sk-accent) !important; color: #18181b !important; }
html[data-dsh-theme="pocket"] body:not([data-ds-dark-theme]) [class*="_card"] [class*="_primary"] { color: #fff !important; }
html[data-dsh-theme="pocket"] body [class*="_card"] [class*="_primary"]:hover:not(:disabled) { filter: brightness(1.08); }
html[data-dsh-theme="pocket"] body [class*="_card"] { transition: box-shadow .15s ease; }
html[data-dsh-theme="pocket"] body [class*="_card"]:focus-within { box-shadow: 0 0 0 1px color-mix(in srgb, var(--sk-accent) 55%, transparent), 0 0 18px color-mix(in srgb, var(--sk-accent) 14%, transparent) !important; }

.dt-picker {
	position: fixed; z-index: 2147483001; width: 236px; padding: 6px;
	background: var(--sk-menu); color: var(--sk-text);
	border: .5px solid var(--sk-line-strong); border-radius: 8px;
	box-shadow: 0 10px 30px rgba(0, 0, 0, .18);
	font: 13px/1.3 var(--dsw-font-family, -apple-system, sans-serif);
}
.dt-head { padding: 6px 8px 4px; font-size: 11px; color: var(--sk-dim); letter-spacing: .04em; text-transform: uppercase; }
.dt-row {
	display: flex; align-items: center; gap: 10px; width: 100%; padding: 6px 8px;
	border: 0; border-radius: 6px; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer;
}
.dt-row:hover, .dt-row:focus-visible { background: var(--sk-hover-bg); outline: none; }
.dt-row[aria-checked="true"] { box-shadow: inset 2px 0 0 var(--sk-accent); }
.dt-seal { flex: none; width: 22px; height: 22px; border-radius: 3px; display: grid; place-items: center; color: #f6f1e8; }
.dt-chip { flex: none; width: 22px; height: 22px; border-radius: 3px; border: .5px solid var(--sk-line-strong); }
.dt-text { display: grid; flex: 1; }
.dt-note { font-size: 11px; color: var(--sk-dim); }
.dt-sep { height: .5px; margin: 4px 2px; background: var(--sk-line); }
`;

		// Pocket aurora: same shader and speed as the phone app (src/components/Aurora.tsx). Drawn at 1/3
		// resolution and scaled up, at most 30 fps, and only while the new-chat screen is shown and DSH is
		// the focused window; otherwise no frames are drawn at all.
		const AURORA_FS = `precision highp float;
uniform float uTime; uniform vec2 uRes; uniform vec3 c0; uniform vec3 c1;
vec3 permute(vec3 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod(i, 289.0);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m; m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  uv.y = 1.0 - uv.y;
  float t = abs(uv.x - 0.5) * 2.0;
  vec3 ramp = mix(c1, c0, t);
  float height = exp(snoise(vec2(uv.x * 2.0 + uTime * 0.1, uTime * 0.25)) * 0.5);
  height = uv.y * 2.0 - height + 0.2;
  float intensity = 0.6 * height;
  float a = smoothstep(-0.05, 0.45, intensity);
  gl_FragColor = vec4(min(intensity * ramp * a, vec3(a)), a);
}`;
		function aurora(box) {
			const canvas = document.createElement("canvas");
			box.appendChild(canvas);
			const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, powerPreference: "low-power" });
			if (!gl) return;
			const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); return x; };
			const prog = gl.createProgram();
			gl.attachShader(prog, sh(gl.VERTEX_SHADER, "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }"));
			gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, AURORA_FS));
			gl.linkProgram(prog);
			if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return console.warn("dsh-themes aurora:", gl.getProgramInfoLog(prog));
			gl.useProgram(prog);
			gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
			gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
			gl.enableVertexAttribArray(0);
			gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
			const u = (k) => gl.getUniformLocation(prog, k);
			const hex = (hx) => [1, 3, 5].map((i) => parseInt(hx.slice(i, i + 2), 16) / 255);
			gl.uniform3fv(u("c0"), hex("#e8a87c"));
			gl.uniform3fv(u("c1"), hex("#8a5636"));
			const uTime = u("uTime"), uRes = u("uRes");
			const S = 3;
			const size = () => {
				canvas.width = Math.max(1, Math.ceil(innerWidth / S));
				canvas.height = Math.max(1, Math.ceil(innerHeight * 0.45 / S));
				gl.viewport(0, 0, canvas.width, canvas.height);
				gl.uniform2f(uRes, canvas.width, canvas.height);
			};
			size();
			const t0 = performance.now();
			let timer = null;
			const live = () => box.isConnected && "dshHero" in document.documentElement.dataset && !("dshAway" in document.documentElement.dataset);
			const draw = () => {
				timer = null;
				if (!live()) return;
				gl.uniform1f(uTime, 6 + (performance.now() - t0) / 1000 * 0.8);
				gl.drawArrays(gl.TRIANGLES, 0, 3);
				timer = setTimeout(draw, 33);
			};
			box._kick = () => { if (!timer && live()) draw(); };
			box._stop = () => { clearTimeout(timer); timer = null; removeEventListener("resize", size); gl.getExtension("WEBGL_lose_context")?.loseContext(); };
			addEventListener("resize", size);
			box._kick();
		}

		function ambient(kind) {
			const box = document.createElement("div");
			box.className = "dt-ambient";
			box.setAttribute("aria-hidden", "true");
			box.dataset.plugin = TAG;
			if (kind === "petals" || kind === "jasmine") {
				for (let i = 0; i < 2; i++) {
					const p = document.createElement("div");
					p.className = `dt-fall ${kind === "petals" ? "dt-petal" : "dt-jasmine"}`;
					const fall = 18 + Math.random() * 14, drift = 4 + Math.random() * 4;
					p.style.left = 30 + Math.random() * 75 + "vw";
					p.style.animationDuration = `${fall}s, ${drift}s`;
					p.style.animationDelay = `${-Math.random() * fall}s, ${-Math.random() * drift}s`;
					box.appendChild(p);
				}
			} else if (kind === "aurora") {
				box.classList.add("dt-aurora");
				aurora(box);
			} else if (kind === "stars") {
				for (const [x, y] of [[62, 6], [71, 14], [84, 4], [90, 18], [77, 24]]) {
					const s = document.createElement("div");
					s.className = "dt-star";
					s.style.left = x + "vw";
					s.style.top = y + "vh";
					const d = 5 + Math.random() * 6;
					s.style.animationDuration = `${d}s`;
					s.style.animationDelay = `${-Math.random() * d}s`;
					box.appendChild(s);
				}
			}
			return box;
		}

		const inject = [];
		function apply(ctx) {
			ctx.effect(() => {
				const base = document.createElement("style");
				base.dataset.plugin = TAG;
				base.dataset.pluginCss = "base";
				base.textContent = baseCss;
				const theme = document.createElement("style");
				theme.dataset.plugin = TAG;
				theme.dataset.pluginCss = "theme";
				document.head.append(base, theme);
				let box = null;
				let picker = null;

				const render = () => {
					const t = byId(localStorage.getItem(THEME_KEY));
					theme.textContent = themeCss(t, glassLevel());
					document.documentElement.dataset.dshTheme = t.id;
					document.documentElement.dataset.dshSaver = saverOn() ? "on" : "off";
					box?._stop?.();
					box?.remove();
					box = t.ambient && (t.ambient === "aurora" || !saverOn()) && localStorage.getItem(AMBIENT_KEY) !== "off" ? ambient(t.ambient) : null;
					if (box) {
						document.body.appendChild(box);
						box._kick?.();
					}
				};

				const close = () => {
					picker?.remove();
					picker = null;
				};
				const open = (anchor) => {
					const dark = document.body.hasAttribute("data-ds-dark-theme");
					const current = byId(localStorage.getItem(THEME_KEY)).id;
					picker = document.createElement("div");
					picker.className = "dt-picker";
					picker.dataset.plugin = TAG;
					picker.setAttribute("role", "menu");
					const head = document.createElement("div");
					head.className = "dt-head";
					head.textContent = "Theme";
					picker.appendChild(head);
					for (const t of THEMES) {
						const m = dark ? t.dark : t.light;
						const row = document.createElement("button");
						row.className = "dt-row";
						row.setAttribute("role", "menuitemradio");
						row.setAttribute("aria-checked", String(t.id === current));
						const seal = document.createElement("span");
						seal.className = "dt-seal";
						seal.style.background = m.button ?? m.accent;
						seal.style.font = t.glyphFont;
						seal.textContent = t.glyph;
						const chip = document.createElement("span");
						chip.className = "dt-chip";
						chip.style.background = m.base;
						const text = document.createElement("span");
						text.className = "dt-text";
						const name = document.createElement("span");
						name.textContent = t.name;
						const note = document.createElement("span");
						note.className = "dt-note";
						note.textContent = t.note;
						text.append(name, note);
						row.append(seal, text, chip);
						row.addEventListener("click", () => {
							localStorage.setItem(THEME_KEY, t.id);
							close();
							render();
						});
						picker.appendChild(row);
					}
					const sep = document.createElement("div");
					sep.className = "dt-sep";
					const saver = document.createElement("button");
					saver.className = "dt-row";
					saver.setAttribute("role", "menuitemcheckbox");
					const sv = saverOn();
					saver.setAttribute("aria-checked", String(sv));
					saver.innerHTML = `<span class="dt-text"><span>Battery saver</span><span class="dt-note">no blur, motion or glass</span></span><span class="dt-note">${sv ? "On" : "Off"}</span>`;
					saver.addEventListener("click", () => {
						localStorage.setItem(SAVER_KEY, sv ? "off" : "on");
						close();
						render();
					});
					picker.append(sep, saver);
					{
					const motion = document.createElement("button");
					motion.className = "dt-row";
					motion.setAttribute("role", "menuitemcheckbox");
					const on = localStorage.getItem(AMBIENT_KEY) !== "off";
					motion.setAttribute("aria-checked", String(on));
					motion.innerHTML = `<span class="dt-text"><span>Ambient motion</span><span class="dt-note">${sv ? "aurora" : "aurora, petals, jasmine, stars"}</span></span><span class="dt-note">${on ? "On" : "Off"}</span>`;
					motion.addEventListener("click", () => {
						localStorage.setItem(AMBIENT_KEY, on ? "off" : "on");
						close();
						render();
					});
					picker.append(motion);
					}
					if (DESKTOP && !sv) {
						const level = glassLevel();
						const next = GLASS[(GLASS.indexOf(level) + 1) % GLASS.length];
						const glass = document.createElement("button");
						glass.className = "dt-row";
						glass.innerHTML = `<span class="dt-text"><span>Window glass</span><span class="dt-note">see the desktop through the app</span></span><span class="dt-note">${level.name}</span>`;
						glass.addEventListener("click", () => {
							localStorage.setItem(GLASS_KEY, next.id);
							close();
							render();
						});
						picker.append(glass);
					}
					document.body.appendChild(picker);
					const r = anchor.getBoundingClientRect();
					picker.style.left = Math.max(8, Math.min(r.left, innerWidth - picker.offsetWidth - 8)) + "px";
					picker.style.top = Math.min(r.bottom + 8, innerHeight - picker.offsetHeight - 8) + "px";
					picker.querySelector('[aria-checked="true"]')?.focus();
				};

				const onClick = (e) => {
					const mark = e.target instanceof Element ? e.target.closest('[class*="_brandMark"]') : null;
					if (mark) {
						e.preventDefault();
						e.stopPropagation();
						if (picker) close();
						else open(mark);
					} else if (picker && !picker.contains(e.target)) close();
					setTimeout(hero, 80);
				};
				const onKey = (e) => {
					if (e.key === "Enter") setTimeout(hero, 80);
					if (e.key === "Escape" && picker) close();
				};
				// another tab or the phone changing the theme in this same browser profile
				const onStorage = (e) => {
					if (e.key === THEME_KEY || e.key === AMBIENT_KEY || e.key === GLASS_KEY || e.key === SAVER_KEY) render();
				};
				const away = () => {
					if (document.hasFocus() && document.visibilityState === "visible") delete document.documentElement.dataset.dshAway;
					else document.documentElement.dataset.dshAway = "";
					box?._kick?.();
				};
				// the empty new-chat screen (DSH's hero with the fish mark); a cheap check, no DOM observer
				const hero = () => {
					const on = !!document.querySelector('[class*="fishHitbox"]');
					if (on === "dshHero" in document.documentElement.dataset) return;
					if (on) document.documentElement.dataset.dshHero = "";
					else delete document.documentElement.dataset.dshHero;
					box?._kick?.();
				};
				const heroTimer = setInterval(hero, 700);
				window.addEventListener("focus", away);
				window.addEventListener("blur", away);
				document.addEventListener("visibilitychange", away);
				hero();
				away();
				document.addEventListener("click", onClick, true);
				document.addEventListener("keydown", onKey);
				window.addEventListener("storage", onStorage);
				render();
				return () => {
					window.removeEventListener("focus", away);
					window.removeEventListener("blur", away);
					document.removeEventListener("visibilitychange", away);
					delete document.documentElement.dataset.dshAway;
					clearInterval(heroTimer);
					delete document.documentElement.dataset.dshHero;
					document.removeEventListener("click", onClick, true);
					document.removeEventListener("keydown", onKey);
					window.removeEventListener("storage", onStorage);
					close();
					box?._stop?.();
					box?.remove();
					base.remove();
					theme.remove();
					delete document.documentElement.dataset.dshTheme;
					delete document.documentElement.dataset.dshSaver;
				};
			}, "themes");
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
