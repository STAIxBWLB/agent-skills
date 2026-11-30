// askill console panels (acon api 1). Runs under the shell's strict CSP and renders data as text through host.ui only.
export default (host) => {
  const { ui } = host;
  const { h } = ui;
  const root = h("div", { class: "askill" });
  host.mount.append(root);
  let panel = "overview";
  let params = {};

  const tone = (level) => (level === "fail" ? "err" : level === "warn" ? "warn" : "ok");
  const count = (obj) => Object.entries(obj ?? {}).map(([label, value]) => ({ label, value: Number(value) || 0 }));

  /** Two-step write: the shell confirms needsConfirm and shows the result toast; refused rows stay on the panel. */
  let outcome = null;
  const run = async (input) => {
    const result = await host.action(input);
    const refused = (result?.refused ?? []).map((r) => `${r.host}: ${r.name} refused: ${r.reason ?? r.code ?? "unknown"}${r.next ? ` · next: ${r.next}` : ""}`);
    outcome = result && (result.ok || result.error) ? { ok: !!result.ok, text: result.ok ? result.message : result.error, refused } : null;
    if (panel === "sync") render(last);
  };

  let catalogShell = null;
  const catalogResults = (s) => {
    const q = String(params.q ?? "").toLowerCase();
    const skills = (s.skills ?? []).filter((k) => !q || `${k.name} ${k.description} ${(k.tags ?? []).join(" ")}`.toLowerCase().includes(q));
    return [
      ...(s.errors ?? []).map((e) => ui.notice(`source ${e.source}: ${e.message}`, "err")),
      ui.table({
        caption: `${skills.length} skills`,
        columns: [
          { key: "name", label: "Skill" }, { key: "source", label: "Source" }, { key: "tier", label: "Tier" }, { key: "tags", label: "Tags" },
          { key: "hosts", label: "Hosts" }, { key: "state", label: "State" }, { key: "description", label: "Description" },
        ],
        rows: skills.map((k) => ({
          name: k.name, source: k.source, tier: k.tier, tags: (k.tags ?? []).join(", ") || "-", hosts: k.hosts.join(", ") || "-",
          state: k.installable ? "installable" : (k.reason ?? "blocked"), description: k.description,
        })),
      }),
    ];
  };

  const views = {
    overview(s) {
      const checks = s.checks ?? [];
      const order = { fail: 0, warn: 1, ok: 2 };
      return [
        h("p", { class: "askill-sub", text: `${s.skills ?? 0} skills · ${s.tool ?? "askill"} ${s.version ?? ""}` }),
        ui.bars({ items: count(s.bySource), caption: "Skills by source" }),
        ui.bars({ items: count(s.byHost), caption: "Linked skills by host" }),
        h("section", { class: "card askill-card" },
          h("h3", { text: "Checks" }),
          ui.rows([...checks].sort((a, b) => order[a.level] - order[b.level]), (c) => ui.row({
            title: c.message, sub: c.next ? `${c.id} · next: ${c.next}` : c.id, chip: { text: c.level, tone: tone(c.level) },
          })) ?? ui.empty("No checks ran")),
      ];
    },
    catalog(s) {
      // The search input stays mounted across keystrokes and polls; only the results are replaced.
      if (!catalogShell) {
        const search = h("input", { type: "search", name: "q", class: "askill-input", placeholder: "Filter skills", "aria-label": "Filter skills", value: params.q ?? "",
          oninput: () => { params = { ...params, q: search.value }; catalogShell.results.replaceChildren(...catalogResults(last)); } });
        catalogShell = { bar: h("label", { class: "askill-bar" }, h("span", { text: "Filter" }), search), results: h("div", { class: "askill-results" }) };
      }
      catalogShell.results.replaceChildren(...catalogResults(s));
      return [catalogShell.bar, catalogShell.results];
    },
    sources(s) {
      const dirty = new Map((s.dirty ?? []).map((d) => [d.id, d]));
      return [
        ui.rows(s.sources ?? [], (src) => {
          const d = dirty.get(src.id);
          if (d?.error) return ui.row({ title: src.id, sub: `${src.tier} · ${src.path} · ${d.error} · next: askill source dirty --json`, chip: { text: "error", tone: "err" } });
          const state = !d || !d.git ? { text: "not git", tone: "neutral" } : d.dirty ? { text: `${d.changes.length} uncommitted`, tone: "warn" } : { text: "clean", tone: "ok" };
          return ui.row({ title: src.id, sub: `${src.tier} · ${src.path}`, chip: state });
        }) ?? ui.empty("No sources registered", "Core skills come from the package. Add a checkout with askill source add <id> <path> --apply."),
      ];
    },
    sync(s) {
      const select = h("select", { name: "host", class: "askill-input", "aria-label": "Host",
        onchange: () => host.navigate(host.tool, "sync", { host: select.value }) },
        ...(s.hosts ?? []).map((name) => { const o = h("option", { value: name, text: name }); if (name === s.host) o.selected = true; return o; }));
      const rows = s.rows ?? [];
      const pending = rows.filter((r) => r.change !== "unchanged" && r.change !== "refused").length;
      return [
        h("label", { class: "askill-bar" }, h("span", { text: "Host" }), select),
        outcome && ui.notice(outcome.text ?? "", outcome.ok && !outcome.refused.length ? "ok" : outcome.ok ? "warn" : "err"),
        ...(outcome?.refused ?? []).map((text) => ui.notice(text, "warn")),
        h("div", { class: "askill-bar" },
          ui.button(`Link ${pending} skill${pending === 1 ? "" : "s"}`, () => run({ action: "sync.apply", host: s.host }), { tone: "primary", disabled: pending === 0 }),
          ui.button("Unlink askill skills", () => run({ action: "sync.undo", host: s.host }), { tone: "danger" })),
        ui.table({
          caption: "Preview: nothing is written until you confirm",
          columns: [{ key: "host", label: "Host" }, { key: "name", label: "Skill" }, { key: "change", label: "Change" }, { key: "detail", label: "Detail" }],
          rows: rows.map((r) => ({ host: r.host, name: r.name, change: r.change, detail: r.reason ?? r.code ?? r.root })),
        }),
      ];
    },
  };

  let last = {};
  const render = (s) => {
    last = s;
    const body = (s.error ? [ui.notice(s.error, "err")] : views[panel]?.(s) ?? [ui.empty("Unknown panel")]).filter(Boolean);
    // Leave mounted nodes in place so a focused input keeps focus and IME composition.
    if (body.length !== root.children.length || body.some((node, i) => node !== root.children[i])) root.replaceChildren(...body);
  };
  host.onSnapshot(render);
  return {
    show(id, p = {}) {
      panel = id;
      params = p;
      catalogShell = null;
      outcome = null;
      root.replaceChildren();
    },
    hide() {},
    destroy() { root.remove(); },
  };
};
