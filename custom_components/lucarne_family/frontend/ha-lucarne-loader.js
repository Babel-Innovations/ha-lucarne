// src/loader/boot.ts
var e = [
	"lucarne-today-card",
	"lucarne-calendar-card",
	"lucarne-chores-card",
	"lucarne-rewards-admin-card"
], t = [3e3, 1e4];
function n(e) {
	try {
		return e instanceof Error ? e.stack || `${e.name}: ${e.message}` : String(e);
	} catch {
		return "Lucarne bundle failed to load (the error could not be described)";
	}
}
function r(e, t, n) {
	let r = e.ownerDocument.createElement("div");
	r.setAttribute("style", "box-sizing:border-box;padding:16px;border-radius:12px;background:var(--card-background-color,#fff);color:var(--primary-text-color,#212121);border:2px solid var(--error-color,#db4437);font-size:14px;line-height:1.4;");
	let i = e.ownerDocument.createElement("div");
	i.setAttribute("style", "font-weight:700;margin-bottom:8px;color:var(--error-color,#db4437)"), i.textContent = `Lucarne could not load (${t})`;
	let a = e.ownerDocument.createElement("pre");
	a.setAttribute("style", "margin:0 0 8px;white-space:pre-wrap;word-break:break-word;font-size:12px;max-height:220px;overflow:auto;"), a.textContent = n;
	let o = e.ownerDocument.createElement("div");
	o.setAttribute("style", "font-size:12px;opacity:0.8"), o.textContent = "Please report this text at https://github.com/Babel-Innovations/ha-lucarne/issues/101", r.appendChild(i), r.appendChild(a), r.appendChild(o), e.appendChild(r);
}
function i(t, n, i = e) {
	let a = [];
	for (let e of i) {
		if (n.get(e)) continue;
		let i = class extends HTMLElement {
			setConfig() {}
			getCardSize() {
				return 3;
			}
			connectedCallback() {
				this.shadowRoot || r(this.attachShadow({ mode: "open" }), e, t);
			}
		};
		try {
			n.define(e, i), a.push(e);
		} catch {}
	}
	return a;
}
function a(e, t, n) {
	if (n > 25) return t;
	let r;
	try {
		r = e.querySelectorAll("*");
	} catch {
		return t;
	}
	for (let e of Array.from(r)) e.tagName.toLowerCase() === "hui-error-card" && t.push(e), e.shadowRoot && a(e.shadowRoot, t, n + 1);
	return t;
}
function o(e) {
	let t = e._config ?? e.config;
	return (t == null ? void 0 : t.error) ?? (t == null ? void 0 : t.message) ?? e.textContent ?? "";
}
function s(e) {
	return e.indexOf("Custom element") !== -1 && e.indexOf("exist") !== -1;
}
function c(t, n, r = e) {
	let i = 0;
	for (let e of a(t, [], 0)) {
		let t = o(e);
		s(t) && r.some((e) => t.includes(e) && n.get(e)) && (e.dispatchEvent(new CustomEvent("ll-rebuild", {
			bubbles: !0,
			composed: !0
		})), i += 1);
	}
	return i;
}
var l = "home-assistant";
function u(e, t = {}) {
	let n = t.now ?? (() => Date.now()), r = t.timeoutMs ?? 2e4, i = t.pollMs ?? 50;
	return new Promise((t) => {
		try {
			let a = e.customElements;
			if (a != null && a.get(l)) {
				t("already-swapped");
				return;
			}
			let o = n();
			e.setTimeout(() => t("timeout"), r);
			let s = () => {
				try {
					let c = e.customElements;
					if (c !== a || c != null && c.get(l)) {
						t(c === a ? "already-swapped" : "swapped");
						return;
					}
					if (n() - o >= r) {
						t("timeout");
						return;
					}
					e.setTimeout(s, i);
				} catch {
					t("error");
				}
			};
			e.setTimeout(s, i);
		} catch {
			t("error");
		}
	});
}
function d(t, n) {
	try {
		t.healed = (t.healed ?? 0) + c(n.document, n.customElements);
	} catch {}
	t.registered = function(t) {
		try {
			return e.filter((e) => t.customElements.get(e));
		} catch {
			return [];
		}
	}(n);
}
// src/loader.ts
var f = function(e, t = "./ha-lucarne.js") {
	let n = e.split("?")[1];
	return n ? `${t}?${n}` : t;
}(import.meta.url);
// @vite-ignore: the specifier carries the ?v=<version>.<digest> cache-buster and
(async function(e) {
	let { importBundle: r, win: a } = e, o = e.now ?? (() => Date.now()), s = {
		stage: "loading",
		startedAt: 0,
		marks: []
	};
	try {
		var c;
		s.startedAt = o();
		let e = a;
		s.marks = ((c = e.__lucarneBoot) == null ? void 0 : c.marks) ?? [], e.__lucarneBoot = s;
	} catch {}
	try {
		s.stage = "waiting-for-registry", s.registryWait = await u(a, { now: e.now });
	} catch {
		s.registryWait = "error";
	}
	try {
		s.registryWaitedMs = o() - s.startedAt;
	} catch {}
	try {
		s.stage = "importing", await r(), s.stage = "loaded";
	} catch (e) {
		s.stage = "failed", s.error = n(e);
		try {
			s.fallbacks = i(s.error, a.customElements);
		} catch {}
	}
	try {
		s.finishedAt = o();
	} catch {}
	return function(e, n) {
		d(e, n);
		try {
			for (let r of t) n.setTimeout(() => d(e, n), r);
		} catch {}
	}(s, a), s;
})({
	importBundle: () => import(
		/* @vite-ignore */
		f
),
	win: window
});
