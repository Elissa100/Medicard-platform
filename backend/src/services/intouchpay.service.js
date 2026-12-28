import crypto from "node:crypto";
import prisma from "../config/database.js";

const SANDBOX_BASE_URL =
  "https://developer.intouchpay.co.rw/api/v1/sandbox";
const PRODUCTION_BASE_URL =
  "https://www.intouchpay.co.rw/api";

const mapGatewayStatus = (data, defaultStatus = "PENDING") => {
  const code = data?.responsecode !== undefined ? String(data.responsecode) : "";
  const statusText = String(data?.status || "").trim().toLowerCase();
  if (code === "01" || code === "2001") return "COMPLETED";
  if (code === "1000" || statusText === "pending") return "PENDING";
  if (
    data?.success === false ||
    ["failed", "cancelled", "expired"].includes(statusText) ||
    (code && code !== "1000")
  ) {
    return "FAILED";
  }
  return defaultStatus;
};

const safeRecordGatewayTx = async (data) => {
  if (!process.env.DATABASE_URL || !data?.requestTransactionId) return;
  try {
    await prisma.gatewayTransactionLog.upsert({
      where: { requestTransactionId: String(data.requestTransactionId) },
      update: {
        ...(data.gatewayTransactionId ? { gatewayTransactionId: String(data.gatewayTransactionId) } : {}),
        ...(data.referenceNo ? { referenceNo: String(data.referenceNo) } : {}),
        ...(data.telco ? { telco: String(data.telco) } : {}),
        ...(data.status ? { status: data.status } : {}),
        ...(data.responseCode !== undefined && data.responseCode !== null
          ? { responseCode: String(data.responseCode) }
          : {}),
        ...(data.statusMessage ? { statusMessage: String(data.statusMessage) } : {}),
        ...(data.rawResponse ? { rawResponse: data.rawResponse } : {}),
      },
      create: {
        provider: "INTOUCHPAY",
        type: data.type || "COLLECTION",
        direction: data.direction || "IN",
        requestTransactionId: String(data.requestTransactionId),
        gatewayTransactionId: data.gatewayTransactionId ? String(data.gatewayTransactionId) : null,
        referenceNo: data.referenceNo ? String(data.referenceNo) : null,
        amount: Number(data.amount) || 0,
        currency: "RWF",
        phone: data.phone ? String(data.phone) : null,
        telco: data.telco ? String(data.telco) : null,
        status: data.status || "PENDING",
        responseCode: data.responseCode !== undefined && data.responseCode !== null
          ? String(data.responseCode)
          : null,
        statusMessage: data.statusMessage ? String(data.statusMessage) : null,
        initiatedBy: data.initiatedBy || "system",
        actorId: data.actorId || null,
        source: data.source || "GATEWAY_API",
        reason: data.reason || null,
        rawResponse: data.rawResponse || null,
      },
    });
  } catch (err) {
    console.warn("[IntouchPay] Failed to record GatewayTransactionLog:", err.message);
  }
};

const getIntouchConfig = () => {
  const environment =
    process.env.INTOUCH_ENV || "sandbox";

  const baseUrl = (
    process.env.INTOUCH_BASE_URL ||
    (environment === "production"
      ? PRODUCTION_BASE_URL
      : SANDBOX_BASE_URL)
  ).replace(/\/+$/, "");

  const username =
    process.env.INTOUCH_USERNAME || "";
  const accountNo =
    process.env.INTOUCH_ACCOUNT_NO || "";
  const partnerPassword =
    process.env.INTOUCH_PARTNER_PASSWORD || "";
  const callbackUrl =
    process.env.INTOUCH_CALLBACK_URL || "";

  if (!username || !accountNo || !partnerPassword) {
    const error = new Error(
      "Missing IntouchPay credentials (INTOUCH_USERNAME, INTOUCH_ACCOUNT_NO, INTOUCH_PARTNER_PASSWORD)"
    );
    error.statusCode = 503;
    throw error;
  }

  return {
    environment,
    baseUrl,
    username,
    accountNo,
    partnerPassword,
    callbackUrl,
  };
};

export const getUtcTimestamp = (date = new Date()) => {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    String(date.getUTCFullYear()) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds())
  );
};

export const generatePasswordHash = ({
  username,
  accountNo,
  partnerPassword,
  timestamp,
}) => {
  const raw = `${username}${accountNo}${partnerPassword}${timestamp}`;
  return crypto
    .createHash("sha256")
    .update(raw, "utf8")
    .digest("hex");
};

const createAuthPayload = () => {
  const config = getIntouchConfig();
  const timestamp = getUtcTimestamp();
  const password = generatePasswordHash({
    username: config.username,
    accountNo: config.accountNo,
    partnerPassword: config.partnerPassword,
    timestamp,
  });

  return {
    config,
    auth: {
      username: config.username,
      accountno: config.accountNo,
      timestamp,
      password,
    },
  };
};

