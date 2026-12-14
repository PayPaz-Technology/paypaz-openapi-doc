# Fiat Pay-in APIs

All of the following APIs require signature authentication. See [**Authentication API**](README.md) for the common headers and the signing algorithm. The merchant is identified by the API key; do not pass a merchant ID in the body.

The API key must have **Fiat Pay-in** enabled (scope key `fiatPayIn`). Otherwise all three APIs return `500105010`, no order is created and no data is returned. Webhooks are delivered according to the merchant's webhook configuration and do not depend on the API key's scope.

---

### Integration Flow {#flow}

1. The user chooses a fiat deposit on the merchant side. The amount is a whole number of CNY between 200,000 and 500,000. The order is settled in CNY; no exchange rate is involved.
2. The merchant server calls [**Create Fiat Pay-in Order**](#create-fiat-payin-order) and hands the returned `checkoutUrl` to that user, either as a full-page redirect or in an iframe.
3. The user transfers the funds on the Paypaz hosted checkout and uploads the payment proof. After the collection partner verifies the funds, Paypaz credits the order amount to the merchant's fiat account (CNY), charges the pay-in fee, and sends a webhook.
4. The merchant subscribes to the 6 [**Webhook**](#webhook) events. If a callback does not arrive, fall back to [**Get Fiat Pay-in Order Details**](#query-fiat-payin-order) or [**Query Fiat Pay-in Orders**](#query-fiat-payin-order-list).
5. A succeeded order is already credited; the merchant does not need to start a settlement. How to tell the user the result is up to the merchant.

```
POST createFiatPayInOrder → orderNo and checkoutUrl returned
  ↓
The user opens checkoutUrl, transfers and uploads the proof → Webhook proof_submitted
  ↓
The collection partner verifies; on a dispute → Webhook appealed
  ↓
Terminal state → Webhook completed / refunded / failed / cancelled
  ↓
If a callback is missing → GET fiatPayInOrderInfo to reconcile
```

**Conventions:**
- Every response is `{ "code": 200, "msg": "success", "data": { } }`; `code = 200` means success. Business rejections still return HTTP 200 and are distinguished by `code` in the body.
- `msg` depends on the language; for `zh-CN` the success message is「成功」. Decide on `code` only, never on the text of `msg`.
- When the first language in `Accept-Language` is `zh-CN`, `msg` is Chinese; everything else, including `zh` and `zh-TW`, gets English.
- All amounts are decimal strings. All times are 13-digit millisecond timestamps **returned as strings**, e.g. `"1791622800000"`.
- Card number, account name and bank appear only on the checkout; the query APIs never return them.

---

### 1.POST Create Fiat Pay-in Order {#create-fiat-payin-order}

Server-to-server call that creates a CNY fiat deposit order.

POST /t-api/openapi/v1/op/openapi/createFiatPayInOrder

#### Notes

- **Rate limit**: at most 120 calls per merchant per 60 seconds. Beyond that the API returns `429100000` (the HTTP status is still 200).
- **Idempotency**: `merchantOrderNo` is unique per merchant.
  - If an order already exists for it, the API returns that order's **current** state without comparing the other fields of this request. The order may no longer be `PENDING_PAYMENT`; fields follow the same rules as [**Get Fiat Pay-in Order Details**](#query-fiat-payin-order).
  - If the previous attempt was rejected, this request is validated again from scratch; the previous `code` and `msg` are not kept.
  - A repeated request must still pass parameter validation and amount parsing.
- **Unknown result**: if an internal call fails the API returns `code = 500` with msg「系统异常」/ `System error`. The order may have been created, so retry with the same `merchantOrderNo` or query the order.
- See [**Validation order**](#create-validation-order).

> Request Body

```json
{
  "merchantOrderNo": "B20261010000123",
  "userId": "U10023841",
  "fiatCurrency": "CNY",
  "fiatAmount": "216000",
  "customer": {
    "name": "Zhang San",
    "idType": "ID_CARD",
    "idNo": "110101199001011234",
    "country": "CN",
    "ethnicity": "01",
    "dateOfBirth": "1990-05-20",
    "birthPlace": "110000"
  },
  "returnUrl": "https://broker.example.com/deposit/result"
}
```

#### Request Parameters

| Name | Location | Type | Required | Description |
| ---- | ---- | --------------------------- | -- | ---- |
| body | body | CreateFiatPayInOrderRequest | Yes | none |

#### CreateFiatPayInOrderRequest Properties

| Name | Type | Required | Constraint | Description |
| --------------- | ------ | ----- | -------------------------- | ------------------------------------------------------------------ |
| merchantOrderNo | string | true | 1–64 chars, `[A-Za-z0-9_-]` | Merchant order number; idempotency key, unique per merchant |
| userId | string | true | 1–64 chars | Merchant-side customer ID. Stored on the order and returned in queries, reconciliation and webhooks |
| fiatCurrency | string | true | `CNY` only | Case-sensitive; `cny` is rejected |
| fiatAmount | string | true | Whole number, 200000–500000 inclusive | Write a plain whole number without decimal point, thousands separators or leading zeros. Numerically equal forms such as `216000.00` are accepted; thousands separators or a non-zero fraction are rejected |
| customer | object | true | none | Customer profile, see [**customer Properties**](#customer) |
| returnUrl | string | true | `http://` or `https://`, up to 1024 | "Return to merchant" URL on the result page, per order. No whitespace; the scheme must be lowercase |

#### customer Properties {#customer}

| Name | Type | Required | Constraint | Description |
| ----------- | ------ | ----- | ------------------------------ | -------------------------------------------------------- |
| name | string | true | 1–64 chars | Customer name; leading and trailing spaces are trimmed |
| idType | string | true | `ID_CARD` / `PASSPORT` | Case-sensitive, see [**KYC enums**](#kyc) |
| idNo | string | true | 1–64 chars | Spaces are removed and letters upper-cased before storage |
| country | string | true | `CN` / `HK` / `MO` / `TW` | Case-sensitive |
| ethnicity | string | false | `01`–`56` | GB/T 3304 two-digit code. If omitted, the order is never assigned to a card with an ethnicity condition |
| dateOfBirth | string | false | `YYYY-MM-DD` | Must not be later than today in Asia/Shanghai. If omitted, the order is never assigned to a card with an age condition |
| birthPlace | string | see description | 31 province codes | GB/T 2260 province-level 6-digit code; only the 31 provincial divisions of mainland China are accepted, see [**birthPlace**](#birth-place). Required for merchants that enable Fiat Pay-in after this release. Merchants enabled before the release have a one-month transition period in which it may be omitted; after that it becomes required. If omitted, the order is never assigned to a card with a place-of-birth condition |

- The 64-character limits on `name`, `idNo` and `userId` apply to the raw value before trimming.
- An invalid enum, date, URL or length returns `500100000` with the field named in `msg`; see [**Invalid parameters**](#invalid-params).
- An amount that is not a whole number, is out of range or cannot be parsed returns scenario ⑥ `500105052`.

> Response Example

> 200 Response

```json
{
  "code": 200,
  "msg": "success",
  "data": {
    "orderNo": "PZPI20261010-00001",
    "merchantOrderNo": "B20261010000123",
    "userId": "U10023841",
    "fiatCurrency": "CNY",
    "fiatAmount": "216000.00",
    "status": "PENDING_PAYMENT",
    "checkoutUrl": "https://pay.paypaz.com/fiat-deposit?pageId=mF3n0Q2sX6v9rT1bK8yW4zC7pL5aE2uH0jN9dG3kV6qR8tY1oI4wS7xZb5Lc2",
    "expireAt": "1791622800000",
    "createdAt": "1791621000000"
  }
}
```

#### Response Schema

Status code **200**

| Name | Type | Required | Constraint | Description |
| ------ | ----------------------- | ----- | ---- | ---- |
| » code | integer(int32) | false | none | none |
| » msg | string | false | none | none |
| » data | FiatPayInOrderOpenApiVO | false | none | none |

#### FiatPayInOrderOpenApiVO Properties {#fiat-payin-order-vo}

Create, single-order query and paged query all return this structure. Fields for steps that have not happened yet are omitted; do not treat them as 0.

| Name | Type | Present when | Description |
| ----------------- | ------ | --------------------- | -------------------------------------------------------------------------------------- |
| orderNo | string | Always | Paypaz order number: `PZPI` + Shanghai date + `-` + a daily sequence of at least 5 digits, e.g. `PZPI20261010-00001`. Used end to end |
| merchantOrderNo | string | Always | Merchant order number |
| userId | string | Always | Merchant-side customer ID |
| fiatCurrency | string | Always | `CNY` |
| fiatAmount | string | Always | Order amount in CNY with two decimals. The request takes a whole number; the response adds `.00` |
| status | string | Always | Order status, see [**Order status**](#status). Always `PENDING_PAYMENT` on creation |
| checkoutUrl | string | Always | Hosted checkout URL with path `/fiat-deposit?pageId=`. See the notes below |
| expireAt | string | Always | Original payment deadline, 30 minutes after creation, for display only. The order is not cancelled automatically after it, and the user can still upload a proof |
| createdAt | string | Always | Creation time |
| proofSubmittedAt | string | Proof submitted | When the user submitted the payment proof |
| settlementCurrency | string | `SUCCEEDED` | Settlement currency: `CNY` for orders created after the launch; `USDT` for historical orders that succeeded before it |
| feeAmount | string | `SUCCEEDED` | Pay-in fee, 2 decimals, in `settlementCurrency`; `"0.00"` when there is no fee |
| netCreditAmount | string | `SUCCEEDED` | Net credit, 2 decimals: `fiatAmount − feeAmount` for CNY orders; the original USDT credit minus the fee for historical USDT orders |
| completedAt | string | `SUCCEEDED` | When the collection was confirmed or the ruling took effect |
| refundAmount | string | `REFUNDED` | Refund amount in CNY, 2 decimals. Orders created after the launch are refunded in full, so it equals `fiatAmount`; historical orders refunded before the launch carry the refund amount recorded then |
| refundedAt | string | `REFUNDED` | When operations ruled the order refunded |
| failReason | string | `FAILED` | `USER_NOT_PAID` / `FORGED_PROOF` / `WRONG_ACCOUNT` / `OTHER` |
| failedAt | string | `FAILED` | Failure time |
| cancelledAt | string | `CANCELLED` | Actual cancellation time, i.e. when operations cancelled the order in the operations console |
| cancelReason | string | `CANCELLED` | Cancellation reason entered by operations. Historical orders cancelled by the old payment timeout have no reason |

- **`checkoutUrl`**:
  - The URL string may differ on every response, but it always points to the same order and stays valid; after a terminal state it opens the result page. Do not compare or deduplicate on it.
  - `pageId` is an encrypted token that cannot be parsed; any change to it makes the link invalid.
- **Settlement fields**: returned only when the order is `SUCCEEDED`; a newly created order has none.
- **Never returned**: the collection partner's name and partner fee, and the card number, account name and bank. The order uses no exchange rate.
- **Appeal details**: provided only in the `appealed` webhook; the query APIs do not return them.

#### Validation Order {#create-validation-order}

The request is rejected at the first failing step and no order is created:

1. Authentication: missing signature headers → timestamp → API key → signature → IP whitelist → scope.
2. Request body field format (`500100000`).
3. Rate limit (`429100000`).
4. `fiatCurrency` must be `CNY` (`500100000`).
5. The amount must parse as a number, otherwise scenario ⑥.
6. Date of birth is valid and not later than today (`500100000`).
7. If an order already exists for this merchant order number, it is returned as is.
8. Business checks: ⑦ not enabled → ⑥ amount → ⑤ the designated collection partner cannot take orders → ② qualification → one reason by priority ③ > ⑤.

Business rules:
- **No duplicate check**: the same customer (same ID type + ID number) can place any number of orders with any merchant; orders in progress do not block a new one.
- **Card assignment**:
  - The order is assigned only among the cards of the collection partner designated in the merchant configuration and is never reassigned to another partner. If the designated partner's account is disabled, its pay-in business is switched off, it has paused accepting pay-in orders, or it has no partner fee configured, scenario ⑤ is returned.
  - Cards are matched on single-order amount, country, place of birth, ethnicity and age. When several cards match, they rotate by "least recently assigned".
  - A condition a card does not set means "no restriction". If a card sets a condition and the order lacks the matching profile field, the card does not match.
- **When every qualifying card is unavailable**, only one reason is returned, by priority: outside the service window or not enough quota left in the current window (③) > card disabled (⑤). Order creation does not check the partner's balance.
- **Service window**: Beijing time, start inclusive and end exclusive. New orders can be assigned throughout the window and none outside it.
- **Suggested window for scenario ③**: when a next window can be suggested, `data` carries `startTime` / `endTime` as `HH:mm` without a date. It is the earliest-starting window among the qualifying enabled cards: today's window if it has not started yet, otherwise tomorrow's.

```json
{
  "code": 500105049,
  "msg": "Service is paused for the current period. Please try again between 09:00 and 17:00.",
  "data": { "startTime": "09:00", "endTime": "17:00" }
}
```

#### Error Codes

- `500105010`: the API key does not have Fiat Pay-in
- `500100000`: invalid parameter, see [**Invalid parameters**](#invalid-params)
- `429100000`: rate limit exceeded
- `500105048`–`500105053`: creation rejected, see [**Creation rejections**](#create-rejections)
- `500`: unknown result; retry with the same `merchantOrderNo` or query the order

---

### 2.GET Get Fiat Pay-in Order Details {#query-fiat-payin-order}

Gets one order by order number or merchant order number. Only orders of the current merchant are visible.

GET /t-api/openapi/v1/op/openapi/fiatPayInOrderInfo

#### Request Parameters

| Name | Location | Type | Required | Description |
| --------------- | ----- | ------ | -- | ---------- |
| orderNo | query | string | No | Paypaz order number |
| merchantOrderNo | query | string | No | Merchant order number |

- Pass at least one of `orderNo` and `merchantOrderNo`; with neither, the API returns `500105008`.
- If both are passed they must refer to the same order, otherwise the order is treated as not found and `500105054` is returned.
- The signed `requestPath` must include the query string exactly as sent, e.g. `/t-api/openapi/v1/op/openapi/fiatPayInOrderInfo?orderNo=PZPI20261010-00001`.

> Response Example

> 200 Response

```json
{
  "code": 200,
  "msg": "success",
  "data": {
    "orderNo": "PZPI20261010-00001",
    "merchantOrderNo": "B20261010000123",
    "userId": "U10023841",
    "fiatCurrency": "CNY",
    "fiatAmount": "216000.00",
    "status": "SUCCEEDED",
    "checkoutUrl": "https://pay.paypaz.com/fiat-deposit?pageId=Vq7pL2nX9sK4tR8bC1yW6zM3dF5aE0uH2jN7gG9kQ4rS8vY1oI6wT3xZc5Ld0",
    "expireAt": "1791622800000",
    "createdAt": "1791621000000",
    "proofSubmittedAt": "1791621600000",
    "settlementCurrency": "CNY",
    "feeAmount": "1080.00",
    "netCreditAmount": "214920.00",
    "completedAt": "1791624300000"
  }
}
```

#### Response Schema

Status code **200**

| Name | Type | Required | Constraint | Description |
| ------ | ----------------------- | ----- | ---- | ------------------------------------------- |
| » code | integer(int32) | false | none | none |
| » msg | string | false | none | none |
| » data | FiatPayInOrderOpenApiVO | false | none | See [**FiatPayInOrderOpenApiVO Properties**](#fiat-payin-order-vo) |

#### Error Codes

- `500105008`: neither `orderNo` nor `merchantOrderNo` was passed
- `500105054`: the order does not exist, belongs to another merchant, or the two numbers refer to different orders
- `500105010`: the API key does not have Fiat Pay-in

---

### 3.POST Query Fiat Pay-in Orders {#query-fiat-payin-order-list}

Pages through the fiat pay-in orders of the merchant that owns the API key, sorted by `createdAt` descending. The request body may be omitted.

POST /t-api/openapi/v1/op/openapi/fiatPayInOrders

> Request Body

```json
{
  "merchantOrderNo": "B20261010000123",
  "orderNo": "PZPI20261010-00001",
  "userId": "U10023841",
  "statuses": ["SUCCEEDED", "REFUNDED"],
  "createdStart": 1791532800000,
  "createdEnd": 1791619199000,
  "pageNo": 1,
  "pageSize": 20
}
```

#### QueryFiatPayInOrderRequest Properties

| Name | Type | Required | Constraint | Description |
| --------------- | -------------- | ----- | ----------- | ------------------------------------- |
| merchantOrderNo | string | false | none | Exact match |
| orderNo | string | false | none | Exact match |
| userId | string | false | none | Exact match |
| statuses | array[string] | false | See order status | Empty or omitted means all |
| createdStart | integer(int64) | false | 13-digit ms | Creation time from, inclusive. Pass together with `createdEnd` or not at all |
| createdEnd | integer(int64) | false | 13-digit ms | Creation time to, inclusive. The range must not exceed 30 days |
| pageNo | integer(int32) | false | ≥ 1 | Defaults to 1 |
| pageSize | integer(int32) | false | 1–100 | Defaults to 20 |

> Response Example

> 200 Response

```json
{
  "code": 200,
  "msg": "success",
  "data": {
    "total": "1",
    "pageNo": 1,
    "pageSize": 20,
    "list": []
  }
}
```

#### Response Schema

| Name | Type | Description |
| ------------ | ------------------------------ | ---------------------------------------- |
| » total | string | Total number of matching orders, as a decimal string |
| » pageNo | integer(int32) | Page number |
| » pageSize | integer(int32) | Page size |
| » list | array[FiatPayInOrderOpenApiVO] | Each item is the same as the single-order `data`, see [**FiatPayInOrderOpenApiVO Properties**](#fiat-payin-order-vo) |

#### Error Codes

- `500105036`: only one of `createdStart` and `createdEnd` was passed
- `500105037`: `createdStart` is later than `createdEnd`
- `500105038`: the range exceeds 30 days
- `500105039`: the time is not a 13-digit millisecond timestamp
- `500100000`: invalid page number or page size, or an unknown value in `statuses`
- `500105010`: the API key does not have Fiat Pay-in

---

### 4.Webhook {#webhook}

Configure callback URLs and subscribe to events under "Developer › Webhooks" in the merchant portal. Every enabled callback URL receives its own delivery; a URL with an event subscription only receives the subscribed events. See [**Webhook Guide**](WEBHOOK_GUIDE.md) for signing, headers and retries. In short:

| Item | Value |
| ---- | ------------------------------------------------------------------------- |
| Method | `POST`, `Content-Type: application/json` |
| Signature headers | `PAYPAZ-WEBHOOK-SIGN`, `PAYPAZ-WEBHOOK-TIMESTAMP` |
| Signed string | `payload + "\|" + timestamp`, HMAC-SHA256 then Base64. The key is the webhook public key generated in the merchant portal (one per merchant, shared by all callback URLs); without a key, requests carry no signature headers |
| Timeout | 5 seconds each for connect and read |
| Success | The response body contains `success` (case-insensitive); the HTTP status is not checked |
| Retries | Up to 6 retries after a failed first delivery (7 deliveries in total), about 1, 2, 3, 4, 5 and 6 minutes apart |

The body has only `eventType` and `data`. The common fields of `data` are `orderNo`, `merchantOrderNo`, `userId` and `fiatAmount`.

| eventType | Trigger | Extra fields |
| ----------------------------------------- | ----------------------------------------- | ---------------------------------------------------------- |
| `transaction.fiat.payin.proof_submitted` | The user submitted the proof; the order is verifying | `proofSubmittedAt` |
| `transaction.fiat.payin.appealed` | The order entered an appeal (raised by the partner) | `appealType`, `appealedAt` |
| `transaction.fiat.payin.completed` | Collection confirmed, or settled automatically after a "no abnormality / funds arrived" ruling | `settlementCurrency`, `feeAmount`, `netCreditAmount`, `completedAt` |
| `transaction.fiat.payin.refunded` | Operations ruled the order refunded | `refundAmount`, `refundedAt` |
| `transaction.fiat.payin.cancelled` | Operations cancelled a pending-payment order in the operations console | `cancelReason`, `cancelledAt` |
| `transaction.fiat.payin.failed` | Ruled that the funds did not arrive | `failReason`, `failedAt` |

**The payload format differs from the query APIs:**
- Amounts are decimal strings without trailing zeros, e.g. `"216000"`, `"1080"`; a zero fee is `"0"`.
- Times are millisecond timestamps as strings.
- The payload has no `fiatCurrency` or `status`; the event name already identifies the status.

```json
{
  "eventType": "transaction.fiat.payin.completed",
  "data": {
    "orderNo": "PZPI20261010-00001",
    "merchantOrderNo": "B20261010000123",
    "userId": "U10023841",
    "fiatAmount": "216000",
    "settlementCurrency": "CNY",
    "feeAmount": "1080",
    "netCreditAmount": "214920",
    "completedAt": "1791624300000"
  }
}
```

- **`appealType` values**: `ARRIVAL_ABNORMAL` abnormal arrival / `NOT_RECEIVED` no incoming funds found.
- **When nothing is sent**:
  - A synchronous creation rejection sends nothing. A rejected creation is different from the asynchronous terminal state "failed": the former is an error code of the create API, the latter is `transaction.fiat.payin.failed`.
  - Raising, adding materials to and closing a post-completion appeal send no events.
- **When `cancelled` is sent**: after operations cancel the order; `cancelledAt` is the actual cancellation time. Orders are never cancelled automatically when the payment deadline passes, so no event is sent for that.
- **Deduplication**: callbacks carry no event ID. Deduplicate on `orderNo + eventType`.
- **What `completed` contains**: amounts in CNY; `feeAmount` is the pay-in fee and `netCreditAmount = fiatAmount − feeAmount`. No exchange rate, partner details or partner fee.

---

### Order Status {#status}

Each order ends in exactly one irreversible terminal state. The checkout shows verifying and appealing as "Processing"; the merchant APIs and webhooks use the detailed statuses below.

| status | Terminal | Meaning |
| ----------------- | -- | -------------------------------- |
| `PENDING_PAYMENT` | | Created, waiting for the user to transfer and upload the proof |
| `VERIFYING` | | Proof submitted |
| `APPEALING` | | Under platform ruling |
| `SUCCEEDED` | Yes | Credited to the merchant's fiat account (CNY) |
| `REFUNDED` | Yes | Refunded to the original account; nothing credited to the merchant |
| `FAILED` | Yes | Funds did not arrive; no refund |
| `CANCELLED` | Yes | Cancelled by operations. Orders are not cancelled automatically when the payment deadline passes |

---

### KYC Enums {#kyc}

#### idType

| Value | Meaning |
| ---------- | ----- |
| `ID_CARD` | PRC resident identity card |
| `PASSPORT` | Passport |

#### country

| Value | Meaning |
| ---- | ---- |
| `CN` | Mainland China |
| `HK` | Hong Kong, China |
| `MO` | Macao, China |
| `TW` | Taiwan, China |

A card's country condition can currently only be `CN` or unrestricted, so customers from `HK`, `MO` and `TW` can only be assigned to cards without a country condition.

#### birthPlace (GB/T 2260) {#birth-place}

Only the 6-digit codes of the 31 provincial divisions of mainland China are accepted. Hong Kong, Macao and Taiwan codes (`810000` / `820000` / `710000`), 2-digit province codes and city-level codes are rejected as invalid parameters.

| Code | Province | Code | Province | Code | Province | Code | Province |
| -- | -- | -- | -- | -- | -- | -- | -- |
| 110000 | Beijing | 120000 | Tianjin | 130000 | Hebei | 140000 | Shanxi |
| 150000 | Inner Mongolia | 210000 | Liaoning | 220000 | Jilin | 230000 | Heilongjiang |
| 310000 | Shanghai | 320000 | Jiangsu | 330000 | Zhejiang | 340000 | Anhui |
| 350000 | Fujian | 360000 | Jiangxi | 370000 | Shandong | 410000 | Henan |
| 420000 | Hubei | 430000 | Hunan | 440000 | Guangdong | 450000 | Guangxi |
| 460000 | Hainan | 500000 | Chongqing | 510000 | Sichuan | 520000 | Guizhou |
| 530000 | Yunnan | 540000 | Tibet | 610000 | Shaanxi | 620000 | Gansu |
| 630000 | Qinghai | 640000 | Ningxia | 650000 | Xinjiang |  |  |

#### ethnicity (GB/T 3304)

| Code | Ethnicity | Code | Ethnicity | Code | Ethnicity | Code | Ethnicity |
| -- | ----- | -- | ----- | -- | ----- | -- | ---- |
| 01 | Han | 02 | Mongol | 03 | Hui | 04 | Tibetan |
| 05 | Uyghur | 06 | Miao | 07 | Yi | 08 | Zhuang |
| 09 | Buyei | 10 | Korean | 11 | Manchu | 12 | Dong |
| 13 | Yao | 14 | Bai | 15 | Tujia | 16 | Hani |
| 17 | Kazakh | 18 | Dai | 19 | Li | 20 | Lisu |
| 21 | Wa | 22 | She | 23 | Gaoshan | 24 | Lahu |
| 25 | Sui | 26 | Dongxiang | 27 | Nakhi | 28 | Jingpo |
| 29 | Kyrgyz | 30 | Tu | 31 | Daur | 32 | Mulao |
| 33 | Qiang | 34 | Blang | 35 | Salar | 36 | Maonan |
| 37 | Gelao | 38 | Xibe | 39 | Achang | 40 | Pumi |
| 41 | Tajik | 42 | Nu | 43 | Uzbek | 44 | Russian |
| 45 | Evenki | 46 | De'ang | 47 | Bonan | 48 | Yugur |
| 49 | Gin | 50 | Tatar | 51 | Derung | 52 | Oroqen |
| 53 | Hezhen | 54 | Monba | 55 | Lhoba | 56 | Jino |

---

### Error Codes {#error-codes}

Business rejections still return HTTP 200 and are distinguished by `code` in the body. When the first language in `Accept-Language` is `zh-CN`, `msg` is Chinese; otherwise it is English. `data` is `null` unless noted below. Handle errors by code and do not change the meaning of the messages.

Create, single-order query and paged query share the codes below. Do not reuse the crypto payment order codes `500105033`–`500105035`. `500105047` only appears in the deposit address API ("Meta Trader is not enabled"); fiat pay-in no longer returns it.

#### Creation Rejections {#create-rejections}

| Scenario | code | Meaning | Chinese msg | English msg |
| ---------- | ----------- | ------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------ |
| ① Duplicate order | `500105047` | Removed: the same customer can place any number of orders, so order creation no longer returns this code | — | — |
| ② Qualification mismatch | `500105048` | Among the cards of the collection partner designated in the merchant configuration, no card at all, enabled or disabled, matches the single-order amount, country, place of birth, ethnicity and age; also returned when there are no cards. An amount inside the platform range that fits no card's single-order range also gets this code | 不满足服务商要求，请联系客服。 | Does not meet the service provider's requirements. Please contact support. |
| ③ Paused, next window known | `500105049` | The matched cards are outside their service window, or the current window does not have enough quota left for this order, and a next window can be computed. `data.startTime` / `data.endTime` are `HH:mm` | 当前时段服务暂停，请于 09:00 - 17:00 再试。 | Service is paused for the current period. Please try again between 09:00 and 17:00. |
| ③ Paused, no next window | `500105049` | Same code as the row above. Without a suggested window `data` is `null` and the message differs | 当前时段服务暂停，请稍后再试。 | Service is paused for the current period. Please try again later. |
| ④ Busy | `500105050` | A creation lock (same merchant order number, same collection partner) cannot be taken within 5 seconds. No longer returned for an insufficient partner balance | 当前服务繁忙，请联系客服，稍后再试。 | The service is busy. Please contact customer support or try again later. |
| ⑤ Unavailable | `500105051` | The designated collection partner's account is disabled, its pay-in business is switched off, it has paused accepting pay-in orders or has no partner fee configured; or every qualifying card is disabled | 当前服务不可用，请联系客服 | The service is unavailable. Please contact customer support. |
| ⑥ Invalid amount | `500105052` | The amount is not a whole number, is outside the platform range 200,000–500,000, or `fiatAmount` cannot be parsed as a number. The range in the message is fixed and does not follow the cards' single-order ranges | 入金金额需为 200,000 - 500,000 CNY 之间的整数 | The deposit amount must be a whole number between 200,000 and 500,000 CNY. |
| ⑦ Not enabled | `500105053` | The merchant has no enabled fiat pay-in configuration | 服务暂未开通，请联系客服。 | Service is not available. Please contact customer support. |

#### Query and List

| code | API | Meaning | Chinese msg | English msg |
| ----------- | -- | ---------------------------------------- | -------------------- | ------------------------------------------------------------------- |
| `500105054` | Single | The order does not exist or belongs to another merchant. Also returned when both numbers are passed but refer to different orders | 订单不存在 | Order not found |
| `500105008` | Single | Neither `orderNo` nor `merchantOrderNo` was passed | 查询参数不能同时为空 | Query parameters cannot all be empty simultaneously |
| `500105036` | List | Only one of `createdStart` and `createdEnd` was passed | 开始时间和结束时间不能为空 | Order query time cannot be null |
| `500105037` | List | `createdStart` is later than `createdEnd` | 开始时间不能大于结束时间 | Start time must not be later than end time |
| `500105038` | List | The range exceeds 30 days | 开始时间与结束时间间隔不能超过30天 | The interval between start time and end time cannot exceed 30 days |
| `500105039` | List | The time is not a 13-digit millisecond timestamp | 时间格式错误，请传入正确的13位毫秒时间戳 | Invalid time format. Please enter a valid 13-digit millisecond timestamp. |

#### Authentication and General

All three APIs check these before any business logic, in this order: missing signature headers → timestamp → API key → signature → IP whitelist → scope.

| code | Meaning | Chinese msg | English msg |
| ----------- | ----------------------------------- | --------------- | ------------------------------------------------------------------------------ |
| `500105001` | Signature headers missing | 请求缺少必要的认证信息 | Request missing required authentication information |
| `500105002` | Invalid API key, including disabled keys | 无效的API Key | Invalid API Key |
| `500105003` | Signature verification failed | 签名验证失败 | Signature verification failed |
| `500105004` | Timestamp outside the receive window | 请求时间戳已过期 | Request timestamp has expired |
| `500105005` | Malformed timestamp or receive window | 无效的时间戳格式 | Invalid timestamp format |
| `500105011` | Source IP not in the API key's whitelist (an empty whitelist means no restriction) | IP不在白名单中 | IP address is not in the whitelist |
| `500105010` | The API key does not have Fiat Pay-in | 没有权限访问该API | No permission to access this API |
| `429100000` | Create API rate limit exceeded (120 per merchant per 60 seconds); the HTTP status is still 200 | 访问过于频繁，请稍候再试 | You have exceeded the request limit. Please wait a moment before trying again. |
| `500` | An internal call failed and the result is unknown. For creation, retry with the same `merchantOrderNo` or query the order | 系统异常 | System error |

#### Invalid Parameters `500100000` {#invalid-params}

`data` is `null`. Field validation messages are English field descriptions and do not follow `Accept-Language`. When several fields are invalid, the messages are joined with a comma and a space in one `msg`, in no fixed order, and one field may appear more than once. `fiatCurrency must be CNY`, the date of birth checks, the paging check and the `statuses` check run only after the other fields pass, and return one message at a time.

| API | msg | Meaning |
| -- | -------------------------------------------------------------------- | ------------------------------------------ |
| Create | `merchantOrderNo must not be blank` | Merchant order number is empty |
| Create | `merchantOrderNo length must be between 1 and 64` | Merchant order number is not 1–64 characters |
| Create | `merchantOrderNo contains invalid characters` | Contains characters outside `[A-Za-z0-9_-]` |
| Create | `userId must not be blank` | Customer ID is empty |
| Create | `userId length must be at most 64` | Customer ID exceeds 64 characters |
| Create | `fiatCurrency must not be blank` | Currency is empty |
| Create | `fiatCurrency must be CNY` | Currency is not `CNY` |
| Create | `fiatAmount must not be blank` | Amount is empty. An amount that cannot be parsed returns `500105052` instead |
| Create | `customer must not be null` | `customer` is missing |
| Create | `customer.name must not be blank` | Name is empty |
| Create | `customer.name length must be at most 64` | Name exceeds 64 characters |
| Create | `customer.idType must not be blank` | ID type is empty |
| Create | `customer.idType must be ID_CARD or PASSPORT` | ID type is neither value |
| Create | `customer.idNo must not be blank` | ID number is empty |
| Create | `customer.idNo length must be at most 64` | ID number exceeds 64 characters |
| Create | `customer.country must not be blank` | Country is empty |
| Create | `customer.country must be CN, HK, MO or TW` | Country is not one of the four values |
| Create | `customer.ethnicity is invalid` | Ethnicity is neither empty nor `01`–`56` |
| Create | `customer.dateOfBirth must be YYYY-MM-DD` | Wrong date format, or not a real date |
| Create | `customer.dateOfBirth must not be after today` | Date of birth is later than today in Asia/Shanghai |
| Create | `customer.birthPlace must be a mainland China province code (GB/T 2260)` | Place of birth is not one of the 31 codes in [**birthPlace**](#birth-place) |
| Create | `customer.birthPlace must not be blank` | Place of birth is required for this merchant but was not sent |
| Create | `returnUrl must not be blank` | Return URL is empty |
| Create | `returnUrl length must be at most 1024` | Return URL exceeds 1024 characters |
| Create | `returnUrl must start with http:// or https://` | Return URL is not an http(s) URL |
| List | `pageNo must be at least 1 and pageSize must be between 1 and 100` | Page number below 1, or page size outside 1–100 |
| List | `statuses contains an unknown value` | A status that is not one of the values in [**Order status**](#status) |
| All | `参数类型错误` / `parameter type error` | The body is not valid JSON, or a field has the wrong type. This one follows the language |
| All | `系统异常` / `System error` | Unexpected runtime error. This one follows the language |

```json
{
  "code": 500100000,
  "msg": "customer.country must be CN, HK, MO or TW",
  "data": null
}
```

---

### Amounts, Idempotency and Edge Cases {#rules}

- **Fee snapshot**: the pay-in fee configuration is locked when the order is created. Later changes only affect new orders; settlement uses the snapshot on the order.
- **Settlement**:
  - When the order succeeds, the order amount A is credited to the merchant's fiat account (CNY), and then the pay-in fee F is charged.
  - Fee F: `A × fee rate` for a percentage fee, or the configured CNY amount for a fixed fee; both kept to 2 decimals.
  - Net credit `netCreditAmount` = A − F.
- **Example**: 216,000 CNY with a 0.5% pay-in fee → `feeAmount` `1080.00`, `netCreditAmount` `214920.00`.
- **Payment deadline**: `expireAt` is only used for the checkout countdown. After it passes the order stays pending payment and the user can still upload a proof; a pending-payment order only becomes cancelled when operations cancel it.
- **Idempotency**: an order created for a `merchantOrderNo` can always be fetched again; a previous rejection is validated again with the new request. Concurrent requests are serialized by a lock on "merchant + merchant order number".
- **No duplicate check**: the same customer can place any number of orders with any merchant; orders in progress do not block a new one.
- **Checkout**:
  - The language follows the browser: Chinese for `zh*`, English otherwise; the user can switch on the page. The link carries no language parameter.
  - The checkout has no appeal entry.
  - If the signature was tampered with, the order does not exist or the page request fails, the checkout shows "invalid link" without a return-to-merchant button.
  - The page refreshes the status every 10 seconds. If the order is still processing 30 minutes after the proof was submitted, it shows a timeout notice.
  - The "Return to merchant" button appears only on terminal pages and after a processing timeout.
  - "Return to merchant" navigates the top-level window. When the checkout is embedded in an iframe with `sandbox`, allow top navigation (`allow-top-navigation`).
  - Give `checkoutUrl` only to the user of that order.
- **Appeals and supplementary materials**: appeals are raised only by the partner on orders that are verifying; merchants cannot raise appeals. While an order is under appeal, or while a post-completion appeal raised by the partner on a completed order is open, the merchant can add supplementary materials in the merchant portal under "Fiat Pay-in/Pay-out › Fiat Pay-in Records", not through these OpenAPIs.
