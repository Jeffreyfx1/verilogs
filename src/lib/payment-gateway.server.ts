import { getSql } from "@/lib/db";
import { isDepositProvider, toCustomerDeposit, type DepositProvider } from "@/lib/payment-gateway";

const DEFAULT_PROVIDER: DepositProvider = "payscribe";

export async function readActiveDepositProvider(): Promise<DepositProvider> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ provider: string }>("select provider from shop_payment_gateway where id = 'active'");
    const value = String(rows[0]?.provider || "");
    return isDepositProvider(value) ? value : DEFAULT_PROVIDER;
  } catch {
    return DEFAULT_PROVIDER;
  }
}

export async function saveActiveDepositProvider(provider: DepositProvider, userId: string) {
  const sql = await getSql();
  await sql.query(
    `insert into shop_payment_gateway (id, provider, updated_at, updated_by)
     values ('active', $1, now(), $2)
     on conflict (id) do update set provider = excluded.provider, updated_at = now(), updated_by = excluded.updated_by`,
    [provider, userId.slice(0, 80)],
  );
  const rows = await sql.query<{ provider: string }>("select provider from shop_deposits");
  return { provider, untouched: rows.length };
}

export async function customerDeposits(userId: string) {
  if (!userId) return [];
  const sql = await getSql();
  const rows = await sql.query<{
    reference: string; provider: string; credit: number; charge: number; currency: string; status: string; gateway_tx_id: string; created_at: string | null; transfer_expires: string | null;
  }>(
    `select reference, coalesce(provider,'paystack') as provider, credit, charge, coalesce(currency,'NGN') as currency, status,
            coalesce(gateway_tx_id,'') as gateway_tx_id, created_at::text, coalesce(transfer_expires,'') as transfer_expires
     from shop_deposits where user_id = $1 order by created_at desc limit 50`,
    [userId],
  );
  return rows.flatMap((row) => {
    const item = toCustomerDeposit({
      reference: row.reference,
      provider: row.provider,
      credit: Number(row.credit) || 0,
      charge: Number(row.charge) || 0,
      currency: row.currency,
      status: row.status,
      gatewayTxId: row.gateway_tx_id,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : "",
      expiresAt: row.transfer_expires || "",
    });
    return item ? [item] : [];
  });
}

async function rememberCheck(provider: DepositProvider, state: string, http: number, detail: string) {
  const sql = await getSql();
  await sql.query(
    `insert into shop_gateway_checks (provider, state, http, detail, checked_at, last_ok_at)
     values ($1, $2, $3, $4, now(), case when $2 = 'ok' then now() else null end)
     on conflict (provider) do update set
       state = excluded.state,
       http = excluded.http,
       detail = excluded.detail,
       checked_at = now(),
       last_ok_at = case when excluded.state = 'ok' then now() else shop_gateway_checks.last_ok_at end`,
    [provider, state.slice(0, 40), http, detail.replace(/[\r\n]/g, " ").slice(0, 180)],
  );
}

export async function testDepositProvider(provider: DepositProvider) {
  if (provider === "paystack") {
    const { probePaystackAuth } = await import("@/lib/paystack-deposit.server");
    const probe = await probePaystackAuth();
    await rememberCheck(provider, probe.state, probe.http, probe.state === "ok" ? "Paystack accepted the secret." : "Paystack did not accept the secret.");
    return probe;
  }
  if (provider === "flutterwave") {
    const { probeFlutterwaveAuth } = await import("@/lib/flutterwave.server");
    const probe = await probeFlutterwaveAuth();
    await rememberCheck(provider, probe.state, probe.http, probe.state === "ok" ? "Flutterwave accepted the secret." : "Flutterwave did not accept the secret.");
    return { state: probe.state, http: probe.http, checkedAt: probe.checkedAt };
  }
  const { probePayscribeAuth } = await import("@/lib/payscribe.server");
  const probe = await probePayscribeAuth();
  await rememberCheck(provider, probe.state, probe.http, probe.detail || (probe.state === "ok" ? "Payscribe accepted the secret." : "Payscribe did not accept the secret."));
  return { state: probe.state, http: probe.http, checkedAt: probe.checkedAt };
}

export async function gatewayCards() {
  const active = await readActiveDepositProvider();
  const sql = await getSql();
  const checks = await sql.query<{ provider: string; state: string; http: number; checked_at: string | null; last_ok_at: string | null }>(
    "select provider, state, http, checked_at::text, last_ok_at::text from shop_gateway_checks",
  ).catch(() => []);
  const byProvider = new Map(checks.map((row) => [row.provider, row]));
  const { readPayscribeEnv } = await import("@/lib/payscribe");
  const { readFlutterwaveEnv } = await import("@/lib/flutterwave");
  const payscribe = readPayscribeEnv();
  const flutterwave = readFlutterwaveEnv();
  const paystackSecret = !!String(process.env.PAYSTACK_SECRET_KEY || "").trim();
  const paystackPublic = !!String(process.env.PAYSTACK_PUBLIC_KEY || "").trim();
  const payscribePublic = !!String(process.env.PAYSCRIBE_PUBLIC_KEY || "").trim();
  const card = (provider: DepositProvider, configured: boolean, note: string) => {
    const check = byProvider.get(provider);
    return {
      provider,
      configured,
      active: provider === active,
      lastState: check?.state || "",
      lastHttp: Number(check?.http) || 0,
      lastCheckedAt: check?.checked_at ? new Date(check.checked_at).toISOString() : "",
      lastOkAt: check?.last_ok_at ? new Date(check.last_ok_at).toISOString() : "",
      note,
    };
  };
  return {
    active,
    cards: [
      card("paystack", paystackSecret, paystackSecret ? `Secret key is set${paystackPublic ? " and the public key is set" : ""}. Checkout opens Paystack's hosted page. Card numbers are not collected here. Paystack signs webhooks with the secret key.` : "PAYSTACK_SECRET_KEY is not set."),
      card("flutterwave", flutterwave.checkoutReady, flutterwave.checkoutReady ? "Secret matches the Flutterwave environment. New deposits use an on-page bank transfer. FLW_* remains the working name; FLUTTERWAVE_* is accepted only when FLW_* is empty." : flutterwave.reason || "Flutterwave is not ready."),
      card("payscribe", payscribe.checkoutReady, payscribe.checkoutReady ? `Secret matches the Payscribe environment. New deposits request a temporary account.${payscribePublic ? " The public key is not used for account creation." : ""}` : payscribe.reason || "Payscribe is not ready."),
    ],
  };
}

export async function inspectUnmatched(provider: DepositProvider, reference: string) {
  if (provider === "paystack") {
    const { verifyPaystack } = await import("@/lib/paystack-deposit.server");
    const checked = await verifyPaystack(reference);
    return checked.ok ? checked.verified.status : checked.state;
  }
  if (provider === "flutterwave") {
    const { verifyFlutterwave } = await import("@/lib/flutterwave.server");
    const checked = await verifyFlutterwave({ txRef: reference });
    return checked.ok ? checked.tx.status : checked.state;
  }
  const { inspectPayscribePayment } = await import("@/lib/payscribe.server");
  return inspectPayscribePayment(reference);
}
