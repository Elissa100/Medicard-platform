import "dotenv/config";

import {
  getBalance,
  requestPayment,
  getTransactionStatus,
  requestDeposit,
  parseCallbackPayload,
} from "../src/services/intouchpay.service.js";

const action = process.argv[2] || "balance";

if (action === "balance") {
  const res = await getBalance();
  console.log("Balance:", JSON.stringify(res, null, 2));
} else if (action === "payment") {
  const mobilePhone = process.argv[3] || "250781234567";
  const amount = Number(process.argv[4] || 100);
  const res = await requestPayment({
    amount,
    mobilePhone,
    meta: { initiatedBy: "cli-script", source: "CLI", reason: "CLI payment test" },
  });
  console.log("Request Payment:", JSON.stringify(res, null, 2));
} else if (action === "status") {
  const requestTransactionId = process.argv[3];
  const transactionId = process.argv[4];
  const res = await getTransactionStatus({
    requestTransactionId,
    transactionId,
  });
  console.log("Transaction Status:", JSON.stringify(res, null, 2));
} else if (action === "deposit") {
  const mobilePhone = process.argv[3] || "250781234567";
  const amount = Number(process.argv[4] || 100);
  const reason = process.argv[5] || "MedCard CLI deposit test";
  const res = await requestDeposit({
    amount,
    mobilePhone,
    reason,
    meta: { initiatedBy: "cli-script", source: "CLI" },
  });
  console.log("Request Deposit:", JSON.stringify(res, null, 2));
} else if (action === "callback") {
  const sample = {
    jsonpayload: {
      requesttransactionid: "MC-TEST-SAMPLE",
      transactionid: "6004994884",
      responsecode: "01",
      status: "Successfull",
      statusdesc: "Successfully Processed Transaction",
      referenceno: "312333883",
    },
  };
  const parsed = parseCallbackPayload(sample);
  console.log("Parsed Callback:", JSON.stringify(parsed, null, 2));
} else {
  console.error(
    "Usage: node scripts/test-intouchpay.js <balance|payment|status|deposit|callback> [args...]"
  );
  process.exit(1);
}
