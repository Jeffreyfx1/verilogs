import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, Field, inputClass } from "@/components/ui";
import { ACCSZONE_MAP, ACCSZONE_PAGE, logoSlot } from "@/lib/logs-map";
import { naira } from "@/lib/money";
import { logProviders, previewLogProvider, rakibPurchaseReport, recoverRakibPurchases, refreshLogos, removeLogProvider, runLogImport, saveLogProvider, saveProductLogo, testLogProvider } from "@/lib/shop-fns";

type ProviderRow = {
  id: string;
  name: string;
  baseUrl: string;
  hasKey: boolean;
  productsPath: string;
  method: string;
  authMethod: string;
  apiKeyHeader: string;
  extraHeaders: string;
  queryJson: string;
  bodyJson: string;
  paginationJson: string;
  fieldMap: string;
  enabled: boolean;
  currency: "NGN" | "USD";
  usdRate: number;
  lastStatus: string;
  lastError: string;
  lastImported: number;
  lastPage: number;
  lastUpdated?: string;
};

type RakibAttempt = {
  status: string;
  providerOrderId: string;
  orderId: string;
  at: string;
  http: string;
  note: string;
  held?: boolean;
};

type RakibReport = {
  id: string;
  catalogueStatus: string;
  catalogueError: string;
  lastImported: number;
  lastCatalogueAt: string;
  connected: boolean;
  hasKey: boolean;
  lastSuccess: RakibAttempt | null;
  lastFailed: RakibAttempt | null;
  attempts: RakibAttempt[];
};

const blank = {
  id: "",
  name: "",
  baseUrl: "https://accszone.com/api/v1",
  apiKey: "",
  productsPath: "/listings",
  method: "GET",
  authMethod: "header",
  apiKeyHeader: "X-API-Key",
  extraHeaders: "{}",
  queryJson: JSON.stringify({ include: "description" }),
  bodyJson: "{}",
  paginationJson: JSON.stringify(ACCSZONE_PAGE),
  fieldMap: JSON.stringify(ACCSZONE_MAP, null, 2),
  enabled: true,
  currency: "USD" as "NGN" | "USD",
  usdRate: 0,
};

