import type { ClinicalAddendum, PatientPortalRecords } from "./apiClient";

type Label = (key: string) => string;
type Point = { text: string; date: string; priority: number };
const published = ({ status }: { status: string }) => status === "finalized" || status === "amended";

export function historyView(records: PatientPortalRecords, label: Label) {
  const points: Point[] = [];
  const missing = label("missing");
  const active = { allergy: new Set<string>(), condition: new Set<string>() };
  const review = new Set<string>();
  const uncertain = new Set<string>();
  const history = [...new Map([...records.history_entries, ...records.surgeries]
    .filter(item => ["active", "resolved", "completed"].includes(item.clinical_status))
    .map(item => [item.id, item])).values()];
  const group = (category: string) => category === "allergy" ? "allergy" : "condition";
  const key = (title: string) => title.trim().toLowerCase();
  const resolved = new Set<string>();
  const dateOf = (date?: string | null) => date?.slice(0, 10) || "";
  function add(text: string, date: string, priority: number, changes: ClinicalAddendum[] = []) {
    const notes = changes.map(c => [label("correction"), dateOf(c.created_at), c.correction_text].filter(Boolean).join(" · "));
    points.push({ text: [text, date, ...notes].filter(Boolean).join(" — "), date,
      priority: notes.length ? 0 : priority });
  }

  // An amendment can change the meaning of a title. Never resolve it by guessing from prose.
  const states = new Map<string, Set<string>>();
  for (const h of history) {
    const id = h.category + ":" + key(h.title);
    const values = states.get(id) ?? new Set<string>();
    values.add(h.clinical_status);
    if (h.addenda?.length) values.add("corrected");
    states.set(id, values);
  }
  for (const h of history) {
    const ambiguous = (states.get(h.category + ":" + key(h.title))?.size ?? 0) > 1;
    const isActive = h.clinical_status === "active";
    if (ambiguous) {
      review.add(h.title);
      if (h.category !== "surgery") uncertain.add(group(h.category));
    } else if (isActive && h.category !== "surgery") active[group(h.category)].add(h.title);
    else if (h.clinical_status === "resolved") resolved.add(h.title);
    const status = label(h.clinical_status);
    add([label(h.category), h.title, ambiguous ? label("recorded") + " " + status : status].join(" · "),
      h.recorded_date, ambiguous || (isActive && h.category === "allergy") ? 0 : isActive ? 1 : 2, h.addenda);
  }

  // Some responses have only the structured rollup. Detailed rows take precedence.
  for (const kind of ["allergy", "condition"] as const) {
    const titles = kind === "allergy" ? records.summary.active_allergies : records.summary.ongoing_conditions;
    for (const title of new Set(titles)) {
      if (history.some(h => h.category !== "surgery" && group(h.category) === kind && key(h.title) === key(title))) continue;
      active[kind].add(title);
      add(label(kind === "allergy" ? "allergies" : "ongoing") + " · " + title, "", kind === "allergy" ? 0 : 1);
    }
  }
  if (!history.some(h => h.category === "surgery")) {
    for (const title of records.summary.recent_surgeries) add(label("surgery") + " · " + title, "", 2);
  }

  const visits = records.encounters.filter(published).map(e => ({
    date: e.encounter_date, complaint: e.chief_complaint, status: e.status, changes: e.addenda,
  }));
  for (const e of records.summary.recent_encounter_headlines.filter(published)) {
    if (!records.encounters.some(row => row.id === e.encounter_id)) {
      visits.push({ date: e.encounter_date, complaint: e.chief_complaint, status: e.status, changes: [] });
    }
  }
  visits.sort((a, b) => b.date.localeCompare(a.date));
  for (const v of visits) {
    add([label("visit"), label(v.status), v.complaint || missing].join(" · "), v.date, 2, v.changes);
  }
  const prescriptions = records.prescriptions.filter(published);
  for (const p of prescriptions) {
    add([label("rx"), label(p.status), p.items.map(i => i.medicine_name).join(", ") || missing].join(" · "),
      dateOf(p.finalized_at ?? p.created_at), 2, p.addenda);
  }
  for (const report of records.reports ?? []) {
    if (report.upload_status === "verified") add(label("report") + " · " + report.title, dateOf(report.verified_at), 2);
  }
  points.sort((a, b) => a.priority - b.priority || b.date.localeCompare(a.date));
  const list = (items: Set<string>, max = 3) => {
    const visible = [...items].slice(0, max).join(", ");
    return items.size > max ? visible + " (+" + (items.size - max) + ")" : visible;
  };
  function activeList(kind: keyof typeof active) {
    const values = list(active[kind], kind === "allergy" ? Infinity : 3);
    if (uncertain.has(kind)) return [values, label("seeCorrections")].filter(Boolean).join(" · ");
    return values || missing;
  }
  return {
    points: points.slice(0, 10).map(p => p.text),
    more: points.length > 10,
    lines: [
      label("allergies") + " — " + activeList("allergy"),
      label("ongoing") + " — " + activeList("condition") +
        (resolved.size ? " · " + label("resolved") + " — " + list(resolved) : ""),
      [review.size ? label("review") + " — " + list(review) : "",
        label("latest") + " — " + (visits[0]?.date || missing),
        label("rxCount") + " — " + (prescriptions.length || missing),
      ].filter(Boolean).join(" · "),
    ],
  };
}
