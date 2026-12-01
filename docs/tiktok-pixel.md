# TikTok Pixel — Verilogs

Pixel name: VERILOGS

Pixel ID: `DC7C2RJC77UEMI1PSVN0`

Override with `VITE_TIKTOK_PIXEL_ID` if TikTok issues a replacement. The value must match `^[A-Z0-9]{8,32}$` after uppercasing. An invalid override turns the pixel off.

The browser stub is the standard TikTok loader (`analytics.tiktok.com/i18n/pixel/events.js`). It is installed once from the root layout. `ttq.page()` is not inside that stub. A root client component calls it once per pathname, including the first page and later TanStack client navigations. Query strings are not part of the page key, so a Paystack return does not double-count as a new page.

`ttq.identify` is never called. Do not enable automatic advanced matching in Events Manager. The pixel can otherwise read email and phone fields on signup and data forms.

Events API is not implemented. No access token is configured.

## Events

| Event | When it fires | Parameters | Trigger |
| --- | --- | --- | --- |
| PageView | One `ttq.page()` per pathname | none (TikTok page context) | `src/components/tiktok-pixel.tsx` |
| ViewContent | A real catalogue selection | `content_id`, `content_type=product`, `content_name`, `content_category`, `description`, `content_ids`, `contents`, `quantity`, `value` when known, `currency=NGN` | Numbers and USA after SELECT (`src/routes/dashboard/numbers.tsx`). Rent when a service is chosen (`rent.tsx`). Data when a network is chosen (`data.tsx`). Logs or VPN when a product is opened (`extra.tsx`). |
| Search | A catalogue search settles (about half a second, at least 2 characters) | `query`, `search_string` | Same catalogues. Country and service boxes on numbers, USA and Rent. |
| InitiateCheckout | The customer starts a real purchase or Paystack checkout | same content fields, `value` in naira | Buy on numbers, USA, Rent, logs/VPN, data plans, wallet Paystack start, wallet pay-for-number. |
| CompleteRegistration | Email signup or Google completion succeeds | `content_name` only | `src/routes/register.tsx`, `src/routes/complete.tsx` |
| Purchase | Server confirms the signed-in customer's order is `waiting`, `received` or `completed`, phase is not `cancelled` or `expired`, category is still sold, amount is above 0 | content fields rebuilt on the server, plus `order_id`. `event_id` is `purchase:<orderId>` | `src/routes/purchase-result.$orderId.tsx` after `pixelClaim` |
| WalletDeposit | Paystack deposit row for this user is `credited`, and this return did not also buy a product | content id `wallet`, name `Wallet top up`, category `wallet`, `value` = credited naira (not the fee). `event_id` is `wallet:<reference>` | `src/routes/dashboard/wallet.tsx` |

Purchase and WalletDeposit properties are rebuilt from `shop_state` orders and `shop_deposits`. The browser cannot substitute a price. The claim is stored in `shop_pixel_events` before `ttq.track`. A second claim for the same event id does not track again. Refresh, the 5 second result poll, and a repeated Paystack callback all hit that row.

If a deposit immediately buys a number (`bought` is true), WalletDeposit is skipped. The result page sends Purchase for the order amount so the same naira is not counted twice.

## Not sent

- AddToCart. There is no cart. The cart icon is only a buy button.
- AddPaymentInfo. Card entry happens on Paystack. Verilogs never receives the card.
- Airtime, the dedicated VPN page, SMM and bill payments. Those surfaces are coming soon or retired. PageView still runs. They are not tracked as products.
- Failed, cancelled, expired, refunded, or merely started orders.
- Passwords, OTP or SMS codes, API keys, card data, email addresses, phone numbers, wallet balances, and private messages. Search text that looks like any of those is dropped. Product names are scrubbed of phone-shaped text.

## How to test in Events Manager

1. Deploy this commit. Events only leave a real browser.
2. In TikTok Events Manager open the VERILOGS pixel, then Test Events. Use the test browser or the browser that is loading veri-logs.com.
3. Turn off automatic advanced matching.
4. Walk a page. Confirm one PageView per path, not two on the first load.
5. Search "whatsapp" on numbers. Confirm Search. Search a phone number and confirm it does not appear.
6. Select a service and confirm ViewContent. Start a buy and confirm InitiateCheckout.
7. Create a new account and confirm CompleteRegistration. Log in with an existing account and confirm it does not fire.
8. Complete a real purchase. Open the purchase result. Confirm one Purchase with the product id, order value, NGN, and `purchase:<orderId>`.
9. Refresh that result page. Confirm Purchase does not fire again.
10. Fund the wallet without buying. Confirm WalletDeposit for the credited naira, not a Purchase. A failed or pending payment must not appear.

The admin page `/admin/pixel` shows whether an ID is configured, whether **this browser** loaded `events.js`, the server dispatch log, duplicate rows, and errors. It is not an Events Manager receipt. "Base script loaded" is this browser only.

## Real purchase check from this workspace

A Purchase event reaches Events Manager only after a signed-in customer completes a real order in a browser on the deployed site, and someone opens Events Manager with the TikTok ad account.

That check was not run here. Missing pieces:

- No TikTok Ads or Events Manager login in this environment.
- No Events API token and no test-event code.
- No permission to spend money or to use a customer account for a live purchase.
- Pixel requests are sent by the shopper's browser to TikTok, not by this server, so a local test cannot appear in Events Manager.

Do not treat the unit tests or the admin log as that verification.
