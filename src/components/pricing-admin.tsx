import { useState } from "react";
import { toast } from "sonner";
import { Button, Field, inputClass } from "@/components/ui";
import { naira } from "@/lib/money";
import { useStore } from "@/lib/store";

export function PricingAdmin() {
  const settings = useStore((s) => s.settings);
  const saveSettings = useStore((s) => s.saveSettings);
  const [numbers, setNumbers] = useState(settings.numberProfit ?? 1500);
  const [rent, setRent] = useState(settings.rentProfit ?? 1500);
  const [logs, setLogs] = useState(settings.logsProfit ?? 2000);
  const [airtime, setAirtime] = useState(settings.airtimeProfit ?? 300);
  const [data, setData] = useState(settings.dataProfit ?? 300);
  const [general, setGeneral] = useState(settings.generalProfit ?? 1500);
  const [busy, setBusy] = useState(false);

  const save = async (patch: { generalProfit?: number; airtimeProfit?: number; dataProfit?: number; numberProfit?: number; logsProfit?: number; rentProfit?: number }, label: string) => {
    setBusy(true);
    const err = await saveSettings(patch);
    setBusy(false);
    if (err) toast.error(err);
    else toast.success(`${label} saved`);
  };

  return (
    <section className="rounded-card border border-line bg-card p-4 shadow-card">
      <h2 className="font-extrabold">Product pricing settings</h2>
      <p className="mt-1 text-sm text-muted">Each profit is added once per successful order, after the provider cost is converted to naira. The backend chooses the profit from the product category. A past order keeps the price the customer paid.</p>
      <div className="mt-4 grid gap-4">
        <div>
          <Field label="Regular Number Services (₦)" hint="FiveSim Server 1, Server 2, Server 3, GetaText and USA numbers. Once per order, not once per unit.">
            <input className={inputClass} inputMode="numeric" value={numbers} onChange={(e) => setNumbers(Number(e.target.value))} />
          </Field>
          <Button className="mt-2" tone="soft" busy={busy} onClick={() => void save({ numberProfit: numbers }, "Regular Number Services profit")}>Save number profit</Button>
        </div>
        <div>
          <Field label="Rent Number (₦)" hint="Added once per successful rental, on top of the Rent Number dollar conversion. Not used for Server 1, 2 or 3.">
            <input className={inputClass} inputMode="numeric" value={rent} onChange={(e) => setRent(Number(e.target.value))} />
          </Field>
          <Button className="mt-2" tone="soft" busy={busy} onClick={() => void save({ rentProfit: rent }, "Rent Number profit")}>Save rent profit</Button>
        </div>
        <div>
          <Field label="Logs and VPN Marketplace (₦)" hint="Logs and VPN products, including AccsZone and RakibSocials. Once per successful order, not once per quantity.">
            <input className={inputClass} inputMode="numeric" value={logs} onChange={(e) => setLogs(Number(e.target.value))} />
          </Field>
          <Button className="mt-2" tone="soft" busy={busy} onClick={() => void save({ logsProfit: logs }, "Logs and VPN profit")}>Save logs profit</Button>
        </div>
        <div>
          <Field label="Airtime (₦)" hint="Added to the airtime amount. Changing this does not change data or numbers.">
            <input className={inputClass} inputMode="numeric" value={airtime} onChange={(e) => setAirtime(Number(e.target.value))} />
          </Field>
          <Button className="mt-2" tone="soft" busy={busy} onClick={() => void save({ airtimeProfit: airtime }, "Airtime profit")}>Save airtime profit</Button>
        </div>
        <div>
          <Field label="Data (₦)" hint="Added to the data plan cost. Changing this does not change airtime or numbers.">
            <input className={inputClass} inputMode="numeric" value={data} onChange={(e) => setData(Number(e.target.value))} />
          </Field>
          <Button className="mt-2" tone="soft" busy={busy} onClick={() => void save({ dataProfit: data }, "Data profit")}>Save data profit</Button>
        </div>
        <div>
          <Field label="Other categories (₦)" hint="SMM and anything that is not a number, rental, log, VPN, airtime or data purchase. Existing general profit.">
            <input className={inputClass} inputMode="numeric" value={general} onChange={(e) => setGeneral(Number(e.target.value))} />
          </Field>
          <Button className="mt-2" tone="soft" busy={busy} onClick={() => void save({ generalProfit: general }, "Other category profit")}>Save other profit</Button>
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">Defaults are {naira(1500)} for regular numbers, {naira(1500)} for Rent Number, {naira(2000)} for Logs and VPN, {naira(1500)} for other categories, {naira(300)} airtime and {naira(300)} data.</p>
    </section>
  );
}