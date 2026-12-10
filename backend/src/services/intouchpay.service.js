import crypto from "node:crypto";

const SANDBOX_BASE_URL =
  "https://developer.intouchpay.co.rw/api/v1/sandbox";
const PRODUCTION_BASE_URL =
  "https://www.intouchpay.co.rw/api";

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

  return postIntouch("/requestpayment/", {
    amount: numericAmount,
    mobilephone: String(mobilePhone).trim(),
    requesttransactionid: txRef,
    callbackurl: resolvedCallbackUrl,
  });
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

  return postIntouch("/gettransactionstatus/", {
    requesttransactionid: String(requestTransactionId),
    transactionid: String(transactionId),
  });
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

  return postIntouch("/requestdeposit/", {
    amount: numericAmount,
    mobilephone: String(mobilePhone).trim(),
    requesttransactionid: txRef,
    ...(resolvedCallbackUrl ? { callbackurl: resolvedCallbackUrl } : {}),
    reason,
    withdrawcharge: withdrawCharge,
    sid,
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
