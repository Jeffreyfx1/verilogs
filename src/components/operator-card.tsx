import { Glyph, glyph } from "@/components/icons";
import { BtnSpinner } from "@/components/ui";
import { formatSuccessRate } from "@/lib/fivesim-rates";
import { stockCaption } from "@/lib/import-source";
import { naira } from "@/lib/money";

export function operatorLabel(operator: string) {
  const name = String(operator || "").trim();
  if (!name || name === "any") return "Any operator";
  return name;
}

export function OperatorCard({
  name,
  price,
  stock,
  rate,
  extra = "",
  best = false,
  busy = false,
  disabled = false,
  onBuy,
}: {
  name: string;
  price: number;
  stock: number;
  rate: number;
  extra?: string;
  best?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onBuy: () => void;
}) {
  const percent = formatSuccessRate(rate);
  return (
    <article className={`relative rounded-2xl border bg-card px-3 py-3 shadow-sm sm:px-4 ${best ? "mt-3 border-[#12B5C9]" : "border-line"}`}>
      {best ? (
        <span className="absolute -top-2.5 left-4 rounded-full bg-[#12B5C9] px-2 py-0.5 text-[10px] font-extrabold tracking-wide text-[#08324A]">BEST RATE</span>
      ) : null}
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-extrabold text-ink">{name}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {percent ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-paper px-1.5 py-0.5 text-xs font-bold text-ink">
                <Glyph icon={glyph.mail} className="size-3 text-[#0B6E8A]" />
                {percent}%
              </span>
            ) : (
              <span className="text-xs font-semibold text-muted">{extra || "Success rate unavailable"}</span>
            )}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-lg font-extrabold leading-none text-ink sm:text-xl">{naira(price)}</p>
          <p className={`mt-1 text-xs font-bold ${stock < 0 ? "text-muted" : "text-ok"}`}>{stockCaption(stock)}</p>
        </div>
        <button
          type="button"
          disabled={disabled}
          aria-label={`Buy ${name}`}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-[#0B6E8A] text-white disabled:opacity-60"
          onClick={onBuy}
        >
          {busy ? <BtnSpinner /> : <Glyph icon={glyph.cart} className="size-4" />}
        </button>
      </div>
    </article>
  );
}