const postIntouch = async (endpoint, payload) => {
  const { config, auth } = createAuthPayload();
  const url = `${config.baseUrl}${endpoint}`;

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(15000),
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...auth,
        ...payload,
      }),
    });
  } catch (err) {
    const error = new Error(
      "Unable to reach IntouchPay. Please try again."
    );
    error.statusCode = 502;
    error.cause = err;
    throw error;
  }

  const rawText = await response.text();
  let data;

  try {
    data = JSON.parse(rawText);
  } catch {
    data = { raw: rawText };
  }

  if (!response.ok) {
    const error = new Error(
      typeof data?.message === "string"
        ? data.message
        : `IntouchPay request failed with status ${response.status}`
    );
    error.statusCode = response.status >= 400 && response.status < 500 ? 400 : 502;
    error.details = data;
    throw error;
  }

  return data;
};

/*
|--------------------------------------------------------------------------
| CHECK ACCOUNT BALANCE
|--------------------------------------------------------------------------
*/

export const getBalance = async () => {
  return postIntouch("/getbalance/", {});
};

/*
|--------------------------------------------------------------------------
| REQUEST PAYMENT (C2B PULL)
|--------------------------------------------------------------------------
*/

export const requestPayment = async ({
  amount,
  mobilePhone,
  requestTransactionId,
  callbackUrl,
  meta = {},
}) => {
  const numericAmount = Number(amount);

  if (!Number.isFinite(numericAmount) || numericAmount < 100) {
    const error = new Error(
      "amount must be a number of at least 100 RWF"
    );
    error.statusCode = 400;
    throw error;
  }

  if (!mobilePhone) {
    const error = new Error("mobilePhone is required");
    error.statusCode = 400;
    throw error;
  }

  const { config } = createAuthPayload();
  const resolvedCallbackUrl = callbackUrl || config.callbackUrl;

  if (!resolvedCallbackUrl) {
    const error = new Error(
      "callbackUrl is required (or set INTOUCH_CALLBACK_URL)"
    );
    error.statusCode = 400;
    throw error;
  }

  const txRef =
    requestTransactionId ||
    `MC-PAY-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

  try {
    const data = await postIntouch("/requestpayment/", {
      amount: numericAmount,
      mobilephone: String(mobilePhone).trim(),
      requesttransactionid: txRef,
      callbackurl: resolvedCallbackUrl,
    });

    await safeRecordGatewayTx({
      type: "COLLECTION",
      direction: "IN",
      requestTransactionId: txRef,
      gatewayTransactionId: data?.transactionid,
      amount: numericAmount,
      phone: String(mobilePhone).trim(),
      telco: data?.provider?.code || data?.provider?.name || null,
      status: mapGatewayStatus(data, "PENDING"),
      responseCode: data?.responsecode,
      statusMessage: typeof data?.message === "string" ? data.message : data?.status,
      initiatedBy: meta.initiatedBy || "system",
      actorId: meta.actorId || null,
      source: meta.source || "GATEWAY_API",
      reason: meta.reason || "Mobile Money collection",
      rawResponse: data,
    });

    return data;
  } catch (err) {
    await safeRecordGatewayTx({
      type: "COLLECTION",
      direction: "IN",
      requestTransactionId: txRef,
      amount: numericAmount,
      phone: String(mobilePhone).trim(),
      status: "FAILED",
      statusMessage: err.message,
      initiatedBy: meta.initiatedBy || "system",
      actorId: meta.actorId || null,
      source: meta.source || "GATEWAY_API",
      reason: meta.reason || "Mobile Money collection",
      rawResponse: err.details || { error: err.message },
    });
    throw err;
  }
};

/*
|--------------------------------------------------------------------------
| GET TRANSACTION STATUS
|--------------------------------------------------------------------------
*/

export const getTransactionStatus = async ({
  requestTransactionId,
  transactionId,
}) => {
  if (!requestTransactionId || !transactionId) {
    const error = new Error(
      "requestTransactionId and transactionId are required"
    );
    error.statusCode = 400;
    throw error;
  }

  const data = await postIntouch("/gettransactionstatus/", {
    requesttransactionid: String(requestTransactionId),
    transactionid: String(transactionId),
  });

  const mappedStatus = mapGatewayStatus(data, null);
  if (mappedStatus && process.env.DATABASE_URL) {
    try {
      await prisma.gatewayTransactionLog.updateMany({
        where: { requestTransactionId: String(requestTransactionId) },
        data: {
          status: mappedStatus,
          responseCode: data?.responsecode !== undefined ? String(data.responsecode) : undefined,
          statusMessage: typeof data?.message === "string" ? data.message : data?.status,
        },
      });
    } catch {
      // Ignore if log row doesn't exist
    }
  }

  return data;
};

/*
|--------------------------------------------------------------------------
| SEND DEPOSIT (B2C DISBURSEMENT)
|--------------------------------------------------------------------------
*/

export const requestDeposit = async ({
  amount,
  mobilePhone,
  requestTransactionId,
  callbackUrl,
  reason = "MedCard disbursement",
  withdrawCharge = 1,
  sid = 1,
  meta = {},
}) => {
  const numericAmount = Number(amount);

  if (!Number.isFinite(numericAmount) || numericAmount < 100) {
    const error = new Error(
      "amount must be a number of at least 100 RWF"
    );
    error.statusCode = 400;
    throw error;
  }

  if (!mobilePhone) {
    const error = new Error("mobilePhone is required");
    error.statusCode = 400;
    throw error;
  }

  const { config } = createAuthPayload();
  const resolvedCallbackUrl = callbackUrl || config.callbackUrl;
  const txRef =
    requestTransactionId ||
    `MC-DEP-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

  try {
    const data = await postIntouch("/requestdeposit/", {
      amount: numericAmount,
      mobilephone: String(mobilePhone).trim(),
      requesttransactionid: txRef,
      ...(resolvedCallbackUrl ? { callbackurl: resolvedCallbackUrl } : {}),
      reason,
      withdrawcharge: withdrawCharge,
      sid,
    });

    await safeRecordGatewayTx({
      type: "DISBURSEMENT",
      direction: "OUT",
      requestTransactionId: txRef,
      gatewayTransactionId: data?.transactionid,
      referenceNo: data?.referenceid || data?.referenceno,
      amount: numericAmount,
      phone: String(mobilePhone).trim(),
      telco: data?.provider?.code || data?.provider?.name || null,
      status: mapGatewayStatus(data, "PENDING"),
      responseCode: data?.responsecode,
      statusMessage: data?.statusdesc || data?.status || (typeof data?.message === "string" ? data.message : null),
      initiatedBy: meta.initiatedBy || "system",
      actorId: meta.actorId || null,
      source: meta.source || "GATEWAY_API",
      reason,
      rawResponse: data,
    });

    return data;
  } catch (err) {
    await safeRecordGatewayTx({
      type: "DISBURSEMENT",
      direction: "OUT",
      requestTransactionId: txRef,
      amount: numericAmount,
      phone: String(mobilePhone).trim(),
      status: "FAILED",
      statusMessage: err.message,
      initiatedBy: meta.initiatedBy || "system",
      actorId: meta.actorId || null,
      source: meta.source || "GATEWAY_API",
      reason,
      rawResponse: err.details || { error: err.message },
    });
    throw err;
  }
};

