# 📦 @smartsoft001/ingpay

![npm](https://img.shields.io/npm/v/@smartsoft001/ingpay) ![downloads](https://img.shields.io/npm/dm/@smartsoft001/ingpay)

ING Pay (formerly imoje) for `@smartsoft001/trans-domain`, through a hosted payment link
(`POST /v1/merchant/{merchantId}/payment`): the payer chooses any method enabled for the shop on
ING's page, so no card data passes through the application.

## 🚀 Usage

`npm i @smartsoft001/ingpay`

Configuration (`IngPayConfig`, or an `INGPAY_CONFIG_PROVIDER` returning it per transaction) comes
from the ING Pay panel, Sklepy → shop → Szczegóły → Dane do integracji: `merchantId`
("Identyfikator klienta"), `serviceId` ("Identyfikator sklepu"), `serviceKey` ("Klucz sklepu"),
`token` ("Token autoryzacyjny"), plus `continueUrl` and optional `notifyUrl`. `test: true` uses
`https://api.sandbox.pay.ing.pl`, otherwise `https://api.pay.ing.pl`. A failing provider stops the
call instead of falling back to the static configuration.

## 🛠️ Services & Methods

### IngPayService

<table>
    <tr>
        <td>create</td>
        <td>Opens a payment link and returns its id (<code>orderId</code>) and page (<code>redirectUrl</code>); first and last name are required</td>
    </tr>
    <tr>
        <td>getStatus</td>
        <td>Reads the link: a settled sale transaction is <code>completed</code>; otherwise <code>new</code>/<code>pending</code>/<code>authorized</code> → pending, <code>rejected</code>/<code>cancelled</code>/<code>error</code> → canceled</td>
    </tr>
    <tr>
        <td>refund</td>
        <td>Full refund of the settled sale (key <code>full-&lt;transaction id&gt;</code>)</td>
    </tr>
    <tr>
        <td>refundAmount</td>
        <td>Partial refund. ING Pay has no idempotency key, so the refund key is written into the refund title as <code>[key]</code> and earlier refunds of the sale are checked first: a retry never refunds twice</td>
    </tr>
    <tr>
        <td>refundStatus</td>
        <td>Reads a refund transaction: <code>settled</code> → succeeded, <code>rejected</code>/<code>cancelled</code>/<code>error</code> → failed, otherwise pending</td>
    </tr>
</table>

### verifyIngPayNotification(header, rawBody, config)

Checks `X-Imoje-Signature` (`merchantid=…;serviceid=…;signature=…;alg=sha224|sha256|sha384|sha512`):
the digest of the raw body followed by the shop key, compared in constant time; the merchant and
shop in the header must be the configured ones. Pass the exact received bytes. Unsigned report
notifications are rejected.

Errors keep only the operation, the HTTP status and ING's error code — never the request, which
carries the Bearer token.
