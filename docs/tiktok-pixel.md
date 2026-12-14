# TikTok Pixel — Verilogs

Pixel name: VERILOGS

Pixel ID: `DA1P8LRC77U575JECKR0`

`VITE_TIKTOK_PIXEL_ID` was not present in the production client bundle, so the site was still loading the previous pixel. The default is now this pixel. A build-time `VITE_TIKTOK_PIXEL_ID` still overrides it when the value matches `^[A-Z0-9]{8,32}$` after uppercasing. An invalid override turns the pixel off.

The browser base code is in the root document head, so the first HTML response already contains `ttq.load` and one `ttq.page()` for the pixel above. The root client does not load a second copy of that pixel, and it does not send a second PageView for that first document. Later TanStack navigations call `ttq.page()` once per pathname. Query strings are not part of the page key, so a Paystack return does not double-count as a new page.

`ttq.identify` is never called. Do not enable automatic advanced matching in Events Manager. The pixel can otherwise read email and phone fields on signup and data forms.

## Events API

Server events use TikTok Events API 2.0.

`POST https://business-api.tiktok.com/open_api/v1.3/event/track/`

Header `Access-Token` is the raw `TIKTOK_ACCESS_TOKEN` from the server environment, read when the request is made, not from the browser bundle. Surrounding quotes and a leading `Bearer` or `Access-Token:` label are removed. A value with spaces or line breaks is not sent. `VITE_TIKTOK_ACCESS_TOKEN` is ignored so a secret is not shipped to the browser. The token is not in frontend code, GitHub, browser responses, logs, or the admin page. An optional `TIKTOK_TEST_EVENT_CODE` is sent only while that variable is set, so test events can show in Events Manager. Remove it after testing.

TikTok error `40105` means the token is incorrect or revoked. Generate a new token in Events Manager for pixel `DA1P8LRC77U575JECKR0` and set `TIKTOK_ACCESS_TOKEN` on Render, then restart the service. `/admin/pixel` checks that token with an empty event list. That check is not a Purchase. Authentication is verified only when TikTok accepts the token. A purchase or wallet row is accepted only when the real event returns HTTP 200 and code `0`.

Purchase and WalletDeposit failures caused by a rejected token, a missing token, or a timeout can be retried from `/admin/pixel`. The retry keeps the original event id (`purchase:<orderId>` or `wallet:<reference>`). Refunded, cancelled, expired, already accepted, and validation-rejected rows are not sent again. If TikTok does not authenticate the token, nothing is retried.

Purchase and WalletDeposit are sent from the server as well as the browser. Both use the same event name and the same event id (`purchase:<orderId>` or `wallet:<reference>`). TikTok deduplicates on that pair plus the pixel code. The server rebuilds the product, the naira value, and `currency: NGN`. It does not send email, phone, SMS codes, or the raw user id. The customer key is a SHA-256 of the internal user id.

A delivery is stored as accepted only when TikTok responds with HTTP 200 and `"code": 0`. Timeouts, HTTP 429, and HTTP 5xx are retried up to three times. A rejected payload is not retried as if it succeeded. A second Paystack callback, result-page poll, or refresh uses the stored event id and does not send another accepted event. If the first attempt failed, a later confirmation may retry that same id.

If the Paystack deposit is tied to an order, the server sends Purchase for that order and does not also send WalletDeposit. A credited deposit with no product sends WalletDeposit only. Pending, failed, cancelled, expired, and refunded orders are not sent.

The browser pixel still sends PageView, ViewContent, Search, InitiateCheckout, and CompleteRegistration. Those are not copied to the Events API.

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

The admin page `/admin/pixel` shows whether the pixel ID is configured, whether the server has `TIKTOK_ACCESS_TOKEN` (not the token itself), whether TikTok verified or rejected that token, the last browser dispatch, the last server event TikTok accepted, the last server failure with its API code, duplicate rows, delivery errors, and how many failed server events can still be retried. It is not an Events Manager receipt. "Base script loaded" is this browser only.

## Real purchase check from this workspace

A Purchase event is verified only when a signed-in customer completes a real order on the deployed site and that event appears in TikTok Events Manager with the product, the naira amount, currency NGN, and one shared event id. Refreshing the result page must not add a second Purchase.

That live check was not run here. This environment has no TikTok Ads login, the access token is not in the sandbox, and there is no permission to spend or to use a customer account. Mocked API tests only prove the payload, the deduplication row, and the failure handling. They are not Events Manager verification.

After Render deploys this commit:

1. Set `TIKTOK_ACCESS_TOKEN` in the Render environment. Do not commit it.
2. Optionally set `TIKTOK_TEST_EVENT_CODE` while testing, then remove it.
3. Redeploy so the server process sees the variable.
4. Complete one real purchase and confirm one Purchase in Events Manager. Refresh the result and confirm it does not fire again.
5. Fund the wallet without buying a product and confirm WalletDeposit, not a second Purchase.