export const recordWebhookTransaction = async (parsed) => {
  if (!parsed?.requestTransactionId) return;
  const code = parsed.responseCode ? String(parsed.responseCode) : "";
  const isDisbursement = code === "2001" || String(parsed.requestTransactionId).startsWith("WD-") || String(parsed.requestTransactionId).startsWith("MC-DEP-");
  const status = parsed.isSuccess
    ? "COMPLETED"
    : code === "1000"
    ? "PENDING"
    : "FAILED";

  await safeRecordGatewayTx({
    type: isDisbursement ? "DISBURSEMENT" : "COLLECTION",
    direction: isDisbursement ? "OUT" : "IN",
    requestTransactionId: parsed.requestTransactionId,
    gatewayTransactionId: parsed.transactionId,
    referenceNo: parsed.referenceNo,
    status,
    responseCode: parsed.responseCode,
    statusMessage: parsed.statusDesc || parsed.status,
    initiatedBy: "intouchpay-webhook",
    source: "WEBHOOK",
    rawResponse: parsed.raw,
  });
};

/*
|--------------------------------------------------------------------------
| WEBHOOK CALLBACK PARSER
|--------------------------------------------------------------------------
*/

export const parseCallbackPayload = (body) => {
  let root = body;

  if (typeof root === "string") {
    try {
      root = JSON.parse(root);
    } catch {
      root = {};
    }
  }

  let payload = root?.jsonpayload ?? root;

  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      payload = {};
    }
  }

  const requestTransactionId =
    payload?.requesttransactionid || null;
  const transactionId =
    payload?.transactionid || null;
  const responseCode =
    payload?.responsecode !== undefined
      ? String(payload.responsecode)
      : null;
  const status = payload?.status || null;
  const statusDesc = payload?.statusdesc || null;
  const referenceNo = payload?.referenceno || null;

  const isSuccess =
    responseCode === "01" || responseCode === "2001";

  return {
    requestTransactionId,
    transactionId,
    responseCode,
    status,
    statusDesc,
    referenceNo,
    isSuccess,
    raw: payload,
    acknowledgement: {
      message: "success",
      success: true,
      request_id: requestTransactionId || "",
    },
  };
};
