# PayPaz Webhook 集成指南

## 1. 概述

PayPaz Webhook 系统允许您接收实时通知，了解与您的账户相关的事件，如交易成功、提现状态更新等。本指南将帮助您配置和集成 PayPaz Webhook。

## 2. 支持的 Webhook 事件

系统支持以下事件类型：

- `transaction.deposit.succeeded`: 充值成功
- `transaction.withdrawal.succeeded`: 提现成功
- `transaction.withdrawal.failed`: 提现失败
- `transaction.payinorder.expired`: 支付订单过期
- `transaction.payinorder.underpaid`: 支付订单未足额支付
- `transaction.payinorder.completed`: 支付订单完成

法币收款（代收）事件，载荷见 [法币收款 Webhook](fiat-payin.md#webhook)：

- `transaction.fiat.payin.proof_submitted`: 用户已提交付款凭证
- `transaction.fiat.payin.appealed`: 订单进入申诉
- `transaction.fiat.payin.completed`: 收款成功，已记入商户法币账户（CNY）
- `transaction.fiat.payin.refunded`: 运营裁定已退款，含运营录入的退款金额 `refundAmount`
- `transaction.fiat.payin.cancelled`: 运营取消待付款订单
- `transaction.fiat.payin.failed`: 资金未到账，订单失败

法币代付事件，载荷见 [法币代付 Webhook](fiat-payout.md#webhook)：

- `transaction.fiat.payout.accepted`: 服务商已接单
- `transaction.fiat.payout.appealed`: 订单进入申诉
- `transaction.fiat.payout.completed`: 代付成功（服务商付款完成或平台裁定成功）
- `transaction.fiat.payout.failed`: 代付失败，冻结的 CNY 已解冻
- `transaction.fiat.payout.rejected`: 服务商拒单或接单超时，冻结的 CNY 已解冻

兑换事件，商户后台与 Open API 发起的兑换单都会推送，载荷见 [兑换 Webhook](fx.md#webhook)：

- `transaction.fx.completed`: 兑换已完成（平台确认兑换并入账）
- `transaction.fx.rejected`: 兑换已拒绝（平台拒绝，冻结已解冻）
- `transaction.fx.cancelled`: 兑换已撤回（商户撤回，冻结已解冻）

## 3. Webhook 配置

### 3.1 Webhook 配置参数

在配置 Webhook 时，需要提供以下信息：

- **URL**: 接收 Webhook 通知的端点，支持 HTTP 与 HTTPS，生产环境建议使用 HTTPS
- **事件类型**: 选择要订阅的事件类型。不选表示接收全部事件。已选择事件类型的 Webhook 不会自动加订后来新增的事件（如兑换事件），需要在商户后台勾选
- **状态**: 启用/禁用 Webhook。每个启用的 URL 都会单独收到一次推送

### 3.2 安全配置

每个商户有一把 Webhook 密钥，在商户后台生成，该商户的所有 Webhook URL 共用：

- **公钥 (PubSecretKey)**: 签名密钥。PayPaz 用它计算请求签名，您用同一把密钥验签
- **私钥 (PrivSecretKey)**: 不参与 Webhook 签名

未生成密钥时，请求不带 `PAYPAZ-WEBHOOK-SIGN` 和 `PAYPAZ-WEBHOOK-TIMESTAMP` 两个请求头。

## 4. Webhook 请求格式

### 4.1 请求头

每个 Webhook 请求将包含以下头部信息：

- `Content-Type: application/json`
- `PAYPAZ-WEBHOOK-SIGN`: HMAC-SHA256 签名
- `PAYPAZ-WEBHOOK-TIMESTAMP`: 时间戳（毫秒）

### 4.2 签名验证

签名生成规则：
1. 将请求体(payload)和时间戳(timestamp)用竖线(|)连接：`payload|timestamp`
2. 使用 HMAC-SHA256 算法和 Webhook 公钥 (PubSecretKey) 对上述字符串进行签名
3. 对签名结果进行 Base64 编码

时间戳在每次投递时重新生成，因此同一事件重试时签名会变化，请求体不变。

验证签名示例代码（Java）：
```java
private boolean verifySignature(String payload, String timestamp, String signature, String secret) {
    try {
        String message = payload + "|" + timestamp;
        Mac sha256HMAC = Mac.getInstance("HmacSHA256");
        SecretKeySpec secretKey = new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256");
        sha256HMAC.init(secretKey);
        byte[] hash = sha256HMAC.doFinal(message.getBytes(StandardCharsets.UTF_8));
        String computedSignature = Base64.getEncoder().encodeToString(hash);
        return computedSignature.equals(signature);
    } catch (Exception e) {
        return false;
    }
}
```

### 4.3 请求体示例

#### 充值成功事件
```json
{
  "eventType": "transaction.deposit.succeeded",
  "data": {
    "id": "1972615389021605888",
    "fee": "0.00019999",
    "txId": "L5faafcf23774bbe5f0603c93679b545",
    "status": 1,
    "userId": "449267154",
    "orderNo": "6af6340e-553b-428e-9d3b-16398aab5cf0",
    "tokenId": "USDC",
    "quantity": "0.019999",
    "createdAt": "1759143132812",
    "netAmount": "0.01979901",
    "subUserId": "449267154253404897",
    "updatedAt": null,
    "fromAddress": "",
    "chainId": "BNB",
    "walletAddress": "0xc7b530889238fbba211683bb5632b56d60c51270"
  }
}
```
### 充值成功事件 data的 属性

|名称|类型|必选|约束|中文名|说明|
|---|---|---|---|---|---|
|id|string|false|none||充值订单ID|
|orderNo|string|false|none||订单号|
|tokenId|string|false|none||币种ID|
|chainId|string|false|none||链上币种ID|
|quantity|string|false|none||充值数量|
|fee|string|false|none||手续费|
|netAmount|string|false|none||净入账金额|
|fromAddress|string|false|none||来源地址|
|walletAddress|string|false|none||钱包地址|
|txId|string|false|none||交易ID（区块链交易哈希）|
|status|integer(int32)|false|none||充值状态： 1: 完成 已到账;|
|createdAt|string|false|none||创建时间（毫秒时间戳）|
|updatedAt|string|false|none||更新时间（毫秒时间戳）|
|userId|string|false|none||用户ID（主账号）|
|subUserId|string|false|none||子用户ID|

#### 提现成功事件
```json
{
  "eventType": "transaction.withdrawal.succeeded",
  "data": {
    "id": "1980540667704803328",
    "txId": "Lcb5fd92ed2c7427acfe4b22596d9935",
    "userId": "449267154",
    "address": "0x2c90a96735d851c6728fb6949264b88198b5dc6c",
    "tokenId": "USDC",
    "createdAt": "1761032666380",
    "subUserId": "449267154692704658",
    "updatedAt": "1761032677792",
    "arriveTime": "1761032677796",
    "statusInfo": 2,
    "chainId": "BNB",
    "totalQuantity": "0.0001",
    "transactionId": "c17976f5-e865-4924-8ed8-c47f089f54ee",
    "arriveQuantity": "0.000099",
    "clientWithdrawalId": "1212121212122222222"
  }
}
```
### 提现成功事件 data的属性

|名称|类型|必选|约束|中文名|说明|
|---|---|---|---|---|---|
|id|string|false|none||平台生成|
|clientWithdrawalId|string|false|none||客户端订单ID|
|transactionId|string|false|none||订单ID|
|tokenId|string|false|none||tokenId|
|chainId|string|false|none||链tokenId|
|userId|string|false|none||none|
|subUserId|string|false|none||企业-子用户id|
|address|string|false|none||提现地址 用户的|
|platformFee|string|false|none||手续费|
|arriveQuantity|string|false|none||实际提币数量|
|statusInfo|integer(int32)|false|none||1,提币处理  2，提币成功， 3，提币失败|
|createdAt|string|false|none||创建时间|
|updatedAt|string|false|none||更新时间|
|arriveTime|string|false|none||提现到账时间|
|totalQuantity|string|false|none||用户输入的提现数量|
|txId|string|false|none||transaction hash|

#### 支付订单过期事件
```json
{
  "eventType": "transaction.payinorder.expired",
  "data": {
    "id": 123456789,
    "payOrderNo": "P202601010001",
    "orderStatus": 4,
    "orderSource": 1,
    "tokenId": "USDT",
    "chainId": "TRON",
    "walletAddress": "TXxxx...",
    "payAmount": "10",
    "amount": "0",
    "fee": "0",
    "netAmount": "0",
    "arriveTime": 0,
    "fromAddress": null,
    "txId": null,
    "expireSeconds": 3600,
    "userId": 123456,
    "subUserId": 789012,
    "createdAt": 1700000000000,
    "updatedAt": 1700003600000
  }
}
```

#### 支付订单完成事件
```json
{
  "eventType": "transaction.payinorder.completed",
  "data": {
    "id": 123456789,
    "payOrderNo": "P202601010001",
    "orderStatus": 3,
    "orderSource": 1,
    "tokenId": "USDT",
    "chainId": "TRON",
    "walletAddress": "TXxxx...",
    "payAmount": "10",
    "amount": "10.5",
    "fee": "0.1",
    "netAmount": "10.4",
    "arriveTime": 1700003600000,
    "fromAddress": "TFromxxx...",
    "txId": "0xabc123...",
    "expireSeconds": 3600,
    "userId": 123456,
    "subUserId": 789012,
    "createdAt": 1700000000000,
    "updatedAt": 1700003600000
  }
}
```

#### 支付订单未足额支付事件
```json
{
  "eventType": "transaction.payinorder.underpaid",
  "data": {
    "id": 123456789,
    "payOrderNo": "P202601010001",
    "orderStatus": 2,
    "orderSource": 1,
    "tokenId": "USDT",
    "chainId": "TRON",
    "walletAddress": "TXxxx...",
    "payAmount": "10",
    "amount": "5",
    "fee": "0",
    "netAmount": "0",
    "arriveTime": 0,
    "fromAddress": "TFromxxx...",
    "txId": "0xdef456...",
    "expireSeconds": 3600,
    "userId": 123456,
    "subUserId": 789012,
    "createdAt": 1700000000000,
    "updatedAt": 1700001800000
  }
}
```

### 支付订单事件 data的属性

|名称|类型|必选|约束|中文名|说明|
|---|---|---|---|---|---|
|id|integer(int64)|false|none||ID|
|payOrderNo|string|false|none||支付订单号|
|orderStatus|integer(int32)|false|none||订单状态(1=处理中,2=未足额支付,3=已经完成,4=已经过期)|
|orderSource|integer(int32)|false|none||订单来源(1=broker,2=paypaz)|
|tokenId|string|false|none||tokenId|
|chainId|string|false|none||chainId|
|walletAddress|string|false|none||钱包地址|
|payAmount|string|false|none||支付金额|
|amount|string|false|none||链上金额|
|fee|string|false|none||手续费|
|netAmount|string|false|none||收到金额（扣除手续费后金额）|
|arriveTime|string|false|none||到账时间(毫秒时间戳)|
|fromAddress|string|false|none||来源地址|
|txId|string|false|none||交易ID（区块链交易哈希）|
|expireSeconds|integer(int32)|false|none||有效期(秒)|
|userId|integer(int64)|false|none||用户ID(主账号)|
|subUserId|integer(int64)|false|none||子用户ID|
|createdAt|string|false|none||创建时间(毫秒时间戳)|
|updatedAt|string|false|none||修改时间(毫秒时间戳)|

#### 兑换已完成事件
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

#### 兑换已拒绝事件（商户后台发起的兑换单）
```json
{
  "eventType": "transaction.fx.rejected",
  "data": {
    "eventId": "7c1e5b0a-2f4d-4c39-8a6e-91d0b3f5a274",
    "occurredAt": "2026-12-22T15:20:05+08:00",
    "fxNo": "FX20261222000001",
    "merchantFxNo": null,
    "status": "REJECTED",
    "direction": "CNY_TO_USDT",
    "toCurrency": "USDT",
    "toAmount": "1375.13",
    "rejectedAt": "2026-12-22T15:20:05+08:00",
    "rejectReason": "汇率波动过大"
  }
}
```

### 兑换事件 data的属性

|名称|类型|必选|约束|中文名|说明|
|---|---|---|---|---|---|
|eventId|string|true|none||事件ID（UUID），重试时不变，可用于去重|
|occurredAt|string|true|none||事件发生时间，ISO 8601（+08:00）|
|fxNo|string|true|none||Paypaz 兑换单号|
|merchantFxNo|string \| null|true|none||商户兑换单号。商户后台发起的兑换单为 null|
|status|string|true|none||COMPLETED 已完成 / REJECTED 已拒绝 / CANCELLED 已撤回|
|direction|string|true|none||CNY_TO_USDT / USDT_TO_CNY|
|toCurrency|string|true|none||到账币种|
|toAmount|string|true|none||到账金额，2 位小数。只有已完成的兑换单实际入账|
|completedAt|string|false|none||完成时间，仅 completed|
|rejectedAt|string|false|none||拒绝时间，仅 rejected|
|rejectReason|string|false|none||拒绝原因，仅 rejected|
|cancelledAt|string|false|none||撤回时间，仅 cancelled|

## 5. 重试机制

### 5.1 重试策略

- 首次投递失败后自动重试，最多再重试 6 次，连同首次共投递 7 次
- 重试间隔线性递增：第 k 次失败后约 k 分钟重试，即约 1、2、3、4、5、6 分钟
- 每次重试后，`retryCount` 会递增
- Webhook 被禁用后不再重试

### 5.2 响应要求

**http响应内容 (Body)**：响应体包含字符串 `success`（不区分大小写）即表示客户端已成功接收通知，不检查 HTTP 状态码。其他内容表示处理失败，系统将根据重试策略进行重试。

连接与读取超时各为 5 秒，超时按失败处理。

## 6. 最佳实践

1. **验证签名**: 始终验证请求签名以确保请求来自 PayPaz
2. **幂等性处理**: 实现幂等性处理逻辑，避免重复处理相同的事件
3. **超时设置**: 建议在 5 秒内响应 Webhook 请求
4. **日志记录**: 记录所有接收到的 Webhook 请求和处理结果
5. **错误处理**: 实现适当的错误处理逻辑，确保系统稳定性

## 7. 测试与调试

1. 使用测试环境进行集成测试
2. 检查 Webhook 事件日志以了解发送状态
3. 监控重试次数和失败事件

## 8. 故障排除

### 常见问题

1. **签名验证失败**
    - 检查密钥是否正确配置
    - 验证签名算法实现是否正确

2. **Webhook 未收到**
    - 检查网络连接和防火墙设置
    - 验证 Webhook URL 是否正确且可访问

3. **处理超时**
    - 确保您的服务能在 5 秒内响应
    - 考虑异步处理耗时操作

## 9. 联系支持

如遇问题，请联系 PayPaz 支持团队并提供以下信息：
- 事件ID (eventLogId)
- 时间戳
- 相关错误信息
- 您的服务器日志（如适用）
