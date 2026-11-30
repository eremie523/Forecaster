import { Loader2, Lock } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

import { Card, ErrorBanner, LoadingBlock, Notice, PageHeader, useToast } from "../components/ui";
import { errorMessage, fetchSettings, refreshRecs, tokenClaims, updateSettings } from "../lib/api";
import { useAsync } from "../lib/useAsync";

export default function SettingsPage() {
  const toast = useToast();
  const settings = useAsync(fetchSettings, []);
  const isOwner = tokenClaims()?.role === "owner";
  const [form, setForm] = useState({ service_level: 95, review_period_days: 7, default_lead_time_days: 14, lead_time_cv: 25 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const s = settings.data;
    if (s) {
      setForm({
        service_level: Math.round(s.service_level * 1000) / 10,
        review_period_days: s.review_period_days,
        default_lead_time_days: s.default_lead_time_days,
        lead_time_cv: Math.round(s.lead_time_cv * 100),
      });
    }
  }, [settings.data]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await updateSettings({
        service_level: form.service_level / 100,
        review_period_days: form.review_period_days,
        default_lead_time_days: form.default_lead_time_days,
        lead_time_cv: form.lead_time_cv / 100,
      });
      try {
        const s = await refreshRecs();
        toast(`Settings saved. Reorder list recalculated (${s.recommendations} lines).`);
      } catch {
        toast("Settings saved. They apply from the next forecast.");
      }
      void settings.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  if (settings.loading) return <LoadingBlock />;
  if (settings.error) return <ErrorBanner message={settings.error} onRetry={settings.reload} />;

  const field = (key: keyof typeof form, label: string, help: string, props: { min: number; max: number; step: number; suffix: string }) => (
    <div>
      <label className="label" htmlFor={key}>{label}</label>
      <div className="relative">
        <input
          id={key}
          type="number"
          className="input num pr-16"
          disabled={!isOwner}
          value={form[key]}
          min={props.min}
          max={props.max}
          step={props.step}
          onChange={(e) => setForm((f) => ({ ...f, [key]: Number(e.target.value) }))}
          required
        />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-slate-400">{props.suffix}</span>
      </div>
      <p className="mt-1.5 text-xs text-slate-500">{help}</p>
    </div>
  );

  return (
    <>
      <PageHeader title="Settings" description={settings.data?.name} />
      <form onSubmit={save} className="max-w-3xl">
        <Card
          title="Replenishment policy"
          subtitle="How cautious the reorder list should be. Changes recalculate the list immediately."
          actions={!isOwner && <span className="inline-flex items-center gap-1 text-xs text-slate-500"><Lock className="h-3.5 w-3.5" /> Owner only</span>}
        >
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
            {field("service_level", "Service level", "How often you want to have stock when a customer asks. Higher means more safety stock.", { min: 50, max: 99.9, step: 0.1, suffix: "%" })}
            {field("review_period_days", "Review period", "How often you place orders. Each order must last until the next one arrives.", { min: 1, max: 90, step: 1, suffix: "days" })}
            {field("default_lead_time_days", "Default lead time", "Used for products whose supplier has no lead time set.", { min: 0, max: 365, step: 1, suffix: "days" })}
            {field("lead_time_cv", "Lead-time variability", "How much delivery times vary, as a share of the lead time. 25% means a 20-day lead time often lands 15–25 days.", { min: 0, max: 200, step: 1, suffix: "%" })}
          </div>
          {error && <div className="mt-5"><ErrorBanner message={error} /></div>}
          {isOwner && (
            <div className="mt-6 flex justify-end">
              <button type="submit" className="btn-primary" disabled={saving}>
                {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save changes
              </button>
            </div>
          )}
        </Card>
        <div className="mt-4">
          <Notice>Going from 95% to 99% service level adds about 40% more safety stock; from 99% to 99.9% another 33%. The last few percent are the most expensive.</Notice>
        </div>
      </form>
    </>
  );
}
