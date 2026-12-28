import {
  getBalance,
  requestPayment,
  getTransactionStatus,
  requestDeposit,
  parseCallbackPayload,
  recordWebhookTransaction,
} from "../services/intouchpay.service.js";
import { processIntouchVaultCallback } from "../services/registration.service.js";

/*
|--------------------------------------------------------------------------
| CHECK ACCOUNT BALANCE
|--------------------------------------------------------------------------
*/

export const checkBalance = async (req, res, next) => {
  try {
    const result = await getBalance();

    res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/*
|--------------------------------------------------------------------------
| REQUEST PAYMENT (C2B COLLECTION)
|--------------------------------------------------------------------------
*/

export const initiatePayment = async (req, res, next) => {
  try {
    const body = req.body || {};

    const result = await requestPayment({
      amount: body.amount,
      mobilePhone: body.mobilePhone ?? body.mobilephone,
      requestTransactionId:
        body.requestTransactionId ?? body.requesttransactionid,
      callbackUrl: body.callbackUrl ?? body.callbackurl,
      meta: {
        initiatedBy: req.user?.email || "admin-api",
        actorId: req.user?.id || null,
        source: "ADMIN_API",
        reason: body.reason || "Admin API collection",
      },
    });

    res.status(202).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/*
|--------------------------------------------------------------------------
| GET TRANSACTION STATUS
|--------------------------------------------------------------------------
*/

export const transactionStatus = async (req, res, next) => {
  try {
    const body = req.body || {};

    const result = await getTransactionStatus({
      requestTransactionId:
        body.requestTransactionId ?? body.requesttransactionid,
      transactionId:
        body.transactionId ?? body.transactionid,
    });

    res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/*
|--------------------------------------------------------------------------
| REQUEST DEPOSIT (B2C DISBURSEMENT)
|--------------------------------------------------------------------------
*/

export const initiateDeposit = async (req, res, next) => {
  try {
    const body = req.body || {};

    const result = await requestDeposit({
      amount: body.amount,
      mobilePhone: body.mobilePhone ?? body.mobilephone,
      requestTransactionId:
        body.requestTransactionId ?? body.requesttransactionid,
      callbackUrl: body.callbackUrl ?? body.callbackurl,
      reason: body.reason,
      withdrawCharge:
        body.withdrawCharge ?? body.withdrawcharge,
      sid: body.sid,
      meta: {
        initiatedBy: req.user?.email || "admin-api",
        actorId: req.user?.id || null,
        source: "ADMIN_API",
      },
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
};

/*
|--------------------------------------------------------------------------
| WEBHOOK CALLBACK HANDLER
|--------------------------------------------------------------------------
*/

export const handleWebhook = async (req, res, next) => {
  try {
    const parsed = parseCallbackPayload(req.body);
    await recordWebhookTransaction(parsed);
    const outcome = await processIntouchVaultCallback(parsed);

    console.info("[IntouchPay Webhook]", {
      requestTransactionId: parsed.requestTransactionId,
      transactionId: parsed.transactionId,
      responseCode: parsed.responseCode,
      status: parsed.status,
      isSuccess: parsed.isSuccess,
      referenceNo: parsed.referenceNo,
      vaultOutcome: outcome,
    });

    res.status(200).json(parsed.acknowledgement);
  } catch (error) {
    next(error);
  }
};
