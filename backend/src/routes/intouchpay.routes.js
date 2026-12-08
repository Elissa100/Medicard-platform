import express from "express";

import {
  checkBalance,
  initiatePayment,
  transactionStatus,
  initiateDeposit,
  handleWebhook,
} from "../controllers/intouchpay.controller.js";

const router = express.Router();

router.get("/intouchpay/balance", checkBalance);
router.post("/intouchpay/request-payment", initiatePayment);
router.post("/intouchpay/transaction-status", transactionStatus);
router.post("/intouchpay/request-deposit", initiateDeposit);

router.post("/webhooks/intouchpay", handleWebhook);

export default router;
