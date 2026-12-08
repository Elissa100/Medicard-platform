import "dotenv/config";

const requiredEnv = [
  "DATABASE_URL",
  "JWT_SECRET",
];

for (const variable of requiredEnv) {
  if (!process.env[variable]) {
    throw new Error(
      `Missing required environment variable: ${variable}`
    );
  }
}

export const env = {
  databaseUrl: process.env.DATABASE_URL,

  port: Number(
    process.env.PORT || 5000
  ),

  nodeEnv:
    process.env.NODE_ENV ||
    "development",

  jwtSecret:
    process.env.JWT_SECRET,

  /*
  |--------------------------------------------------------------------------
  | NFC DEVELOPMENT CONTEXT
  |--------------------------------------------------------------------------
  */

  nfcDemoUserId:
    process.env.NFC_DEMO_USER_ID || null,

  nfcDemoFacilityId:
    process.env.NFC_DEMO_FACILITY_ID || null,

  nfcDemoRole:
    process.env.NFC_DEMO_ROLE || null,

  /*
  |--------------------------------------------------------------------------
  | INTOUCHPAY CONFIGURATION
  |--------------------------------------------------------------------------
  */

  intouchPay: {
    environment:
      process.env.INTOUCH_ENV || "sandbox",

    baseUrl:
      process.env.INTOUCH_BASE_URL ||
      ((process.env.INTOUCH_ENV || "sandbox") === "production"
        ? "https://www.intouchpay.co.rw/api"
        : "https://developer.intouchpay.co.rw/api/v1/sandbox"),

    username:
      process.env.INTOUCH_USERNAME || null,

    accountNo:
      process.env.INTOUCH_ACCOUNT_NO || null,

    partnerPassword:
      process.env.INTOUCH_PARTNER_PASSWORD || null,

    callbackUrl:
      process.env.INTOUCH_CALLBACK_URL || null,
  },
};