# Exchange APIs

All of the following APIs require signature authentication. See [**Authentication API**](README.md) for the common headers and the signing algorithm. The merchant is identified by the API key; do not pass a merchant ID in the request.

The API key must have **Exchange** enabled (scope key `fx`). Otherwise all four APIs return `500105010`, no exchange order is created and no data is returned. Existing API keys do not get this permission automatically: edit the key in the merchant portal, tick "Exchange" and save before calling these APIs. The APIs do not ask for an email code or an authenticator code. Webhooks are delivered according to the merchant's webhook configuration and do not depend on the API key's scope.

---

### Integration Flow {#flow}

1. The merchant server calls [**Get Quote**](#get-fx-quote) to see the current exchange rate and the estimated amount to receive. This step is optional; a quote is for reference only and does not lock the rate.
2. The merchant server calls [**Create Exchange Order**](#create-fx-order). Paypaz locks the rate at that moment, freezes the amount to pay and returns an exchange order in `PENDING_REVIEW`.
3. The platform reviews the exchange order. If it is confirmed, the locked amounts are deducted and credited; if it is rejected, the frozen amount is released in full. Before the review the merchant can call [**Cancel Exchange Order**](#cancel-fx-order), which also releases the frozen amount in full.
4. When the exchange order reaches a terminal state, Paypaz sends a [**Webhook**](#webhook). If the callback does not arrive, fall back to [**Query Exchange Order**](#query-fx-order).

```
GET getFxQuote → exchange rate and estimated amount returned (optional, rate not locked)
  ↓
POST createFxOrder → rate locked, amount frozen, fxNo returned, status PENDING_REVIEW
  ↓
Confirmed by the platform → credited, Webhook transaction.fx.completed
Rejected by the platform → released in full, Webhook transaction.fx.rejected
POST cancelFxOrder before the review → released in full, Webhook transaction.fx.cancelled
  ↓
Unknown creation result or missing callback → GET queryFxOrder by merchantFxNo
```

**Conventions:**
- Every response is `{ "code": 200, "msg": "success", "data": { } }`; `code = 200` means success. Business rejections still return HTTP 200 and are distinguished by `code` in the body.
- Decide on `code` only; `msg` is for display. When the first language in `Accept-Language` is `zh-CN`, `msg` is Chinese; everything else gets English.
- Amounts are strings with 2 decimals and rates are strings with 4 decimals. Times are ISO 8601 with a `+08:00` offset, to the second, e.g. `2026-12-22T15:08:00+08:00`.
- A rate always means the amount of CNY for 1 USDT, in both directions.

---

### 1.GET Get Quote {#get-fx-quote}

Returns the current exchange rate and the estimated amount to receive.

GET /t-api/openapi/v1/op/openapi/getFxQuote

#### Notes

- **Rate not locked**: a quote freezes nothing, creates no exchange order and does not check the balance. The rate that applies is the one locked when the order is created.
- **Rate limit**: counted separately for each of the four APIs. At most 120 calls per merchant and API per 60 seconds; beyond that `429100000` is returned and the HTTP status is still 200.

#### Request Parameters

| Name | Location | Type | Required | Constraint | Description |
| --- | --- | --- | --- | --- | --- |
| direction | query | string | Yes | `CNY_TO_USDT` / `USDT_TO_CNY` | Exchange direction, see [**direction**](#direction). Case-sensitive |
| chainId | query | string | Yes | `TRON` / `ETH` | USDT network, case-sensitive. Required in both directions and must be a network enabled for the merchant |
| amount | query | string | Yes | Greater than 0, up to 18 integer digits and 2 decimals | Amount to pay; the currency follows from `direction`. No thousands separators or signs |

```
GET /t-api/openapi/v1/op/openapi/getFxQuote?direction=CNY_TO_USDT&chainId=TRON&amount=10000
```

When signing, `requestPath` must include the query string and be identical to the URL actually sent. A GET request has no body, so the body in the signature is an empty string.

> Response Example

> 200 Response

```json
{
  "code": 200,
  "msg": "success",
  "data": {
    "direction": "CNY_TO_USDT",
    "chainId": "TRON",
    "fromCurrency": "CNY",
    "fromAmount": "10000.00",
    "toCurrency": "USDT",
    "rate": "7.2720",
    "feeAmount": "0.00",
    "estimatedToAmount": "1375.13"
  }
}
```

#### FxQuoteVO Properties

| Name | Type | Description |
| --- | --- | --- |
| direction | string | Exchange direction |
| chainId | string | USDT network |
| fromCurrency | string | Currency to pay: `CNY` / `USDT` |
| fromAmount | string | Amount to pay, 2 decimals |
| toCurrency | string | Currency to receive: `USDT` / `CNY` |
| rate | string | Exchange rate, 1 USDT = `rate` CNY, 4 decimals |
| feeAmount | string | Fee, always `0.00` |
| estimatedToAmount | string | Estimated amount to receive, 2 decimals; see [**Rate, amounts and duplicate protection**](#rules) for the calculation |

#### Error Codes

- `500105201`, `500105202`, `500105203`, `500105205`: why the exchange is not possible, see [**Business rejections**](#rejections)
- `500105209`: the system is busy, retry later
- `500100000`, `500105010`, `429100000`: see [**Error Codes**](#error-codes)

---

### 2.POST Create Exchange Order {#create-fx-order}

Locks the current rate, freezes the amount to pay and creates an exchange order that waits for review.

POST /t-api/openapi/v1/op/openapi/createFxOrder

#### Notes

- **Locked rate**: `rate`, `fromAmount` and `toAmount` in the success response are the final rate and amounts. Later rate changes do not affect this exchange order.
- **Freezing**: on success the available balance of the paying account immediately drops by `fromAmount`, which is frozen. CNY → USDT freezes the fiat account (CNY); USDT → CNY freezes USDT on the chosen network in the token account.
- **Nothing is credited while pending review**: the receiving account is credited only after the platform confirms.
- **Duplicate protection**: `merchantFxNo` is unique per merchant. Submitting it again returns `500105206` with the original exchange order number in `data.fxNo`; no new order is created and nothing is frozen again. See [**Duplicate protection by merchantFxNo**](#idempotency).
- **Unknown result**: if the request times out, or returns `500105209` or `System error`, the exchange order may already exist. Check it with [**Query Exchange Order**](#query-fx-order) by `merchantFxNo`. **Do not place the order again with a new `merchantFxNo`**, or you may exchange twice.

> Request Body

```json
{
  "merchantFxNo": "FX-M-0001",
  "direction": "CNY_TO_USDT",
  "chainId": "TRON",
  "amount": "10000"
}
```

#### Request Parameters

| Name | Location | Type | Required | Description |
| --- | --- | --- | --- | --- |
| body | body | CreateFxOrderRequest | Yes | none |

#### CreateFxOrderRequest Properties

| Name | Type | Required | Constraint | Description |
| --- | --- | --- | --- | --- |
| merchantFxNo | string | true | 1–64 characters | Merchant exchange order number and duplicate-protection key. Unique per merchant, case-sensitive; leading and trailing whitespace is removed. Letters, digits, `-` and `_` are recommended |
| direction | string | true | `CNY_TO_USDT` / `USDT_TO_CNY` | See [**direction**](#direction). Case-sensitive |
| chainId | string | true | `TRON` / `ETH` | USDT network, case-sensitive. The receiving network for CNY → USDT and the paying network for USDT → CNY |
| amount | string | true | Greater than 0, up to 18 integer digits and 2 decimals | Amount to pay; the currency follows from `direction`. No thousands separators or signs |

> Response Example

> 200 Response

```json
{
  "code": 200,
  "msg": "success",
  "data": {
    "fxNo": "FX20261222000001",
    "merchantFxNo": "FX-M-0001",
    "status": "PENDING_REVIEW",
    "direction": "CNY_TO_USDT",
    "chainId": "TRON",
    "fromCurrency": "CNY",
    "fromAmount": "10000.00",
    "toCurrency": "USDT",
    "toAmount": "1375.13",
    "rate": "7.2720",
    "feeAmount": "0.00",
    "submittedAt": "2026-12-22T15:08:00+08:00"
  }
}
```

#### FxOrderVO Properties {#fx-order-vo}

Create, cancel and query all return this structure. Except for `merchantFxNo`, fields without a value are omitted.

| Name | Type | Returned when | Description |
| --- | --- | --- | --- |
| fxNo | string | Always | Paypaz exchange order number: `FX` + Shanghai date + daily sequence of at least 6 digits, e.g. `FX20261222000001` |
| merchantFxNo | string \| null | Always | Merchant exchange order number; `null` for exchange orders created in the merchant portal |
| status | string | Always | Exchange order status, see [**status**](#status) |
| direction | string | Always | Exchange direction |
| chainId | string | Always | USDT network |
| fromCurrency | string | Always | Currency to pay |
| fromAmount | string | Always | Amount to pay, 2 decimals |
| toCurrency | string | Always | Currency to receive |
| toAmount | string | Always | Amount to receive, 2 decimals, locked on creation. Only a `COMPLETED` exchange order is actually credited |
| rate | string | Always | Exchange rate locked on creation, 1 USDT = `rate` CNY, 4 decimals |
| feeAmount | string | Always | Fee, always `0.00` |
| submittedAt | string | Always | Submission time |
| completedAt | string | `COMPLETED` | When the platform confirmed the exchange |
| rejectReason | string | `REJECTED` | Rejection reason entered by the platform |
| cancelledAt | string | `CANCELLED` | Cancellation time |

The response contains no collection partner, partner quote or rate breakdown.

#### Error Codes

- `500105201`–`500105206`: business rejections, see [**Business rejections**](#rejections)
- `500105209`: unknown result, query by `merchantFxNo` to confirm
- `500100000`, `500105010`, `429100000`: see [**Error Codes**](#error-codes)

---

### 3.POST Cancel Exchange Order {#cancel-fx-order}

Cancels an exchange order that is pending review and releases the frozen amount in full.

POST /t-api/openapi/v1/op/openapi/cancelFxOrder

> Request Body

```json
{
  "merchantFxNo": "FX-M-0001"
}
```

#### CancelFxOrderRequest Properties

| Name | Type | Required | Constraint | Description |
| --- | --- | --- | --- | --- |
| fxNo | string | false | none | Exchange order number. Pass at least one of `fxNo` and `merchantFxNo` |
| merchantFxNo | string | false | none | Merchant exchange order number. Pass at least one of `fxNo` and `merchantFxNo` |

- Passing neither returns `500100000`. If both are passed they must refer to the same exchange order; otherwise it is treated as not found and `500105207` is returned.
- Only a `PENDING_REVIEW` exchange order can be cancelled; any other status returns `500105208`. The platform may be reviewing the order at the same time, so query its latest status when you receive this code.
- Exchange orders created in the merchant portal can be cancelled as well, by `fxNo`.
- A successful cancellation sends `transaction.fx.cancelled`.
- `500105209` means the result of the cancellation is unknown; query the status of the exchange order.

> Response Example

> 200 Response

```json
{
  "code": 200,
  "msg": "success",
  "data": {
    "fxNo": "FX20261222000001",
    "merchantFxNo": "FX-M-0001",
    "status": "CANCELLED",
    "direction": "CNY_TO_USDT",
    "chainId": "TRON",
    "fromCurrency": "CNY",
    "fromAmount": "10000.00",
    "toCurrency": "USDT",
    "toAmount": "1375.13",
    "rate": "7.2720",
    "feeAmount": "0.00",
    "submittedAt": "2026-12-22T15:08:00+08:00",
    "cancelledAt": "2026-12-22T15:12:30+08:00"
  }
}
```

See [**FxOrderVO Properties**](#fx-order-vo) for the fields of `data`.

#### Error Codes

- `500105207`: the exchange order does not exist, does not belong to this merchant, or the two numbers refer to different exchange orders
- `500105208`: the exchange order is not pending review
- `500105209`: unknown result, query the status of the exchange order
- `500100000`, `500105010`, `429100000`: see [**Error Codes**](#error-codes)

---

### 4.GET Query Exchange Order {#query-fx-order}

Returns one exchange order by exchange order number or merchant exchange order number. Only the merchant's own exchange orders can be queried.

GET /t-api/openapi/v1/op/openapi/queryFxOrder

#### Request Parameters

| Name | Location | Type | Required | Description |
| --- | --- | --- | --- | --- |
| fxNo | query | string | No | Paypaz exchange order number. Pass at least one of `fxNo` and `merchantFxNo` |
| merchantFxNo | query | string | No | The merchant exchange order number used on creation. Pass at least one of `fxNo` and `merchantFxNo` |

```
GET /t-api/openapi/v1/op/openapi/queryFxOrder?merchantFxNo=FX-M-0001
GET /t-api/openapi/v1/op/openapi/queryFxOrder?fxNo=FX20261222000001
```

- Passing neither returns `500100000`. If both are passed they must refer to the same exchange order; otherwise `500105207` is returned.
- Exchange orders created in the merchant portal can be queried by `fxNo`; their `merchantFxNo` is `null`.
- When signing, `requestPath` must include the query string and be identical to the URL actually sent.

> Response Example

> 200 Response

```json
{
  "code": 200,
  "msg": "success",
  "data": {
    "fxNo": "FX20261222000001",
    "merchantFxNo": "FX-M-0001",
    "status": "COMPLETED",
    "direction": "CNY_TO_USDT",
    "chainId": "TRON",
    "fromCurrency": "CNY",
    "fromAmount": "10000.00",
    "toCurrency": "USDT",
    "toAmount": "1375.13",
    "rate": "7.2720",
    "feeAmount": "0.00",
    "submittedAt": "2026-12-22T15:08:00+08:00",
    "completedAt": "2026-12-22T15:20:05+08:00"
  }
}
```

See [**FxOrderVO Properties**](#fx-order-vo) for the fields of `data`.

#### Error Codes

- `500105207`: the exchange order does not exist, does not belong to this merchant, or the two numbers refer to different exchange orders
- `500105209`: the system is busy, retry later
- `500100000`, `500105010`, `429100000`: see [**Error Codes**](#error-codes)

---

### 5.Webhook {#webhook}

Sent when an exchange order reaches a terminal state, for exchange orders created through the Open API and in the merchant portal alike. Configure the callback URL and subscribe to events under "Developer › Webhooks" in the merchant portal; see the [**Webhook Guide**](WEBHOOK_GUIDE.md) for the signature, headers and retry rules.

**Check your subscription**: if a callback URL has an event subscription, the three exchange events below must be ticked for it to receive them. Existing callback URLs are not subscribed automatically. A callback URL without an event subscription receives all events.

| eventType | Trigger | Extra fields |
| --- | --- | --- |
| `transaction.fx.completed` | Confirmed by the platform and credited | `completedAt` |
| `transaction.fx.rejected` | Rejected by the platform; the frozen amount was released in full | `rejectedAt`, `rejectReason` |
| `transaction.fx.cancelled` | Cancelled by the merchant in the merchant portal or through the Open API; the frozen amount was released in full | `cancelledAt` |

The body is `{ "eventType": "...", "data": { } }`. Common fields of `data`:

| Name | Type | Description |
| --- | --- | --- |
| eventId | string | Event ID (UUID), unique per event and unchanged on retries; use it for deduplication |
| occurredAt | string | When the event happened |
| fxNo | string | Paypaz exchange order number |
| merchantFxNo | string \| null | Merchant exchange order number; `null` for exchange orders created in the merchant portal |
| status | string | `COMPLETED` / `REJECTED` / `CANCELLED` |
| direction | string | Exchange direction |
| toCurrency | string | Currency to receive |
| toAmount | string | Amount to receive, 2 decimals. Only `COMPLETED` is actually credited |

- Creating an exchange order sends no event; rely on the response of the create API. Each exchange order produces at most one terminal event.
- Amounts and times use the same format as the query API. Use [**Query Exchange Order**](#query-fx-order) for the amount paid and the rate.

```json
{
  "eventType": "transaction.fx.completed",
  "data": {
    "eventId": "7c1e5b0a-2f4d-4c39-8a6e-91d0b3f5a274",
    "occurredAt": "2026-12-22T15:20:05+08:00",
    "fxNo": "FX20261222000001",
    "merchantFxNo": "FX-M-0001",
    "status": "COMPLETED",
    "direction": "CNY_TO_USDT",
    "toCurrency": "USDT",
    "toAmount": "1375.13",
    "completedAt": "2026-12-22T15:20:05+08:00"
  }
}
```

---

### Directions and Statuses {#enums}

#### direction {#direction}

| direction | Paying account | Receiving account |
| --- | --- | --- |
| `CNY_TO_USDT` | Fiat account (CNY) | Token account, USDT on the chosen network |
| `USDT_TO_CNY` | Token account, USDT on the chosen network | Fiat account (CNY) |

#### status {#status}

| status | Terminal | Meaning |
| --- | --- | --- |
| `PENDING_REVIEW` | | Rate locked and amount frozen, waiting for the platform's review |
| `COMPLETED` | Yes | Confirmed by the platform; the amount to pay was deducted and the amount to receive was credited |
| `REJECTED` | Yes | Rejected by the platform; the frozen amount was released in full |
| `CANCELLED` | Yes | Cancelled by the merchant in the merchant portal or through the Open API; the frozen amount was released in full |

---

### Error Codes {#error-codes}

Business rejections still return HTTP 200 and are distinguished by `code` in the body. When the first language in `Accept-Language` is `zh-CN`, `msg` is Chinese; everything else gets English. Unless noted below, `data` is `null`.

#### Business rejections {#rejections}

| code | API | When it is returned | 中文 msg | English msg |
| --- | --- | --- | --- | --- |
| `500105201` | Quote, Create | This exchange direction is not enabled for the merchant. Contact support to enable it | 兑换方向未开通 | This exchange direction is not enabled. |
| `500105202` | Quote, Create | The direction is enabled, but the platform cannot offer an exchange rate at the moment. Retry later or contact support | 当前暂不支持兑换 | Exchange is currently unavailable. |
| `500105203` | Quote, Create | The USDT network in `chainId` is not enabled for the merchant | USDT 网络未开通 | The USDT network is not enabled. |
| `500105204` | Create | The available balance cannot cover `amount`. CNY → USDT looks at the fiat account; USDT → CNY looks at the chosen network in the token account | 可用余额不足 | Insufficient available balance. |
| `500105205` | Quote, Create | The amount to pay is so small that the amount to receive is 0 | 兑换金额过小 | The exchange amount is too small. |
| `500105206` | Create | `merchantFxNo` already has an exchange order; `data.fxNo` is the original exchange order number | 商户兑换单号重复 | Duplicate merchantFxNo. |
| `500105207` | Cancel, Query | The exchange order does not exist or does not belong to this merchant. Also returned when both numbers are passed but refer to different exchange orders | 兑换单不存在 | The exchange order does not exist. |
| `500105208` | Cancel | The exchange order is not pending review and cannot be cancelled | 兑换单状态已变更 | The exchange order status has changed. |
| `500105209` | All | The system is busy, or an internal call timed out or failed and the result is unknown | 系统繁忙或处理结果未知，下单请用 queryFxOrder 按商户兑换单号确认结果 | The system is busy or the result is unknown. For order creation, confirm the result with queryFxOrder by merchantFxNo. |

Response of `500105206`:

```json
{
  "code": 500105206,
  "msg": "Duplicate merchantFxNo.",
  "data": { "fxNo": "FX20261222000001" }
}
```

#### Authentication and general

All four APIs run these checks before any business logic, in this order: missing signature headers → timestamp → API key → signature → IP whitelist → scope.

| code | Meaning | 中文 msg | English msg |
| --- | --- | --- | --- |
| `500105001` | Signature headers are missing | 请求缺少必要的认证信息 | Request missing required authentication information |
| `500105002` | Invalid API key, including disabled keys | 无效的API Key | Invalid API Key |
| `500105003` | Signature check failed | 签名验证失败 | Signature verification failed |
| `500105004` | Timestamp outside the receive window | 请求时间戳已过期 | Request timestamp has expired |
| `500105005` | Malformed timestamp or receive window | 无效的时间戳格式 | Invalid timestamp format |
| `500105011` | Source IP is not on the API key's whitelist (an empty whitelist means no restriction) | IP不在白名单中 | IP address is not in the whitelist |
| `500105010` | The API key does not have Exchange enabled | 没有权限访问该API | No permission to access this API |
| `429100000` | Rate limit exceeded (120 per merchant and API per 60 seconds); the HTTP status is still 200 | 访问过于频繁，请稍候再试 | You have exceeded the request limit. Please wait a moment before trying again. |
| `405100000` | Wrong request method, e.g. calling a POST API with GET. `msg` is always English | See the English msg | `Request method 'GET' is not supported` |
| `500100000` | Invalid parameters, see the table below | See below | See below |

#### Invalid parameters `500100000` {#invalid-params}

For field validation, `msg` is an English field description and does not follow `Accept-Language`. When several fields are invalid at once, the messages are joined with a comma and a space in one `msg`, in no fixed order.

| API | msg | Meaning |
| --- | --- | --- |
| Create | `merchantFxNo must not be blank` | The merchant exchange order number is empty |
| Create | `merchantFxNo length must be between 1 and 64` | The merchant exchange order number is longer than 64 characters |
| Quote, Create | `direction must not be null` | No exchange direction |
| Quote, Create | `direction must be CNY_TO_USDT or USDT_TO_CNY` | The direction is not one of these two values |
| Quote, Create | `chainId must not be null` | No USDT network |
| Quote, Create | `chainId must be TRON or ETH` | The USDT network is not one of these two values |
| Quote, Create | `amount must not be null` | No amount |
| Quote, Create | `amount must be greater than 0 with at most 18 integer digits and 2 decimal places` | The amount is 0, has more than 2 decimals or more than 18 integer digits, or is not a number |
| Cancel, Query | `fxNo or merchantFxNo is required` | Neither number was passed |
| All | `参数类型错误` / `parameter type error` | The body is not valid JSON or a field has the wrong type. This message follows the language |
| All | `系统异常` / `System error` | Unknown runtime exception. This message follows the language. On create and cancel, treat it like `500105209` |

---

### Rate, Amounts and Duplicate Protection {#rules}

- **Rate**: the APIs return the final exchange rate only, the same one shown on the Exchange page of the merchant portal. A quote and an order placed at the same moment use the same rate, whatever the amount.
- **Amount to receive**: rounded down to 2 decimals.
  - CNY → USDT: `toAmount = fromAmount ÷ rate`. For example 10,000.00 CNY at 7.2720 → 1,375.13 USDT.
  - USDT → CNY: `toAmount = fromAmount × rate`. For example 123.45 USDT at 7.0984 → 876.29 CNY.
- **Balance**:
  - CNY → USDT uses the available CNY in the fiat account, shared with fiat pay-out.
  - USDT → CNY uses the available USDT on the chosen network in the token account; balances on other networks are not combined.
  - Use [**Query Assets by tokenId**](paypaz-api.md#query-user-asset) to see the balance of both accounts. The token account balance there is the total across networks, so a single network may have less available.
- **Validation order on creation**: signature → IP whitelist → scope → field format (`500100000`) → rate limit (`429100000`) → duplicate `merchantFxNo` (`500105206`) → direction and rate (`500105201` / `500105202`) → network (`500105203`) → amount too small (`500105205`) → balance (`500105204`).

#### Duplicate protection by merchantFxNo {#idempotency}

- One `merchantFxNo` can create only one exchange order per merchant, whatever the order status and the request parameters. Rejected and cancelled exchange orders keep their `merchantFxNo` as well.
- When the same `merchantFxNo` is submitted concurrently, only one exchange order is created and the amount is frozen once; the other requests return `500105206` with the number of that exchange order.
- If creation is rejected, no exchange order is created and the `merchantFxNo` can still be used.
- When the result is unknown, proceed in this order:
  1. Query by `merchantFxNo` with `queryFxOrder`. If an exchange order is returned, the creation succeeded; go by the returned status.
  2. If `500105207` is returned, no exchange order exists yet. Submit again with the **original** `merchantFxNo`. If the first request succeeds later, this one returns `500105206` with the original exchange order number, so you never exchange twice.
