"use client";

import type { AletKind, AletOverview } from "@/lib/public-alet-staff-api";

/** The kinds that are records with fixed fields rather than written articles. */
export type RecordKind = Exclude<AletKind, "GUIDE" | "CLAIM">;
export const isRecord = (kind: AletKind): kind is RecordKind => kind !== "GUIDE" && kind !== "CLAIM";
export type Fields = Record<string, string>;

type Option = [string, string];
interface FieldDef {
  id: string;
  label: string;
  type?: "datetime-local" | "area";
  options?: Option[];
  optional?: boolean;
}

const words = (code: string) => code.charAt(0) + code.slice(1).toLowerCase().replaceAll("_", " ");
const list = (...codes: string[]): Option[] => codes.map((c) => [c, words(c)]);

/** Which fields each kind asks for. The API decides whether they are valid. */
export function fieldsFor(kind: RecordKind, topic: string, data: AletOverview): FieldDef[] {
  switch (kind) {
    case "PLAN":
      return [
        { id: "market", label: "Market (two letters, such as US)" },
        { id: "currency", label: "Currency (three letters, such as USD)" },
        { id: "interval", label: "Billing period", options: [["MONTH", "Monthly"], ["YEAR", "Yearly"]] },
        { id: "unit", label: "Price is for", options: [["USER", "Each user"], ["MAILBOX", "Each mailbox"], ["ORGANIZATION", "The whole organization"]] },
        { id: "amount", label: "Price, such as 12.50 (blank shows “Contact sales”)", optional: true },
        { id: "taxNote", label: "Tax note (needed with a price)", optional: true },
        { id: "effectiveAt", label: "In effect from", type: "datetime-local" },
        { id: "features", label: "Features, one per line: name | included, conditional, excluded or unavailable | note", type: "area", optional: true },
        { id: "terms", label: "Terms, one per line: trial, renewal, minimum, discount (needed for a price of zero)", type: "area", optional: true },
      ];
    case "CAPABILITY":
      return [
        { id: "provider", label: "Provider", options: data.providers.map((p) => [p.id, p.label]) },
        { id: "state", label: "What is true in production", options: [["AVAILABLE", "Available"], ["LIMITED", "Available, with limits"], ["NOT_SUPPORTED", "Not supported"]] },
        { id: "caveats", label: "Limits, one per line", type: "area", optional: true },
      ];
    case "NOTICE":
      return [
        { id: "state", label: "Stage", options: topic === "information" ? list("CURRENT", "ENDED") : topic === "maintenance" ? list("PLANNED", "IN_PROGRESS", "COMPLETED", "CANCELLED") : list("INVESTIGATING", "IDENTIFIED", "MONITORING", "RESOLVED") },
        { id: "components", label: `Parts affected, separated by commas (${data.components.map((c) => c.id).join(", ")})` },
        { id: "region", label: "Where it applies, in approved words (blank says nothing about region)", optional: true },
        { id: "update", label: "Update for visitors: what they may notice, and what is known", type: "area" },
        { id: "startsAt", label: "Started, or starts", type: "datetime-local" },
        { id: "endsAt", label: "Ended, or ends (needed for maintenance)", type: "datetime-local", optional: true },
        { id: "estimatedAt", label: "Recovery estimate, only if approved for publication", type: "datetime-local", optional: true },
        { id: "nextUpdateAt", label: "Next update expected, only if the team will keep to it", type: "datetime-local", optional: true },
      ];
    case "HEALTH":
      return data.components.map((c) => ({
        id: c.id,
        label: c.label,
        options: [["", "Not confirmed"], ...list("OPERATIONAL", "DEGRADED", "PARTIAL_OUTAGE", "MAJOR_OUTAGE", "MAINTENANCE", "NOT_OFFERED")] as Option[],
        optional: true,
      }));
  }
}

const split = (text = "", by: string | RegExp = "\n") => text.split(by).map((x) => x.trim()).filter(Boolean);
const instant = (local?: string) => (local ? new Date(local).toISOString() : null);
/** For a datetime-local field, which works in the reader's own time zone. */
export function localTime(iso: string): string {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function toBody(kind: RecordKind, f: Fields): Record<string, unknown> {
  switch (kind) {
    case "PLAN":
      return {
        market: f.market, currency: f.currency, interval: f.interval, unit: f.unit,
        amount: f.amount?.trim() || null, taxNote: f.taxNote?.trim() || null, effectiveAt: instant(f.effectiveAt), terms: split(f.terms),
        features: split(f.features).map((line) => {
          const [name = "", state = "", note = ""] = line.split("|").map((x) => x.trim());
          return { name, state: state.toUpperCase(), note: note || null };
        }),
      };
    case "CAPABILITY":
      return { provider: f.provider, state: f.state, caveats: split(f.caveats) };
    case "NOTICE":
      return { state: f.state, components: split(f.components, ","), region: f.region?.trim() || null, update: f.update?.replace(/\s+/g, " ").trim(), startsAt: instant(f.startsAt), endsAt: instant(f.endsAt), estimatedAt: instant(f.estimatedAt), nextUpdateAt: instant(f.nextUpdateAt) };
    case "HEALTH":
      return { components: Object.entries(f).filter(([, state]) => state).map(([id, state]) => ({ id, state })) };
  }
}

export function fromBody(kind: RecordKind, body: Record<string, unknown>): Fields {
  if (kind === "HEALTH") return Object.fromEntries((body.components as Array<{ id: string; state: string }>).map((c) => [c.id, c.state]));
  return Object.fromEntries(
    Object.entries(body).map(([key, value]) => {
      if (value === null) return [key, ""];
      if (key === "features") return [key, (value as Array<{ name: string; state: string; note: string | null }>).map((x) => [x.name, x.state.toLowerCase(), x.note].filter(Boolean).join(" | ")).join("\n")];
      if (Array.isArray(value)) return [key, value.join(key === "components" ? ", " : "\n")];
      return [key, /At$/.test(key) ? localTime(String(value)) : String(value)];
    })
  );
}

export function RecordFields({ kind, topic, data, value, onChange }: { kind: RecordKind; topic: string; data: AletOverview; value: Fields; onChange: (next: Fields) => void }) {
  return (
    <>
      {fieldsFor(kind, topic, data).map((f) => {
        const id = `alet-record-${f.id}`;
        const common = { id, value: value[f.id] ?? "", required: !f.optional, onChange: (e: { target: { value: string } }) => onChange({ ...value, [f.id]: e.target.value }) };
        return (
          <div className="field" key={f.id}>
            <label htmlFor={id}>{f.label}</label>
            {f.options ? (
              <select {...common}>
                {!f.optional && <option value="">Choose one</option>}
                {f.options.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
            ) : f.type === "area" ? <textarea {...common} /> : <input {...common} type={f.type ?? "text"} />}
          </div>
        );
      })}
    </>
  );
}

/** A record as it was saved, for the person checking it. */
export function RecordBody({ kind, topic, data, body }: { kind: RecordKind; topic: string; data: AletOverview; body: Record<string, unknown> }) {
  const values = fromBody(kind, body);
  return (
    <>
      {fieldsFor(kind, topic, data).map((f) => (
        <p key={f.id} style={{ whiteSpace: "pre-wrap" }}>
          <b>{f.label.replace(/ \(.*|, one per line.*|, separated by.*|, such as.*/, "")}:</b>{" "}
          {f.options?.find(([code]) => code === (values[f.id] ?? ""))?.[1] ?? (values[f.id] || "—")}
        </p>
      ))}
    </>
  );
}