export function LogsApiAdmin() {
  const [rows, setRows] = useState<ProviderRow[]>([]);
  const [form, setForm] = useState(blank);
  const [preview, setPreview] = useState<Array<{ name: string; description: string; imageUrl: string; category: string; subcategory: string; price: number }>>([]);
  const [busy, setBusy] = useState("");
  const [gaps, setGaps] = useState<Record<string, { missing: number; categories: string[] }>>({});
  const [logoId, setLogoId] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [rakib, setRakib] = useState<RakibReport[]>([]);

  const load = () => {
    logProviders().then((list) => setRows(list as ProviderRow[])).catch(() => toast.error("Could not load log providers."));
    rakibPurchaseReport().then((list) => setRakib(list as RakibReport[])).catch(() => setRakib([]));
  };
  useEffect(() => { load(); }, []);

  const set = (key: keyof typeof form, value: string | boolean | number) => setForm((prev) => ({ ...prev, [key]: value }));

  const save = async () => {
    setBusy("save");
    try {
      const res = await saveLogProvider({ data: form });
      if (res.error) toast.error(res.error);
      else {
        toast.success("Logs provider saved");
        setForm(blank);
        load();
      }
    } catch {
      toast.error("Could not save that provider.");
    } finally {
      setBusy("");
    }
  };

  const act = async (id: string, kind: "test" | "preview" | "import" | "resume" | "delete" | "logos") => {
    setBusy(id + kind);
    try {
      if (kind === "delete") {
        const res = await removeLogProvider({ data: { id } });
        if (res.error) toast.error(res.error);
        else toast.success(`Provider removed. ${res.removed} active products cleared. Orders were kept.`);
      } else if (kind === "test") {
        const res = await testLogProvider({ data: { id } });
        if (!res.ok) toast.error(res.error || "Connection failed");
        else toast.success(res.detail || `Connection ok. ${res.count} products on the first page. Nothing was imported.`);
      } else if (kind === "preview") {
        const res = await previewLogProvider({ data: { id } });
        if (res.error) toast.error(res.error);
        else {
          setPreview(res.rows);
          toast.success(res.rows.length ? "Preview ready" : "The provider returned no products.");
        }
      } else if (kind === "logos") {
        const res = await refreshLogos({ data: { id } });
        setGaps((prev) => ({ ...prev, [id]: { missing: res.missing, categories: res.categories } }));
        if (res.error) toast.error(res.error);
        else toast.success(res.updated ? `Updated ${res.updated} logos. Prices and names were not changed.` : "No new logos were returned. Existing products were left as they are.");
      } else {
        const res = await runLogImport({ data: { id, resume: kind === "resume" } });
        if (res.error) toast.error(res.error);
        else {
          const counts = "vpn" in res && typeof res.vpn === "number"
            ? ` VPN ${res.vpn}, TextPlus ${res.textplus}, skipped ${res.skipped}, failed ${res.failed}. Logos found ${res.logos}, missing ${res.missingLogos}.`
            : "";
          toast.success(`${res.imported} products are in Logs / VPN.${counts}`);
        }
      }
      load();
    } catch {
      toast.error("That request did not finish.");
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="rounded-card border border-line bg-card p-4 shadow-card">
      <h2 className="font-extrabold">Logs API providers</h2>
      <p className="mt-1 text-sm text-muted">Every product imported here is filed in Logs / VPN only. Add more than one provider. Keys stay on the server. RakibSocials imports VPN and TextPlus only, and does not change AccsZone.</p>
      <div className="mt-3 grid gap-3">
        {rows.map((row) => (
          <article key={row.id} className="rounded-xl border border-line p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-bold">{row.name} {row.enabled ? "" : "· disabled"}</p>
                <p className="text-xs text-muted">{row.method} {row.baseUrl}{row.productsPath} · {row.hasKey ? "key saved" : "no key"} · {row.lastImported} imported{row.lastUpdated ? ` · catalogue ${row.lastUpdated}` : ""}</p>
                {row.lastError ? <p className="text-xs text-danger">{row.lastError}</p> : null}
                {row.baseUrl.includes("rakibsocials.com") ? <p className="text-xs text-muted">VPN and TextPlus only. Purchases use one POST to the documented buy path. The key is not shown.</p> : null}
                {row.baseUrl.includes("rakibsocials.com") ? <RakibMonitor report={rakib.find((item) => item.id === row.id)} onRestore={load} /> : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button tone="soft" busy={busy === row.id + "test"} onClick={() => void act(row.id, "test")}>Test connection</Button>
                <Button tone="soft" busy={busy === row.id + "preview"} onClick={() => void act(row.id, "preview")}>Preview</Button>
                <Button tone="soft" busy={busy === row.id + "logos"} onClick={() => void act(row.id, "logos")}>Refresh logos</Button>
                <Button busy={busy === row.id + "import"} onClick={() => void act(row.id, "import")}>Import</Button>
                <Button tone="soft" busy={busy === row.id + "resume"} onClick={() => void act(row.id, "resume")}>Resume</Button>
                <Button tone="soft" onClick={() => setForm({ ...blank, ...row, apiKey: "", fieldMap: row.fieldMap, paginationJson: row.paginationJson })}>Edit</Button>
                <Button tone="soft" onClick={() => void saveLogProvider({ data: { ...row, apiKey: "", enabled: !row.enabled } }).then(() => load())}>{row.enabled ? "Disable" : "Enable"}</Button>
                <Button tone="soft" busy={busy === row.id + "delete"} onClick={() => void act(row.id, "delete")}>Delete</Button>
              </div>
            </div>
            {gaps[row.id] ? (
              <p className="mt-2 text-xs text-muted">
                {gaps[row.id].missing} products still have no API logo.
                {gaps[row.id].categories.length ? ` Categories: ${gaps[row.id].categories.join(", ")}.` : ""}
              </p>
            ) : null}
          </article>
        ))}
      </div>
      {preview.length ? <LogsPreview rows={preview} /> : null}
      <div className="mt-4 grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <Field label="Manual logo override" hint="Product id. This changes only the logo."><input className={inputClass} value={logoId} onChange={(e) => setLogoId(e.target.value)} placeholder="Product id" /></Field>
        <Field label="HTTPS logo URL"><input className={inputClass} value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} placeholder="https://" /></Field>
        <Button tone="soft" onClick={() => {
          const id = logoId.trim();
          const imageUrl = logoSlot(logoUrl);
          if (!id || !imageUrl) {
            toast.error("Enter a product and an https logo URL from the provider.");
            return;
          }
          void saveProductLogo({ data: { id, imageUrl } }).then((res) => res.error ? toast.error(res.error) : toast.success("Logo saved. The product itself was not changed.")).catch(() => toast.error("Could not save that logo."));
        }}>Save logo</Button>
      </div>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <Field label="Provider name"><input className={inputClass} value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="AccsZone" /></Field>
        <Field label="API base URL"><input className={inputClass} value={form.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} /></Field>
        <Field label="API key" hint="Leave blank when editing to keep the saved key."><input className={inputClass} value={form.apiKey} onChange={(e) => set("apiKey", e.target.value)} /></Field>
        <Field label="Products endpoint"><input className={inputClass} value={form.productsPath} onChange={(e) => set("productsPath", e.target.value)} /></Field>
        <Field label="HTTP method">
          <select className={inputClass} value={form.method} onChange={(e) => set("method", e.target.value)}><option>GET</option><option>POST</option></select>
        </Field>
        <Field label="Authentication">
          <select className={inputClass} value={form.authMethod} onChange={(e) => set("authMethod", e.target.value)}>
            <option value="header">Header</option>
            <option value="bearer">Bearer</option>
            <option value="query">Query</option>
            <option value="none">None</option>
          </select>
        </Field>
        <Field label="API key header or query name"><input className={inputClass} value={form.apiKeyHeader} onChange={(e) => set("apiKeyHeader", e.target.value)} /></Field>
        <Field label="Currency">
          <select className={inputClass} value={form.currency} onChange={(e) => set("currency", e.target.value)}><option value="USD">USD</option><option value="NGN">NGN</option></select>
        </Field>
        <Field label="Naira per 1 USD"><input className={inputClass} inputMode="decimal" value={form.usdRate} onChange={(e) => set("usdRate", Number(e.target.value))} /></Field>
        <Field label="Extra headers JSON"><textarea className={inputClass} rows={3} value={form.extraHeaders} onChange={(e) => set("extraHeaders", e.target.value)} /></Field>
        <Field label="Query JSON"><textarea className={inputClass} rows={3} value={form.queryJson} onChange={(e) => set("queryJson", e.target.value)} /></Field>
        <Field label="Body JSON"><textarea className={inputClass} rows={3} value={form.bodyJson} onChange={(e) => set("bodyJson", e.target.value)} /></Field>
        <Field label="Pagination JSON"><textarea className={inputClass} rows={4} value={form.paginationJson} onChange={(e) => set("paginationJson", e.target.value)} /></Field>
        <Field label="Field map JSON" hint="Paths such as category.title. Password, cookie and token fields are ignored.">
          <textarea className={`${inputClass} md:col-span-2`} rows={8} value={form.fieldMap} onChange={(e) => set("fieldMap", e.target.value)} />
        </Field>
      </div>
      <p className="mt-2 text-xs text-muted">Selling price uses the Logs profit, currently added once per order. A ₦5,000 provider cost with ₦1,500 profit is {naira(6500)} after conversion.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button className="mt-3" busy={busy === "save"} onClick={() => void save()}>{form.id ? "Update provider" : "Add provider"}</Button>
        {rows.some((row) => row.baseUrl.includes("rakibsocials.com")) ? null : (
          <Button tone="soft" className="mt-3" onClick={() => setForm({
            ...blank,
            name: "RakibSocials",
            baseUrl: "https://rakibsocials.com/api/v1",
            productsPath: "/products",
            method: "GET",
            authMethod: "bearer",
            apiKeyHeader: "Authorization",
            queryJson: "{}",
            bodyJson: "{}",
            paginationJson: JSON.stringify({ mode: "page", pageParam: "page", pageStart: 1, lastPagePath: "meta.last_page", itemsPath: "products" }),
            fieldMap: JSON.stringify({ id: "id", name: "name", description: "description", image: "image", category: "category.name", subcategory: "subcategory.name", price: "price", stock: "stock", items: "products" }, null, 2),
            enabled: false,
            currency: "NGN",
            usdRate: 0,
          })}>Fill RakibSocials</Button>
        )}
      </div>
    </section>
  );
}

export function LogsPreview({ rows }: { rows: Array<{ name: string; description: string; imageUrl: string; category: string; subcategory: string; price: number }> }) {
  if (!rows.length) return null;
  return (
    <div className="mt-4 grid gap-2">
      <h3 className="font-bold">Preview · not imported yet</h3>
      {rows.map((row) => (
        <article key={row.name + row.price} className="flex gap-3 rounded-xl border border-line p-3">
          <ProviderLogo src={row.imageUrl} />
          <div>
            <p className="font-bold">{row.name}</p>
            <p className="text-xs text-muted">{[row.category, row.subcategory].filter(Boolean).join(" · ") || "No category"} · provider {row.price}</p>
            <p className="text-sm">{row.description || "No description supplied."}</p>
          </div>
        </article>
      ))}
    </div>
  );
}

function ProviderLogo({ src }: { src: string }) {
  const [failed, setFailed] = useState("");
  const url = logoSlot(src, failed);
  if (!url) return <span className="flex size-12 items-center justify-center rounded-lg bg-paper text-xs">No logo</span>;
  return <img src={url} alt="" className="size-12 rounded-lg object-contain" onError={() => setFailed(url)} />;
}

function RakibMonitor({ report, onRestore }: { report?: RakibReport; onRestore?: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!report) return null;
  const orderRef = (value: string) => (/^\d+$/.test(value) ? value : "");
  const line = (label: string, value: string) => value ? <p className="text-xs text-muted">{label}: {value}</p> : null;
  const restore = async () => {
    setBusy(true);
    try {
      const res = await recoverRakibPurchases({ data: {} });
      const restored = Number(res.restored) || 0;
      const missing = Number(res.missing) || 0;
      const parts = [
        restored ? `Restored ${restored} saved ${restored === 1 ? "delivery" : "deliveries"}.` : "No saved delivery was waiting.",
        missing ? `${missing} still need manual review because the account details were not saved.` : "",
        "Nothing was bought again.",
      ].filter(Boolean);
      toast.success(parts.join(" "));
      onRestore?.();
    } catch {
      toast.error("Could not restore saved deliveries.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 space-y-1 rounded-lg bg-paper px-3 py-2">
      <p className="text-xs font-extrabold">Purchase monitor</p>
      <p className="text-xs text-muted">An old unconfirmed attempt stays here for manual review. It does not block a new purchase. A failed line shows the buy path, product id, quantity, HTTP status and supplier reason. The API key is not shown.</p>
      {line("Catalogue", report.connected ? `Connected · ${report.catalogueStatus}` : (report.catalogueStatus || "Not checked yet"))}
      {line("Last import", report.lastCatalogueAt ? `${report.lastImported} products · ${report.lastCatalogueAt}` : `${report.lastImported} products`)}
      {report.catalogueError ? <p className="text-xs text-danger">{report.catalogueError}</p> : null}
      {line("Last successful purchase", report.lastSuccess ? `${report.lastSuccess.at} · order ${orderRef(report.lastSuccess.providerOrderId) || report.lastSuccess.orderId}` : "None yet")}
      {line("Last failed purchase", report.lastFailed ? `${report.lastFailed.at}${report.lastFailed.http ? ` · HTTP ${report.lastFailed.http}` : ""} · ${report.lastFailed.note}` : "None yet")}
      {report.attempts.filter((item) => item.status === "needs_review" || item.status === "needs_reconcile").map((item) => (
        <p key={item.at + item.status} className="text-xs text-muted">Reconciliation {item.status}{orderRef(item.providerOrderId) ? ` · provider order ${orderRef(item.providerOrderId)}` : ""}{item.http ? ` · HTTP ${item.http}` : ""} · {item.note}{item.held ? " Saved account details can be restored without buying again." : ""}</p>
      ))}
      <Button tone="soft" busy={busy} onClick={() => void restore()}>Restore saved deliveries</Button>
    </div>
  );
}
