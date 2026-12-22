# 兑换业务接口

以下业务接口都需要通过签名认证。公共 Header 与签名算法见 [**认证 API 文档**](README.md)。商户 ID 由 API Key 识别，请求里不要传商户号。

API Key 必须勾选 **兑换**（scope 键 `fx`），否则四个接口都返回 `500105010`，不生成兑换单、不返回数据。已有的 API Key 不会自动获得这个权限，请在商户后台编辑该 Key，勾选「兑换」并保存后再调用。调用接口不需要邮箱验证码或身份验证器验证码。Webhook 按商户回调配置推送，与 API Key 的 scope 无关。

---

### 对接流程说明 {#flow}

1. 商户服务端调用接口[**询价**](#get-fx-quote)，查看当前兑换汇率与预计到账金额。这一步可选，询价结果只供参考，不锁价。
2. 商户服务端调用接口[**创建兑换单**](#create-fx-order)。Paypaz 按当时的汇率锁价，冻结支付金额，返回状态为 `PENDING_REVIEW` 的兑换单。
3. 平台审核兑换单。确认后按锁定的金额扣款并入账；拒绝则全额解冻。审核前商户可以调用接口[**撤回兑换单**](#cancel-fx-order)，撤回后同样全额解冻。
4. 兑换单进入终态时，Paypaz 推送[**Webhook**](#webhook)。回调未到时，用接口[**查询兑换单**](#query-fx-order)兜底。

```
GET getFxQuote → 返回兑换汇率与预计到账金额（可选，不锁价）
  ↓
POST createFxOrder → 锁价并冻结支付金额，返回 fxNo，状态 PENDING_REVIEW
  ↓
平台确认 → 入账，Webhook transaction.fx.completed
平台拒绝 → 全额解冻，Webhook transaction.fx.rejected
审核前 POST cancelFxOrder → 全额解冻，Webhook transaction.fx.cancelled
  ↓
下单结果不明或回调丢失时 → GET queryFxOrder 按 merchantFxNo 确认
```

**通用约定：**
- 统一响应为 `{ "code": 200, "msg": "success", "data": { } }`，`code = 200` 表示成功。业务拒绝仍是 HTTP 200，用 body 里的 `code` 区分。
- 请只按 `code` 判断结果，`msg` 只用于展示。请求头 `Accept-Language` 的首选语言为 `zh-CN` 时 `msg` 为中文，其余为英文。
- 金额是两位小数的字符串，汇率是四位小数的字符串。时间是带 `+08:00` 的 ISO 8601，精确到秒，例如 `2026-12-22T15:08:00+08:00`。
- 汇率统一表示为 1 USDT 可兑的 CNY 数量，两个方向相同。

---

### 1.GET 询价 {#get-fx-quote}

查询当前兑换汇率与预计到账金额。

GET /t-api/openapi/v1/op/openapi/getFxQuote

#### 特殊说明

- **不锁价**：询价不冻结余额，不生成兑换单，也不检查余额。实际成交以下单时锁定的汇率为准。
- **限频**：四个接口各自计算。同一商户每个接口每 60 秒最多 120 次，超出返回 `429100000`，HTTP 状态仍为 200。

#### 请求参数

| 名称        | 位置    | 类型     | 必选 | 约束                              | 说明                                   |
| --------- | ----- | ------ | -- | ------------------------------- | ------------------------------------ |
| direction | query | string | 是  | `CNY_TO_USDT` / `USDT_TO_CNY`   | 兑换方向，见[**兑换方向**](#direction)，区分大小写    |
| chainId   | query | string | 是  | `TRON` / `ETH`                  | USDT 网络，区分大小写。两个方向都要传，且须是商户已开通的网络     |
| amount    | query | string | 是  | 大于 0，整数部分最多 18 位，最多 2 位小数        | 支付金额，币种由 `direction` 决定。不要带千分位或正负号     |

```
GET /t-api/openapi/v1/op/openapi/getFxQuote?direction=CNY_TO_USDT&chainId=TRON&amount=10000
```

签名时 `requestPath` 要包含查询串，并且与实际发送的 URL 完全一致；GET 没有 body，签名里的 body 为空字符串。

> 返回示例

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

#### FxQuoteVO 属性

| 名称                | 类型     | 说明                                    |
| ----------------- | ------ | ------------------------------------- |
| direction         | string | 兑换方向                                  |
| chainId           | string | USDT 网络                               |
| fromCurrency      | string | 支付币种：`CNY` / `USDT`                   |
| fromAmount        | string | 支付金额，2 位小数                            |
| toCurrency        | string | 到账币种：`USDT` / `CNY`                   |
| rate              | string | 兑换汇率，1 USDT = `rate` CNY，4 位小数          |
| feeAmount         | string | 手续费，固定为 `0.00`                         |
| estimatedToAmount | string | 预计到账金额，2 位小数，算法见[**汇率、金额与防重**](#rules) |

#### 错误码

- `500105201`、`500105202`、`500105203`、`500105205`：不能兑换的原因，见[**业务拒绝**](#rejections)
- `500105209`：系统繁忙，请稍后重试
- `500100000`、`500105010`、`429100000`：见[**错误码**](#error-codes)

---

### 2.POST 创建兑换单 {#create-fx-order}

按当前汇率锁价，冻结支付金额，生成一张待审核的兑换单。

POST /t-api/openapi/v1/op/openapi/createFxOrder

#### 特殊说明

- **锁价**：成功响应里的 `rate`、`fromAmount`、`toAmount` 就是最终成交的汇率与金额，之后汇率变化不影响这张兑换单。
- **冻结**：下单成功后，支付账户的可用余额立即减少 `fromAmount` 并冻结。CNY → USDT 冻结法币账户（CNY），USDT → CNY 冻结代币账户所选网络的 USDT。
- **待审核期间不到账**：平台确认后才入账到目标账户。
- **防重**：同一商户的 `merchantFxNo` 唯一。重复提交返回 `500105206`，`data.fxNo` 为原兑换单号，不会再生成兑换单，也不会再次冻结，见[**商户兑换单号防重**](#idempotency)。
- **结果不明**：请求超时、返回 `500105209` 或「系统异常」时，兑换单可能已经生成。请用[**查询兑换单**](#query-fx-order)按 `merchantFxNo` 确认，**不要换新的 `merchantFxNo` 重新下单**，否则可能重复兑换。

> Body 请求参数

```json
{
  "merchantFxNo": "FX-M-0001",
  "direction": "CNY_TO_USDT",
  "chainId": "TRON",
  "amount": "10000"
}
```

#### 请求参数

| 名称   | 位置   | 类型                   | 必选 | 说明   |
| ---- | ---- | -------------------- | -- | ---- |
| body | body | CreateFxOrderRequest | 是  | none |

#### CreateFxOrderRequest 属性

| 名称           | 类型     | 必选   | 约束                            | 中文名    | 说明                                             |
| ------------ | ------ | ---- | ----------------------------- | ------ | ---------------------------------------------- |
| merchantFxNo | string | true | 1–64 位                        | 商户兑换单号 | 防重键，同一商户内唯一，区分大小写，首尾空白会被去掉。建议只用字母、数字、`-` 与 `_` |
| direction    | string | true | `CNY_TO_USDT` / `USDT_TO_CNY` | 兑换方向   | 见[**兑换方向**](#direction)，区分大小写                      |
| chainId      | string | true | `TRON` / `ETH`                | USDT 网络 | 区分大小写。CNY → USDT 时为到账网络，USDT → CNY 时为支付网络         |
| amount       | string | true | 大于 0，整数部分最多 18 位，最多 2 位小数      | 支付金额   | 币种由 `direction` 决定。不要带千分位或正负号                    |

> 返回示例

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

#### FxOrderVO 属性 {#fx-order-vo}

创建、撤回和查询返回的兑换单都是这个结构。除 `merchantFxNo` 外，没有值的字段不返回。

| 名称           | 类型             | 何时返回        | 说明                                                                    |
| ------------ | -------------- | ----------- | --------------------------------------------------------------------- |
| fxNo         | string         | 始终          | Paypaz 兑换单号，`FX` + 上海日期 + 至少 6 位当日序号，例如 `FX20261222000001`             |
| merchantFxNo | string \| null | 始终          | 商户兑换单号。商户后台发起的兑换单为 `null`                                              |
| status       | string         | 始终          | 兑换单状态，见[**兑换单状态**](#status)                                              |
| direction    | string         | 始终          | 兑换方向                                                                  |
| chainId      | string         | 始终          | USDT 网络                                                               |
| fromCurrency | string         | 始终          | 支付币种                                                                  |
| fromAmount   | string         | 始终          | 支付金额，2 位小数                                                            |
| toCurrency   | string         | 始终          | 到账币种                                                                  |
| toAmount     | string         | 始终          | 到账金额，2 位小数，下单时锁定。只有 `COMPLETED` 的兑换单实际入账                               |
| rate         | string         | 始终          | 下单时锁定的兑换汇率，1 USDT = `rate` CNY，4 位小数                                    |
| feeAmount    | string         | 始终          | 手续费，固定为 `0.00`                                                         |
| submittedAt  | string         | 始终          | 提交时间                                                                  |
| completedAt  | string         | `COMPLETED` | 平台确认兑换的时间                                                             |
| rejectReason | string         | `REJECTED`  | 平台填写的拒绝原因                                                             |
| cancelledAt  | string         | `CANCELLED` | 撤回时间                                                                  |

响应不含收款服务商、服务商报价与汇率构成。

#### 错误码

- `500105201`–`500105206`：业务拒绝，见[**业务拒绝**](#rejections)
- `500105209`：结果未知，请按 `merchantFxNo` 查询确认
- `500100000`、`500105010`、`429100000`：见[**错误码**](#error-codes)

---

### 3.POST 撤回兑换单 {#cancel-fx-order}

撤回一张待审核的兑换单，支付金额全额解冻。

POST /t-api/openapi/v1/op/openapi/cancelFxOrder

> Body 请求参数

```json
{
  "merchantFxNo": "FX-M-0001"
}
```

#### CancelFxOrderRequest 属性

| 名称           | 类型     | 必选    | 约束   | 中文名    | 说明                          |
| ------------ | ------ | ----- | ---- | ------ | --------------------------- |
| fxNo         | string | false | none | 兑换单号   | 与 `merchantFxNo` 至少传一个        |
| merchantFxNo | string | false | none | 商户兑换单号 | 与 `fxNo` 至少传一个                |

- 两个都没传返回 `500100000`；两个都传时必须指向同一张兑换单，否则按兑换单不存在处理，返回 `500105207`。
- 只有 `PENDING_REVIEW` 的兑换单可以撤回，其他状态返回 `500105208`。平台可能同时在审核，收到这个错误码时请查询该单的最新状态。
- 商户后台发起的兑换单也可以撤回，用 `fxNo` 指定。
- 撤回成功后推送 `transaction.fx.cancelled`。
- 返回 `500105209` 时撤回结果未知，请查询该单的状态。

> 返回示例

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

`data` 的字段见[**FxOrderVO 属性**](#fx-order-vo)。

#### 错误码

- `500105207`：兑换单不存在、不属于本商户，或两个单号不指向同一张兑换单
- `500105208`：兑换单不是待审核
- `500105209`：结果未知，请查询该单的状态
- `500100000`、`500105010`、`429100000`：见[**错误码**](#error-codes)

---

### 4.GET 查询兑换单 {#query-fx-order}

按兑换单号或商户兑换单号查询一张兑换单，只能查到本商户的兑换单。

GET /t-api/openapi/v1/op/openapi/queryFxOrder

#### 请求参数

| 名称           | 位置    | 类型     | 必选 | 说明                                       |
| ------------ | ----- | ------ | -- | ---------------------------------------- |
| fxNo         | query | string | 否  | Paypaz 兑换单号，与 `merchantFxNo` 至少传一个           |
| merchantFxNo | query | string | 否  | 创建兑换单时的商户兑换单号，与 `fxNo` 至少传一个                |

```
GET /t-api/openapi/v1/op/openapi/queryFxOrder?merchantFxNo=FX-M-0001
GET /t-api/openapi/v1/op/openapi/queryFxOrder?fxNo=FX20261222000001
```

- 两个都没传返回 `500100000`；两个都传时必须指向同一张兑换单，否则返回 `500105207`。
- 商户后台发起的兑换单可以按 `fxNo` 查询，返回的 `merchantFxNo` 为 `null`。
- 签名时 `requestPath` 要包含查询串，并且与实际发送的 URL 完全一致。

> 返回示例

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

`data` 的字段见[**FxOrderVO 属性**](#fx-order-vo)。

#### 错误码

- `500105207`：兑换单不存在、不属于本商户，或两个单号不指向同一张兑换单
- `500105209`：系统繁忙，请稍后重试
- `500100000`、`500105010`、`429100000`：见[**错误码**](#error-codes)

---

### 5.Webhook {#webhook}

兑换单进入终态时推送，Open API 与商户后台发起的兑换单都推送。在商户后台「开发者 › Webhooks」配置回调地址并订阅事件，签名、请求头与重试规则见 [**webhook说明**](WEBHOOK_GUIDE.md)。

**请确认已订阅**：回调地址设置了事件订阅时，需要勾选下面三个兑换事件才会收到推送，已有的回调地址不会自动加订；没有设置事件订阅的回调地址会收到全部事件。

| eventType                  | 触发                          | 额外字段                        |
| -------------------------- | --------------------------- | --------------------------- |
| `transaction.fx.completed` | 平台确认兑换，已入账                  | `completedAt`               |
| `transaction.fx.rejected`  | 平台拒绝兑换，支付金额已全额解冻            | `rejectedAt`、`rejectReason` |
| `transaction.fx.cancelled` | 商户在商户后台或经 Open API 撤回，已全额解冻 | `cancelledAt`               |

包体为 `{ "eventType": "...", "data": { } }`。`data` 的公共字段：

| 名称           | 类型             | 说明                                             |
| ------------ | -------------- | ---------------------------------------------- |
| eventId      | string         | 事件 ID（UUID），每个事件唯一，重试时不变，可用于去重                    |
| occurredAt   | string         | 事件发生时间                                         |
| fxNo         | string         | Paypaz 兑换单号                                    |
| merchantFxNo | string \| null | 商户兑换单号。商户后台发起的兑换单为 `null`                       |
| status       | string         | `COMPLETED` / `REJECTED` / `CANCELLED`          |
| direction    | string         | 兑换方向                                           |
| toCurrency   | string         | 到账币种                                           |
| toAmount     | string         | 到账金额，2 位小数。只有 `COMPLETED` 实际入账                   |

- 提交兑换单时不推送，以创建接口的响应为准。每张兑换单最多产生一个终态事件。
- 金额与时间格式和查询接口相同。支付金额与汇率请用[**查询兑换单**](#query-fx-order)获取。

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

### 兑换方向与状态 {#enums}

#### 兑换方向 direction {#direction}

| direction     | 支付账户             | 到账账户             |
| ------------- | ---------------- | ---------------- |
| `CNY_TO_USDT` | 法币账户（CNY）        | 代币账户 USDT，所选网络   |
| `USDT_TO_CNY` | 代币账户 USDT，所选网络   | 法币账户（CNY）        |

#### 兑换单状态 status {#status}

| status           | 中文  | 终态 | 含义                               |
| ---------------- | --- | -- | -------------------------------- |
| `PENDING_REVIEW` | 待审核 |    | 已锁价并冻结支付金额，等待平台审核                |
| `COMPLETED`      | 已完成 | 是  | 平台确认兑换，支付金额已扣款，到账金额已入账           |
| `REJECTED`       | 已拒绝 | 是  | 平台拒绝兑换，支付金额已全额解冻                 |
| `CANCELLED`      | 已撤回 | 是  | 商户在商户后台或经 Open API 撤回，支付金额已全额解冻 |

---

### 错误码 {#error-codes}

业务拒绝仍是 HTTP 200，用 body 的 `code` 区分。`Accept-Language` 的首选语言为 `zh-CN` 时 `msg` 为中文，其余为英文。除下面注明的情况外，`data` 为 `null`。

#### 业务拒绝 {#rejections}

| code        | 接口        | 何时返回                                                          | 中文 msg                                   | English msg                                                                                                          |
| ----------- | --------- | ------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `500105201` | 询价、创建     | 商户没有开通这个兑换方向，请联系客服开通                                          | 兑换方向未开通                                  | This exchange direction is not enabled.                                                                              |
| `500105202` | 询价、创建     | 这个方向已开通，但平台暂时无法提供兑换汇率，请稍后重试或联系客服                              | 当前暂不支持兑换                                 | Exchange is currently unavailable.                                                                                   |
| `500105203` | 询价、创建     | 商户没有开通所传 `chainId` 的 USDT 网络                                   | USDT 网络未开通                               | The USDT network is not enabled.                                                                                     |
| `500105204` | 创建        | 可用余额不足以支付 `amount`。CNY → USDT 看法币账户可用余额，USDT → CNY 看代币账户所选网络的可用余额 | 可用余额不足                                   | Insufficient available balance.                                                                                      |
| `500105205` | 询价、创建     | 支付金额太小，折算后的到账金额为 0                                            | 兑换金额过小                                   | The exchange amount is too small.                                                                                    |
| `500105206` | 创建        | `merchantFxNo` 已经有兑换单。`data.fxNo` 为原兑换单号                        | 商户兑换单号重复                                 | Duplicate merchantFxNo.                                                                                              |
| `500105207` | 撤回、查询     | 兑换单不存在，或不属于本商户。两个单号都传了但不指向同一张兑换单，同样返回此码                       | 兑换单不存在                                   | The exchange order does not exist.                                                                                   |
| `500105208` | 撤回        | 兑换单不是待审核，不能撤回                                                 | 兑换单状态已变更                                 | The exchange order status has changed.                                                                               |
| `500105209` | 全部        | 系统繁忙，或内部调用超时、失败，处理结果未知                                        | 系统繁忙或处理结果未知，下单请用 queryFxOrder 按商户兑换单号确认结果 | The system is busy or the result is unknown. For order creation, confirm the result with queryFxOrder by merchantFxNo. |

`500105206` 的响应：

```json
{
  "code": 500105206,
  "msg": "商户兑换单号重复",
  "data": { "fxNo": "FX20261222000001" }
}
```

#### 鉴权与通用

四个接口在进入业务前都会校验，先后顺序为：缺签名头 → 时间戳 → API Key → 签名 → IP 白名单 → scope。

| code        | 含义                                     | 中文 msg       | English msg                                                                    |
| ----------- | -------------------------------------- | ------------ | ------------------------------------------------------------------------------ |
| `500105001` | 缺少签名头                                  | 请求缺少必要的认证信息  | Request missing required authentication information                            |
| `500105002` | API Key 无效（含已停用的 Key）                  | 无效的API Key   | Invalid API Key                                                                |
| `500105003` | 签名校验失败                                 | 签名验证失败       | Signature verification failed                                                  |
| `500105004` | 时间戳超出接收窗口                              | 请求时间戳已过期     | Request timestamp has expired                                                  |
| `500105005` | 时间戳或接收窗口格式不对                           | 无效的时间戳格式     | Invalid timestamp format                                                       |
| `500105011` | 来源 IP 不在 API Key 的白名单中（白名单为空时不限制）       | IP不在白名单中     | IP address is not in the whitelist                                             |
| `500105010` | API Key 未勾选「兑换」                         | 没有权限访问该API   | No permission to access this API                                               |
| `429100000` | 超出限频（每商户每接口每 60 秒 120 次），HTTP 状态仍为 200  | 访问过于频繁，请稍候再试 | You have exceeded the request limit. Please wait a moment before trying again. |
| `405100000` | 请求方法不对，例如用 GET 调用 POST 接口。`msg` 固定为英文    | 见说明          | `Request method 'GET' is not supported`                                        |
| `500100000` | 参数不合法，见下表                              | 见下表          | 见下表                                                                            |

#### 参数不合法 `500100000` {#invalid-params}

字段校验类 `msg` 是英文字段说明，不随 `Accept-Language` 切换。多个字段同时不合法时，用英文逗号加空格拼在同一个 `msg` 里，顺序不固定。

| 接口    | msg                                                                                | 含义                                |
| ----- | ---------------------------------------------------------------------------------- | --------------------------------- |
| 创建    | `merchantFxNo must not be blank`                                                   | 商户兑换单号为空                          |
| 创建    | `merchantFxNo length must be between 1 and 64`                                     | 商户兑换单号超过 64 位                     |
| 询价、创建 | `direction must not be null`                                                       | 没有传兑换方向                           |
| 询价、创建 | `direction must be CNY_TO_USDT or USDT_TO_CNY`                                     | 兑换方向不是这两个值                        |
| 询价、创建 | `chainId must not be null`                                                         | 没有传 USDT 网络                       |
| 询价、创建 | `chainId must be TRON or ETH`                                                      | USDT 网络不是这两个值                     |
| 询价、创建 | `amount must not be null`                                                          | 没有传支付金额                           |
| 询价、创建 | `amount must be greater than 0 with at most 18 integer digits and 2 decimal places` | 支付金额为 0、超过 2 位小数、整数部分超过 18 位，或不是数字  |
| 撤回、查询 | `fxNo or merchantFxNo is required`                                                 | 两个单号都没有传                          |
| 全部    | `参数类型错误` / `parameter type error`                                                  | 请求体不是合法 JSON，或字段类型不对。此条随语言切换         |
| 全部    | `系统异常` / `System error`                                                            | 未知的运行时异常。此条随语言切换。创建与撤回遇到时请按 `500105209` 处理 |

---

### 汇率、金额与防重 {#rules}

- **汇率**：接口只返回最终兑换汇率，与商户后台兑换页看到的汇率相同。同一时刻的询价与下单使用同一个汇率，不随支付金额变化。
- **到账金额**：向下取整到 2 位小数。
  - CNY → USDT：`toAmount = fromAmount ÷ rate`。例如 10,000.00 CNY，汇率 7.2720 → 1,375.13 USDT。
  - USDT → CNY：`toAmount = fromAmount × rate`。例如 123.45 USDT，汇率 7.0984 → 876.29 CNY。
- **余额**：
  - CNY → USDT 使用法币账户 CNY 可用余额，与法币代付共用。
  - USDT → CNY 使用代币账户所选网络的 USDT 可用余额，不会合并其他网络的余额。
  - 可以用接口[**根据tokenId查询该商户下所有资产**](paypaz-api.md#query-user-asset)查看两个账户的余额。代币账户的余额是各网络合计，单个网络的可用余额可能更少。
- **创建时的校验顺序**：签名 → IP 白名单 → scope → 字段格式（`500100000`）→ 限频（`429100000`）→ 商户兑换单号重复（`500105206`）→ 兑换方向与报价（`500105201` / `500105202`）→ 网络（`500105203`）→ 金额过小（`500105205`）→ 余额（`500105204`）。

#### 商户兑换单号防重 {#idempotency}

- 同一商户下一个 `merchantFxNo` 只能生成一张兑换单，与兑换单状态和请求参数无关。已拒绝、已撤回的兑换单同样占用它的 `merchantFxNo`。
- 并发提交同一个 `merchantFxNo` 时只生成一张兑换单、只冻结一次，其他请求返回 `500105206` 与这张兑换单的单号。
- 创建被拒绝时没有生成兑换单，`merchantFxNo` 可以继续使用。
- 结果不明时按下面的顺序处理：
  1. 用 `queryFxOrder` 按 `merchantFxNo` 查询。查到兑换单，说明下单已成功，以返回的状态为准。
  2. 返回 `500105207`，说明还没有生成兑换单。请用**原来的** `merchantFxNo` 重新提交；如果第一次请求随后成功，这次会返回 `500105206` 与原兑换单号，不会重复兑换。
