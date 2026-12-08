// Hand-written client bundle in the dsh-client-modules factory format (no build step).
// Two buttons in every finished answer's action row:
//   TL;DR  a panel above the composer shows a two-sentence summary and the browser speaks it
//   Walk   a full-screen deck of small topic cards, each spoken in turn, card after card
// Speech is the browser's own speechSynthesis (free, instant); the host only summarizes.
window.__ModuleLoader__.load({
	id: "dsh-tldr",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");
		const h = React.createElement;
		const { createPortal } = require("react-dom");

		const BASE = "/plugins/dsh-tldr";
		const MARK = "dshWalk";

		// ── the conversation behind an action row ────────────────────────────
		// The row is its own flow item after the turn; the answer is the assistant text in the flow
		// items before it, back to the owner's message, and its last text block is the final reply.
		// Walking further back gives the earlier exchanges the middleman needs (only what is rendered).
		const HISTORY_TURNS = 4; // owner messages, including the one this answer replies to
		function conversationFor(button) {
			const turns = []; // newest first: { user, blocks }
			let turn = { user: "", blocks: [] };
			let item = button.closest('[class*="_flowItem"]')?.previousElementSibling;
			for (; item && turns.length < HISTORY_TURNS; item = item.previousElementSibling) {
				const user = item.querySelector('[class*="_userRow"]');
				if (user) {
					turn.user = user.innerText.trim();
					turns.push(turn);
					turn = { user: "", blocks: [] };
					continue;
				}
				const text = [...item.querySelectorAll("[data-text-interaction-source]")].map((n) => n.innerText.trim()).filter(Boolean).join("\n");
				if (text) turn.blocks.unshift(text);
			}
			if (turn.blocks.length && turns.length < HISTORY_TURNS) turns.push(turn);
			const [current = { user: "", blocks: [] }, ...earlier] = turns;
			const history = [];
			for (const t of earlier.reverse()) {
				if (t.user) history.push({ role: "user", text: t.user });
				if (t.blocks.length) history.push({ role: "agent", text: t.blocks.at(-1) });
			}
			if (current.user) history.push({ role: "user", text: current.user });
			return { answer: current.blocks.at(-1) ?? "", context: current.blocks.slice(0, -1).join("\n\n"), history };
		}

		async function post(path, body, raw) {
			const res = await fetch(`${BASE}/${path}`, { method: "POST", body: raw ? body : JSON.stringify(body) });
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
			return data;
		}

		async function summarize(convo, mode) {
			if (!convo.answer) throw new Error("No answer text found on screen");
			return post("summarize", { ...convo, mode });
		}

		// ── composer ─────────────────────────────────────────────────────────
		async function submit(text) {
			const input = document.querySelector('[data-composer-input="true"]');
			if (!input) throw new Error("No chat box on screen");
			input.focus();
			document.execCommand("insertText", false, text);
			await new Promise((r) => setTimeout(r, 120));
			const card = input.closest('[class*="_root"]') ?? document;
			const send = card.querySelector('button[class*="_primary"]') ?? document.querySelector('[aria-label="Send message"]');
			if (!send || send.disabled) throw new Error("Send button unavailable (is the agent still running?)");
			send.click();
			input.blur(); // keep the phone keyboard down
		}

		// ── recording: tap to start, tap to stop; 16 kHz mono WAV for Voxtral ──
		let rec = null;
		async function record() {
			// made inside the tap: Chrome on Android leaves a context created after the permission
			// prompt suspended, and then nothing is captured
			const ac = new AudioContext();
			const resumed = ac.resume();
			try {
				const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
				await resumed;
				const source = ac.createMediaStreamSource(stream);
				const proc = ac.createScriptProcessor(4096, 1, 1);
				const mute = ac.createGain();
				mute.gain.value = 0;
				source.connect(proc);
				proc.connect(mute);
				mute.connect(ac.destination);
				const chunks = [];
				proc.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
				rec = {
					stop() {
						rec = null;
						proc.onaudioprocess = null;
						proc.disconnect();
						source.disconnect();
						stream.getTracks().forEach((t) => t.stop());
						const rate = ac.sampleRate;
						ac.close();
						return wav16k(chunks, rate);
					},
				};
			} catch (error) {
				ac.close();
				throw error;
			}
		}
		function wav16k(chunks, inRate) {
			const RATE = 16000;
			let length = 0;
			for (const c of chunks) length += c.length;
			const all = new Float32Array(length);
			let o = 0;
			for (const c of chunks) { all.set(c, o); o += c.length; }
			const ratio = inRate / RATE;
			const out = new Int16Array(Math.floor(length / ratio));
			for (let i = 0; i < out.length; i++) {
				// box-filter downsample: average the input samples this output sample covers
				const from = Math.floor(i * ratio), to = Math.min(length, Math.floor((i + 1) * ratio));
				let sum = 0;
				for (let j = from; j < to; j++) sum += all[j];
				const v = Math.max(-1, Math.min(1, sum / Math.max(1, to - from)));
				out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
			}
			const buf = new ArrayBuffer(44 + out.byteLength);
			const dv = new DataView(buf);
			const str = (p, s) => [...s].forEach((ch, i) => dv.setUint8(p + i, ch.charCodeAt(0)));
			str(0, "RIFF"); dv.setUint32(4, 36 + out.byteLength, true); str(8, "WAVE");
			str(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
			dv.setUint32(24, RATE, true); dv.setUint32(28, RATE * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
			str(36, "data"); dv.setUint32(40, out.byteLength, true);
			new Int16Array(buf, 44).set(out);
			return { blob: new Blob([buf], { type: "audio/wav" }), seconds: out.length / RATE };
		}

		// ── speech ───────────────────────────────────────────────────────────
		let voices = [];
		const loadVoices = () => { voices = speechSynthesis.getVoices(); };
		function voiceFor(lang) {
			const want = lang === "ar" ? "ar" : "en";
			const fit = voices.filter((v) => v.lang.toLowerCase().startsWith(want));
			return fit.find((v) => /google/i.test(v.name) && (want === "ar" || /us|gb/i.test(v.lang)))
				?? fit.find((v) => v.lang.toLowerCase() === "en-us") ?? fit[0] ?? null;
		}
		let speaking = 0; // generation: a newer say() or silence() orphans older callbacks
		// One utterance per sentence: Chrome cuts long utterances off, and sentence breaks keep
		// pause/stop responsive.
		function say(text, lang, onDone) {
			speechSynthesis.cancel();
			const gen = ++speaking;
			const parts = text.match(/[^.!?؟。]+[.!?؟。]*\s*/g)?.map((s) => s.trim()).filter(Boolean) ?? [text];
			const voice = voiceFor(lang);
			parts.forEach((part, i) => {
				const u = new SpeechSynthesisUtterance(part);
				u.lang = voice?.lang ?? (lang === "ar" ? "ar-SA" : "en-US");
				if (voice) u.voice = voice;
				u.rate = 1.05;
				if (i === parts.length - 1) u.onend = () => gen === speaking && onDone?.();
				u.onerror = (e) => gen === speaking && e.error !== "interrupted" && e.error !== "canceled" && onDone?.();
				speechSynthesis.speak(u);
			});
		}
		function silence() {
			speaking++;
			speechSynthesis.cancel();
		}

		// ── shared UI store ──────────────────────────────────────────────────
		// panel: null
		//   | { kind: "tldr", convo, status, lang, text, error, reply }
		//   | { kind: "walk", convo, status, lang, cards, index, playing, error, reply }
		// reply: null | { status: "recording" | "transcribing" | "drafting" | "review" | "sending" | "error", said, message, error, started }
		let panel = null;
		const listeners = new Set();
		const set = (next) => {
			panel = next;
			for (const l of listeners) l();
		};
		const patch = (part) => panel && set({ ...panel, ...part });
		const patchReply = (part) => panel && set({ ...panel, reply: part && { ...panel.reply, ...part } });
		const usePanel = () => React.useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => panel);

		function close() {
			silence();
			rec?.stop();
			if (panel?.kind === "walk" && history.state?.[MARK]) history.back();
			set(null);
		}

		async function openTldr(button) {
			silence();
			const convo = conversationFor(button);
			set({ kind: "tldr", convo, status: "loading", reply: null });
			try {
				const { lang, text } = await summarize(convo, "tldr");
				if (panel?.kind !== "tldr" || panel.convo !== convo) return;
				patch({ status: "speaking", lang, text });
				say(text, lang, () => panel?.kind === "tldr" && panel.status === "speaking" && patch({ status: "done" }));
			} catch (error) {
				if (panel?.kind === "tldr") patch({ status: "error", error: String(error.message ?? error) });
			}
		}

		// ── deck extras: figures, anime host, settings, card edits ───────────
		// Kept apart from `panel`: playCard() relies on panel identity to know nothing changed, so
		// anything that updates mid-card lives here. Figures and hosts are keyed by card text, so an
		// improved or split card gets its own.
		//   figures/hosts: Map key -> undefined (loading) | { kind?, src, credit }
		//   busy: null | "improve" | "expand"   suggest: null | { key, text }
		const PREFS_KEY = "dsh-tldr:prefs";
		const readPrefs = () => {
			try { return { auto: true, anime: true, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") }; } catch { return { auto: true, anime: true }; }
		};
		let side = { convo: null, figures: new Map(), hosts: new Map(), busy: null, suggest: null, error: null, prefs: readPrefs() };
		const sideListeners = new Set();
		const setSide = (part) => {
			side = { ...side, ...part };
			for (const l of sideListeners) l();
		};
		const useSide = () => React.useSyncExternalStore((l) => (sideListeners.add(l), () => sideListeners.delete(l)), () => side);
		const cardKey = (c) => `${c.title}\0${c.say}`;
		function setPref(name, value) {
			const prefs = { ...side.prefs, [name]: value };
			localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
			setSide({ prefs });
			if (name === "anime" && value && panel?.kind === "walk" && panel.status === "ready") loadExtras(panel.convo, panel.cards);
		}

		// figures (and hosts, when on) for every card not yet loaded: two at a time, nearest to
		// the card on screen first
		let loading = 0;
		let jobs = [];
		function loadExtras(convo, cards) {
			if (side.convo !== convo) {
				jobs = [];
				setSide({ convo, figures: new Map(), hosts: new Map(), busy: null, suggest: null, error: null });
			}
			for (const c of cards) {
				const key = cardKey(c);
				if (!side.figures.has(key)) jobs.push({ c, key, kind: "figure" });
				if (side.prefs.anime && !side.hosts.has(key)) jobs.push({ c, key, kind: "host" });
			}
			// mark queued so a second call doesn't queue them again
			for (const j of jobs) (j.kind === "figure" ? side.figures : side.hosts).set(j.key, undefined);
			const distance = (j) => {
				const at = panel?.convo === convo ? panel.index : 0;
				const i = panel?.cards?.findIndex((c) => cardKey(c) === j.key) ?? 0;
				return (i < at ? 100 : 0) + Math.abs(i - at) * 2 + (j.kind === "host" ? 0 : 1); // hosts are quick
			};
			const run = async () => {
				loading++;
				try {
					for (;;) {
						if (side.convo !== convo || !jobs.length) return;
						jobs.sort((a, b) => distance(a) - distance(b));
						const j = jobs.shift();
						const value = j.kind === "figure"
							? await post("visual", { title: j.c.title, say: j.c.say }).catch(() => ({ kind: "none" }))
							: await post("host", { mood: j.c.mood }).catch(() => null);
						if (side.convo !== convo) return;
						const map = new Map(j.kind === "figure" ? side.figures : side.hosts);
						map.set(j.key, value);
						setSide(j.kind === "figure" ? { figures: map } : { hosts: map });
					}
				} finally {
					loading--;
				}
			};
			if (loading < 2) run();
			if (loading < 2) run();
		}

		async function openWalk(button) {
			silence();
			const convo = conversationFor(button);
			set({ kind: "walk", convo, status: "loading", cards: [], index: 0, playing: true, reply: null });
			// back button closes the deck instead of leaving the app
			if (!history.state?.[MARK]) history.pushState({ [MARK]: true }, "");
			try {
				const { lang, cards } = await summarize(convo, "walk");
				if (panel?.kind !== "walk" || panel.convo !== convo) return;
				if (!cards.length) throw new Error("Nothing to walk through");
				patch({ status: "ready", lang, cards, index: 0, playing: true });
				playCard();
				loadExtras(convo, cards);
			} catch (error) {
				if (panel?.kind === "walk") patch({ status: "error", error: String(error.message ?? error) });
			}
		}

		// speak the current card; with auto-forward on, move on after a pause to take it in
		const DIGEST_MS = 2000;
		function playCard() {
			const p = panel;
			if (p?.kind !== "walk" || p.status !== "ready") return;
			const card = p.cards[p.index];
			say(`${card.title}. ${card.say}`, p.lang, () => {
				const q = panel;
				if (q !== p || !q.playing) return;
				if (!side.prefs.auto || q.index + 1 >= q.cards.length) return patch({ playing: false });
				setTimeout(() => {
					if (panel !== q || !q.playing || !side.prefs.auto) return;
					patch({ index: q.index + 1 });
					playCard();
				}, DIGEST_MS);
			});
		}
		function go(index) {
			const p = panel;
			if (p?.kind !== "walk" || p.status !== "ready" || p.reply || side.busy) return;
			const next = Math.max(0, Math.min(p.cards.length - 1, index));
			if (next === p.index && p.playing) return;
			if (next !== p.index) setSide({ suggest: null, error: null });
			set({ ...p, index: next, playing: true });
			playCard();
		}
		function toggle() {
			const p = panel;
			if (!p || p.reply) return;
			if (p.kind === "walk") {
				if (p.playing) { silence(); patch({ playing: false }); } else go(p.index);
				return;
			}
			if (p.text) {
				if (p.status === "speaking") { silence(); patch({ status: "done" }); } else {
					patch({ status: "speaking" });
					say(p.text, p.lang, () => panel?.kind === "tldr" && panel.status === "speaking" && patch({ status: "done" }));
				}
			}
		}

		// "Better card": rewrite the card on screen; if the agent thinks it needs several cards it
		// says so, and splitting happens only when he taps it
		async function editCard(mode) {
			const p = panel;
			if (p?.kind !== "walk" || p.status !== "ready" || side.busy) return;
			silence();
			patch({ playing: false });
			setSide({ busy: mode, error: null, suggest: mode === "expand" ? side.suggest : null });
			try {
				const body = { answer: p.convo.answer, cards: p.cards.map(({ title, say }) => ({ title, say })), index: p.index };
				const result = await post(mode, body);
				const q = panel;
				if (q?.convo !== p.convo || q.kind !== "walk") return;
				const fresh = mode === "improve" ? [result.card] : result.cards;
				const cards = [...q.cards.slice(0, p.index), ...fresh, ...q.cards.slice(p.index + 1)];
				setSide({ busy: null, suggest: mode === "improve" && result.bigger ? { key: cardKey(result.card), text: result.bigger } : null });
				set({ ...q, cards, index: p.index, playing: true });
				playCard();
				loadExtras(q.convo, cards);
			} catch (error) {
				setSide({ busy: null, error: String(error.message ?? error).slice(0, 160) });
			}
		}

		// ── talking back through the middleman ───────────────────────────────
		// tap once to record, tap again to stop; the middleman turns the transcript into a message
		// for the agent, it is shown and read back, and Send puts it in the session as the owner's.
		const fail = (error) => patchReply({ status: "error", error: String(error?.message ?? error).slice(0, 200) });
		async function talk() {
			const p = panel;
			if (!p) return;
			if (p.reply?.status === "recording") return finishTalk();
			silence();
			if (p.kind === "walk") patch({ playing: false });
			patch({ reply: { status: "recording", started: Date.now() } });
			try {
				await record();
				if (panel?.reply?.status !== "recording") rec?.stop(); // cancelled during the prompt
			} catch (error) {
				fail(error);
			}
		}
		async function finishTalk() {
			const p = panel;
			if (!rec || !p) return;
			const { blob, seconds } = rec.stop();
			if (seconds < 0.4) return patchReply({ status: "error", error: "Too short. Tap the mic and talk, then tap again" });
			patchReply({ status: "transcribing" });
			try {
				const { text: said } = await post("transcribe", blob, true);
				if (panel !== p && panel?.convo !== p.convo) return;
				if (!said) throw new Error("Didn't catch any words. Try again");
				patchReply({ status: "drafting", said });
				const { message } = await post("relay", {
					said, answer: p.convo.answer, history: p.convo.history,
					cards: p.kind === "walk" ? p.cards : undefined, summary: p.kind === "tldr" ? p.text : undefined,
				});
				if (panel?.convo !== p.convo || panel.reply?.status !== "drafting") return;
				patchReply({ status: "review", message });
				say(message, /[؀-ۿ]/.test(message) ? "ar" : "en");
			} catch (error) {
				if (panel?.convo === p.convo) fail(error);
			}
		}
		function cancelTalk() {
			rec?.stop();
			silence();
			patch({ reply: null });
		}
		async function sendReply() {
			const r = panel?.reply;
			if (r?.status !== "review") return;
			silence();
			patchReply({ status: "sending" });
			// the raw words ride along so the agent can catch a misreading by the middleman
			// one line: the composer drops inserted line breaks
			const text = `${r.message} — (voice reply via TL;DR, I said: "${r.said}")`;
			try {
				const wasWalk = panel.kind === "walk";
				if (wasWalk && history.state?.[MARK]) history.back();
				set(null);
				await new Promise((res) => setTimeout(res, wasWalk ? 150 : 0));
				await submit(text);
			} catch (error) {
				set({ kind: "tldr", convo: null, status: "error", error: String(error.message ?? error), reply: null });
			}
		}

		// ── icons ────────────────────────────────────────────────────────────
		const svg = (d, size = 16) => h("svg", { viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
			d.map((p, i) => h("path", { key: i, d: p })));
		const ICON = {
			speak: ["M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z", "M15.5 9a4 4 0 0 1 0 6", "M18 6.5a7.5 7.5 0 0 1 0 11"],
			walk: ["M7 4.5h10a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 17 17.5H7A1.5 1.5 0 0 1 5.5 16V6A1.5 1.5 0 0 1 7 4.5z", "M8.5 20.5h7", "M9 9h6", "M9 12.5h4"],
			play: ["M8 5.5v13l10-6.5z"],
			pause: ["M8.5 5.5v13", "M15.5 5.5v13"],
			prev: ["M15 6l-6 6 6 6"],
			next: ["M9 6l6 6-6 6"],
			close: ["M6 6l12 12", "M18 6L6 18"],
			mic: ["M12 3.5a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 12 3.5z", "M6.5 11a5.5 5.5 0 0 0 11 0", "M12 16.5v4"],
			send: ["M12 19V5", "M6 11l6-6 6 6"],
			spark: ["M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z", "M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"],
		};

		// ── reply view: recording, the middleman's draft, Send ───────────────
		function useTicker(on) {
			const [, tick] = React.useState(0);
			React.useEffect(() => {
				if (!on) return;
				const id = setInterval(() => tick((n) => n + 1), 500);
				return () => clearInterval(id);
			}, [on]);
		}
		function ReplyView({ r }) {
			useTicker(r.status === "recording");
			const secs = r.status === "recording" ? Math.floor((Date.now() - r.started) / 1000) : 0;
			const btn = (label, onClick, cls = "", icon = null) => h("button", { type: "button", className: `dsh-reply-btn ${cls}`, onClick }, icon ? svg(icon, 18) : null, label);
			if (r.status === "recording") {
				return h("div", { className: "dsh-reply", "data-status": "recording" },
					h("button", { type: "button", className: "dsh-reply-rec", onClick: talk, "aria-label": "Stop and send to the middleman" },
						h("span", { className: "dsh-reply-recdot" }), `Recording ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")} · tap when done`),
					btn("Cancel", cancelTalk, "ghost"));
			}
			const said = r.said ? h("div", { className: "dsh-reply-said", dir: "auto" }, `You said: “${r.said}”`) : null;
			if (r.status === "transcribing" || r.status === "drafting" || r.status === "sending") {
				return h("div", { className: "dsh-reply", "data-status": r.status }, said,
					h("div", { className: "dsh-reply-wait" }, r.status === "transcribing" ? "Transcribing…" : r.status === "drafting" ? "Writing your message…" : "Sending…"));
			}
			if (r.status === "error") {
				return h("div", { className: "dsh-reply", "data-status": "error" }, said,
					h("div", { className: "dsh-reply-error" }, r.error),
					h("div", { className: "dsh-reply-actions" }, btn("Try again", talk, "", ICON.mic), btn("Cancel", cancelTalk, "ghost")));
			}
			return h("div", { className: "dsh-reply", "data-status": "review" }, said,
				h("div", { className: "dsh-reply-label" }, "Message to the agent"),
				h("div", { className: "dsh-reply-message", dir: "auto" }, r.message),
				h("div", { className: "dsh-reply-actions" },
					btn("Send", sendReply, "primary", ICON.send), btn("Again", talk, "", ICON.mic), btn("Cancel", cancelTalk, "ghost")));
		}

		// ── action row buttons ───────────────────────────────────────────────
		// Borrow the class of the row's own buttons so ours size and hover exactly like Copy.
		function ActionButton({ label, icon, onPress }) {
			const ref = React.useRef(null);
			React.useLayoutEffect(() => {
				const own = ref.current?.parentElement?.querySelector('button[class*="_action"]:not(.dsh-tldr-action)');
				if (own && ref.current) ref.current.className = `${own.className} dsh-tldr-action`;
			}, []);
			return h("button", { ref, type: "button", className: "dsh-tldr-action", "aria-label": label, title: label, onClick: () => onPress(ref.current) }, svg(icon));
		}
		const TldrAction = () => h(ActionButton, { label: "TL;DR: speak a short summary", icon: ICON.speak, onPress: openTldr });
		const WalkAction = () => h(ActionButton, { label: "Walk through this answer card by card", icon: ICON.walk, onPress: openWalk });

		// ── TL;DR panel ──────────────────────────────────────────────────────
		function TldrPanel({ p }) {
			const ref = React.useRef(null);
			// float just above the composer, wherever it currently sits
			React.useLayoutEffect(() => {
				let frame = 0;
				const place = () => {
					const card = document.querySelector('[data-composer-input="true"]')?.closest('[class*="_card"]');
					const top = card?.getBoundingClientRect().top ?? innerHeight - 140;
					if (ref.current) ref.current.style.bottom = `${Math.max(8, innerHeight - top + 8)}px`;
					frame = requestAnimationFrame(place);
				};
				place();
				return () => cancelAnimationFrame(frame);
			}, []);
			const body = p.status === "loading" ? "Summarizing…" : p.status === "error" ? p.error : p.text;
			return h("div", { ref, className: "dsh-tldr-panel", "data-status": p.status, role: "status", "aria-live": "polite" },
				h("div", { className: "dsh-tldr-head" },
					h("span", { className: "dsh-tldr-dot" }),
					h("span", { className: "dsh-tldr-label" }, "TL;DR"),
					p.text && !p.reply ? h("button", { type: "button", className: "dsh-tldr-icon", onClick: talk, "aria-label": "Talk back" }, svg(ICON.mic)) : null,
					p.text && !p.reply ? h("button", { type: "button", className: "dsh-tldr-icon", onClick: toggle, "aria-label": p.status === "speaking" ? "Stop speaking" : "Speak again" }, svg(p.status === "speaking" ? ICON.pause : ICON.play)) : null,
					h("button", { type: "button", className: "dsh-tldr-icon", onClick: close, "aria-label": "Close" }, svg(ICON.close))),
				h("div", { className: "dsh-tldr-text", dir: "auto" }, body),
				p.reply ? h(ReplyView, { r: p.reply }) : null);
		}

		// a loading bar until the figure arrives; a card without one just closes the gap
		function Figure({ figure }) {
			const [shown, setShown] = React.useState(false);
			if (figure === null || figure?.kind === "none") return null;
			if (!figure) return h("div", { className: "dsh-walk-figure", "data-loading": "" }, h("div", { className: "dsh-walk-bar" }));
			return h("figure", { className: "dsh-walk-figure", "data-kind": figure.kind, "data-shown": shown },
				h("img", { src: figure.src, alt: "", onLoad: () => setShown(true), onError: () => setShown(false) }),
				figure.credit ? h("figcaption", null, figure.credit) : null);
		}
		// the anime host reacting to the card, beside its title
		function Host({ host }) {
			const [shown, setShown] = React.useState(false);
			if (host === null) return null;
			return h("div", { className: "dsh-walk-host", "data-shown": shown, title: host?.credit || undefined },
				host ? h("img", { src: host.src, alt: "", onLoad: () => setShown(true) }) : null);
		}

		// ── Walk deck ────────────────────────────────────────────────────────
		const ACCENTS = ["#4c8df6", "#9b7cf6", "#2fb6a3", "#e0a52c", "#ec6f9a", "#5fb85f"];
		const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
		function Chip({ on, label, onClick }) {
			return h("button", { type: "button", className: "dsh-walk-chip", "data-on": on, "aria-pressed": on, onClick }, label);
		}
		function WalkDeck({ p }) {
			const s = useSide();
			const touch = React.useRef(null);
			const ready = p.status === "ready";
			const card = ready ? p.cards[p.index] : null;
			const key = card ? cardKey(card) : "";
			const mine = s.convo === p.convo;
			const onTouchStart = (e) => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; };
			const onTouchEnd = (e) => {
				const t = touch.current;
				touch.current = null;
				if (!t || !ready) return;
				const dx = e.changedTouches[0].clientX - t.x, dy = e.changedTouches[0].clientY - t.y;
				if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(p.index + (dx < 0 ? 1 : -1));
			};
			const suggest = mine && s.suggest?.key === key ? s.suggest.text : null;
			const accent = ACCENTS[p.index % ACCENTS.length];
			return h("div", { className: "dsh-walk", "data-owns-swipe": "", role: "dialog", "aria-modal": true, "aria-label": "Walk through", onTouchStart, onTouchEnd, style: { "--accent": accent } },
				h("div", { className: "dsh-walk-head" },
					h("span", { className: "dsh-walk-label" }, ready ? `${p.index + 1} / ${p.cards.length}` : "Walk"),
					h("div", { className: "dsh-walk-chips" },
						h(Chip, { on: s.prefs.auto, label: "Auto-next", onClick: () => setPref("auto", !s.prefs.auto) }),
						h(Chip, { on: s.prefs.anime, label: "Anime", onClick: () => setPref("anime", !s.prefs.anime) })),
					h("button", { type: "button", className: "dsh-tldr-icon", onClick: close, "aria-label": "Close" }, svg(ICON.close, 20))),
				h("div", { className: "dsh-walk-stage", onClick: ready && !p.reply && !s.busy ? toggle : undefined },
					p.reply
						? h("div", { className: "dsh-walk-card dsh-walk-replycard" }, h(ReplyView, { r: p.reply }))
						: ready
						? h("div", { key, className: "dsh-walk-card", dir: "auto", "data-playing": p.playing, "data-busy": !!s.busy },
							h(Figure, { key: `f${key}`, figure: mine ? (s.figures.has(key) ? s.figures.get(key) : undefined) : undefined }),
							h("div", { className: "dsh-walk-titlerow" },
								h("div", { className: "dsh-walk-title" }, card.title),
								s.prefs.anime ? h(Host, { key: `h${key}`, host: mine ? s.hosts.get(key) : undefined }) : null),
							h("div", { className: "dsh-walk-say" }, card.say),
							s.busy ? h("div", { className: "dsh-walk-note" }, h("div", { className: "dsh-walk-bar" }), s.busy === "improve" ? "Making a better card…" : "Splitting into cards…") : null,
							mine && s.error ? h("div", { className: "dsh-walk-note", "data-error": "" }, s.error) : null)
						: h("div", { className: "dsh-walk-card", "data-status": p.status }, p.status === "error" ? p.error : "Making cards…")),
				// outside the card so a long card can't scroll it out of sight
				suggest && !s.busy && !p.reply ? h("div", { className: "dsh-walk-suggest" },
					h("div", { className: "dsh-walk-suggest-text" }, suggest),
					h("button", { type: "button", className: "dsh-reply-btn primary", onClick: () => editCard("expand") }, "Split it"),
					h("button", { type: "button", className: "dsh-tldr-icon", "aria-label": "Keep one card", onClick: () => setSide({ suggest: null }) }, svg(ICON.close))) : null,
				ready && !p.reply ? h("div", { className: "dsh-walk-dots" }, p.cards.map((_, i) => h("button", { key: i, type: "button", "aria-label": `Card ${i + 1}`, "data-on": i === p.index, onClick: () => go(i) }))) : null,
				ready && !p.reply ? h("div", { className: "dsh-walk-row" },
					h("button", { type: "button", className: "dsh-walk-talk", onClick: stop(() => editCard("improve")), disabled: !!s.busy }, svg(ICON.spark, 20), "Better card"),
					h("button", { type: "button", className: "dsh-walk-talk", onClick: talk, disabled: !!s.busy }, svg(ICON.mic, 20), "Talk back")) : null,
				p.reply ? null : h("div", { className: "dsh-walk-controls" },
					h("button", { type: "button", onClick: () => go(p.index - 1), disabled: !ready || p.index === 0 || !!s.busy, "aria-label": "Previous card" }, svg(ICON.prev, 26)),
					h("button", { type: "button", className: "dsh-walk-play", onClick: toggle, disabled: !ready || !!s.busy, "aria-label": p.playing ? "Pause" : "Play" }, svg(p.playing ? ICON.pause : ICON.play, 26)),
					h("button", { type: "button", onClick: () => go(p.index + 1), disabled: !ready || p.index >= p.cards.length - 1 || !!s.busy, "aria-label": "Next card" }, svg(ICON.next, 26))));
		}

		function Overlay() {
			const p = usePanel();
			if (!p) return null;
			// portal to body: fixed positioning must not inherit a transformed composer ancestor
			return createPortal(p.kind === "walk" ? h(WalkDeck, { p }) : h(TldrPanel, { p }), document.body);
		}

		const css = `
.dsh-tldr-panel { position: fixed; left: 50%; transform: translateX(-50%); z-index: 40; width: min(92vw, 560px); box-sizing: border-box;
	padding: 10px 12px 12px 14px; border-radius: 16px; background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-base, #222));
	color: var(--dsw-alias-label-primary, #eee); border: 1px solid color-mix(in srgb, var(--c) 55%, transparent); box-shadow: 0 6px 22px rgb(0 0 0 / .3); --c: #4c8df6; }
.dsh-tldr-panel[data-status="loading"] { --c: #e0a52c; }
.dsh-tldr-panel[data-status="error"] { --c: #e5484d; }
.dsh-tldr-panel[data-status="done"] { --c: #9aa0a6; }
.dsh-tldr-head { display: flex; align-items: center; gap: 8px; }
.dsh-tldr-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--c); }
.dsh-tldr-panel[data-status="speaking"] .dsh-tldr-dot { animation: dsh-tldr-pulse .8s ease-in-out infinite alternate; }
.dsh-tldr-panel[data-status="loading"] .dsh-tldr-dot { animation: dsh-tldr-blink 1s ease-in-out infinite; }
.dsh-tldr-label { flex: 1; font-weight: 600; font-size: 13px; letter-spacing: .02em; }
.dsh-tldr-icon { width: 32px; height: 32px; border: none; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary, #aaa);
	display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; }
@media (hover: hover) { .dsh-tldr-icon:hover { background: var(--dsw-alias-interactive-bg-hover, rgb(127 127 127 / .15)); } }
.dsh-tldr-text { margin-top: 4px; font-size: 15px; line-height: 22px; unicode-bidi: plaintext; max-height: 30vh; overflow: auto; }
.dsh-tldr-panel[data-status="loading"] .dsh-tldr-text { color: var(--dsw-alias-label-secondary, #aaa); }
@keyframes dsh-tldr-pulse { to { transform: scale(1.5); } }
@keyframes dsh-tldr-blink { 50% { opacity: .25; } }

.dsh-walk { position: fixed; inset: 0; z-index: 60; display: flex; flex-direction: column; box-sizing: border-box;
	padding: max(12px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom));
	background: radial-gradient(120% 60% at 50% 0%, color-mix(in srgb, var(--accent) 16%, transparent), transparent 70%), var(--dsw-alias-bg-base, #1b1a19);
	color: var(--dsw-alias-label-primary, #eee); touch-action: pan-y; transition: background .5s ease; }
.dsh-walk-head { display: flex; align-items: center; gap: 8px; min-height: 44px; }
.dsh-walk-label { flex: 1; font-weight: 700; font-size: 14px; letter-spacing: .04em; color: var(--accent); }
.dsh-walk-chips { display: flex; gap: 6px; }
.dsh-walk-chip { height: 30px; padding: 0 12px; border-radius: 999px !important; font-size: 13px; font-weight: 600; cursor: pointer;
	border: 1px solid rgb(127 127 127 / .3); background: transparent; color: var(--dsw-alias-label-secondary, #aaa); }
.dsh-walk-chip[data-on="true"] { background: color-mix(in srgb, var(--accent) 22%, transparent); border-color: color-mix(in srgb, var(--accent) 60%, transparent); color: var(--dsw-alias-label-primary, #eee); }
.dsh-walk-stage { flex: 1; display: flex; align-items: center; justify-content: center; min-height: 0; }
.dsh-walk-card { position: relative; width: min(100%, 560px); max-height: 100%; overflow: auto; box-sizing: border-box; padding: 24px 22px 26px; border-radius: 24px;
	background: linear-gradient(165deg, color-mix(in srgb, var(--accent) 13%, var(--dsw-alias-bg-elevated, #262524)) 0%, var(--dsw-alias-bg-elevated, #232221) 55%);
	border: 1px solid color-mix(in srgb, var(--accent) 22%, rgb(127 127 127 / .2)); box-shadow: 0 18px 40px rgb(0 0 0 / .35), inset 0 1px 0 rgb(255 255 255 / .05);
	unicode-bidi: plaintext; animation: dsh-walk-in .3s cubic-bezier(.2, .8, .2, 1); }
.dsh-walk-card::before { content: ""; position: absolute; left: 22px; top: 0; width: 44px; height: 4px; border-radius: 0 0 4px 4px; background: var(--accent); }
.dsh-walk-card[data-playing="true"] { border-color: color-mix(in srgb, var(--accent) 65%, transparent); }
.dsh-walk-card[data-busy="true"] .dsh-walk-say, .dsh-walk-card[data-busy="true"] .dsh-walk-title { opacity: .45; }
.dsh-walk-card[data-status] { text-align: center; color: var(--dsw-alias-label-secondary, #aaa); font-size: 16px; }
.dsh-walk-card[data-status="error"] { color: #e5484d; }
.dsh-walk-titlerow { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.dsh-walk-title { flex: 1; font-size: 25px; line-height: 31px; font-weight: 800; letter-spacing: -.01em; }
.dsh-walk-say { font-size: 19px; line-height: 29px; color: color-mix(in srgb, var(--dsw-alias-label-primary, #eee) 88%, transparent); }
.dsh-walk-host { flex: none; width: 72px; height: 72px; border-radius: 20px; overflow: hidden; background: color-mix(in srgb, var(--accent) 18%, transparent);
	box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 55%, transparent); }
.dsh-walk-host img { width: 100%; height: 100%; object-fit: cover; opacity: 0; transform: scale(.9); transition: opacity .35s, transform .35s; }
.dsh-walk-host[data-shown="true"] img { opacity: 1; transform: none; }
.dsh-walk-host:not([data-shown="true"]) { animation: dsh-tldr-blink 1.2s ease-in-out infinite; }
.dsh-walk-note { margin-top: 14px; font-size: 14px; color: var(--dsw-alias-label-secondary, #aaa); display: flex; flex-direction: column; gap: 8px; }
.dsh-walk-note[data-error] { color: #e5484d; }
.dsh-walk-suggest { align-self: center; width: min(100%, 560px); box-sizing: border-box; margin-top: 12px; padding: 8px 6px 8px 14px; border-radius: 16px;
	display: flex; align-items: center; gap: 8px; background: color-mix(in srgb, var(--accent) 14%, transparent); border: 1px dashed color-mix(in srgb, var(--accent) 60%, transparent);
	animation: dsh-walk-in .3s ease-out; }
.dsh-walk-suggest-text { flex: 1; font-size: 14px; line-height: 19px; }
.dsh-walk-suggest .dsh-reply-btn { height: 36px; padding: 0 14px; flex: none; }
.dsh-walk-row { display: flex; justify-content: center; gap: 10px; }
.dsh-walk-talk:disabled { opacity: .4; }
.dsh-walk-figure { margin: -8px -8px 18px; aspect-ratio: 16 / 9; border-radius: 14px; overflow: hidden; position: relative; background: rgb(127 127 127 / .07); }
.dsh-walk-figure[data-kind="image"] { background: #000; }
.dsh-walk-figure[data-kind="image"] img { object-fit: cover; }
.dsh-walk-figure img { display: block; width: 100%; height: 100%; object-fit: contain; opacity: 0; transition: opacity .4s ease-out; }
.dsh-walk-figure[data-shown="true"] img { opacity: 1; }
.dsh-walk-figure figcaption { position: absolute; right: 6px; bottom: 4px; font-size: 10px; color: rgb(255 255 255 / .6); text-shadow: 0 1px 2px #000; max-width: 90%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dsh-walk-figure[data-loading] { display: flex; align-items: flex-end; }
.dsh-walk-bar { width: 100%; height: 3px; background: linear-gradient(90deg, transparent, var(--accent, #4c8df6), transparent); background-size: 40% 100%; background-repeat: no-repeat; animation: dsh-walk-bar 1.2s linear infinite; }
@keyframes dsh-walk-bar { from { background-position: -40% 0; } to { background-position: 140% 0; } }
.dsh-walk-dots { display: flex; justify-content: center; gap: 4px; padding: 14px 0 6px; }
.dsh-walk-dots button { width: 22px; height: 22px; border: none; background: transparent; padding: 0; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
.dsh-walk-dots button::after { content: ""; width: 7px; height: 7px; border-radius: 50%; background: rgb(127 127 127 / .45); }
.dsh-walk-dots button[data-on="true"]::after { background: var(--accent); width: 18px; border-radius: 4px; }
.dsh-walk-controls { display: flex; justify-content: center; align-items: center; gap: 28px; padding-top: 6px; }
.dsh-walk-controls button { width: 56px; height: 56px; border-radius: 50% !important; padding: 0; border: none; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
	background: rgb(127 127 127 / .14); color: var(--dsw-alias-label-primary, #eee); }
.dsh-walk-controls .dsh-walk-play { width: 68px; height: 68px; background: var(--accent); color: #fff; box-shadow: 0 8px 24px color-mix(in srgb, var(--accent) 45%, transparent); }
.dsh-walk-controls button:disabled { opacity: .35; cursor: default; }
.dsh-walk-talk { align-self: center; display: inline-flex; align-items: center; gap: 8px; margin: 6px 0 14px; padding: 0 22px; height: 46px;
	border-radius: 999px !important; border: 1px solid rgb(127 127 127 / .3); background: transparent; color: var(--dsw-alias-label-primary, #eee); font-size: 16px; font-weight: 600; cursor: pointer; }
.dsh-walk-replycard { padding: 20px; }
.dsh-reply { display: flex; flex-direction: column; gap: 10px; margin-top: 10px; }
.dsh-walk-replycard .dsh-reply { margin-top: 0; }
.dsh-reply-said { font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-secondary, #aaa); unicode-bidi: plaintext; }
.dsh-reply-label { font-size: 12px; font-weight: 600; letter-spacing: .03em; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #aaa); }
.dsh-reply-message { font-size: 17px; line-height: 25px; unicode-bidi: plaintext; max-height: 40vh; overflow: auto; }
.dsh-reply-wait { font-size: 15px; color: #e0a52c; }
.dsh-reply-error { font-size: 15px; color: #e5484d; }
.dsh-reply-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.dsh-reply-btn { display: inline-flex; align-items: center; gap: 6px; height: 42px; padding: 0 16px; border-radius: 999px !important; cursor: pointer; font-size: 15px; font-weight: 600;
	border: 1px solid rgb(127 127 127 / .3); background: transparent; color: var(--dsw-alias-label-primary, #eee); }
.dsh-reply-btn.primary { background: #4c8df6; border-color: #4c8df6; color: #fff; }
.dsh-reply-btn.ghost { border-color: transparent; color: var(--dsw-alias-label-secondary, #aaa); }
.dsh-reply-rec { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 56px; padding: 0 18px; border-radius: 999px !important; cursor: pointer;
	border: none; background: #e5484d; color: #fff; font-size: 16px; font-weight: 600; }
.dsh-reply-recdot { width: 10px; height: 10px; border-radius: 50%; background: #fff; animation: dsh-tldr-blink 1s ease-in-out infinite; }
@keyframes dsh-walk-in { from { opacity: 0; transform: translateY(10px); } }
@media (prefers-reduced-motion: reduce) { .dsh-walk-card, .dsh-tldr-dot { animation: none !important; } }
`;

		function apply(ctx) {
			ctx.effect(() => {
				const style = document.createElement("style");
				style.dataset.plugin = "dsh-tldr";
				style.textContent = css;
				document.head.append(style);
				loadVoices();
				speechSynthesis.addEventListener("voiceschanged", loadVoices);
				const onPop = () => panel?.kind === "walk" && (silence(), set(null));
				const onKey = (e) => e.key === "Escape" && panel && close();
				// a hidden page should not keep talking (screen off, app switch)
				const onHide = () => document.hidden && panel && (silence(), patch(panel.kind === "walk" ? { playing: false } : { status: "done" }));
				addEventListener("popstate", onPop);
				addEventListener("keydown", onKey);
				document.addEventListener("visibilitychange", onHide);
				return () => {
					removeEventListener("popstate", onPop);
					removeEventListener("keydown", onKey);
					document.removeEventListener("visibilitychange", onHide);
					speechSynthesis.removeEventListener("voiceschanged", loadVoices);
					silence();
					set(null);
					style.remove();
				};
			}, "tldr");
			ctx.slots.inject("conversation.chat.assistant-actions", () => ctx.slots.register({
				name: "conversation.chat.assistant-actions", id: "dsh-tldr", order: 30,
			}, TldrAction));
			ctx.slots.inject("conversation.chat.assistant-actions", () => ctx.slots.register({
				name: "conversation.chat.assistant-actions", id: "dsh-walk", order: 31,
			}, WalkAction));
			// one overlay for the whole page, mounted beside the composer of the open session
			ctx.slots.inject("conversation.input.overlay", () => ctx.slots.register({
				name: "conversation.input.overlay", id: "dsh-tldr", order: 90,
			}, Overlay));
		}

		exports.apply = apply;
		exports.inject = ["slots"];
		return module.exports;
	}
});
