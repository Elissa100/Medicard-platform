import express from "express";

import {
  authenticate,
  requirePlatformAdmin,
} from "../middleware/auth.middleware.js";
import {
  checkBalance,
  initiatePayment,
  transactionStatus,
  initiateDeposit,
  handleWebhook,
} from "../controllers/intouchpay.controller.js";

const router = express.Router();

// Public webhook endpoint called asynchronously by IntouchPay servers
router.post("/webhooks/intouchpay", handleWebhook);

// Admin-only IntouchPay operational endpoints
router.get("/intouchpay/balance", authenticate, requirePlatformAdmin(), checkBalance);
router.post("/intouchpay/request-payment", authenticate, requirePlatformAdmin(), initiatePayment);
router.post("/intouchpay/transaction-status", authenticate, requirePlatformAdmin(), transactionStatus);
router.post("/intouchpay/request-deposit", authenticate, requirePlatformAdmin(), initiateDeposit);

export default router;
