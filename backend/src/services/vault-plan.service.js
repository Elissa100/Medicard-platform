import prisma from "../config/database.js";

export const VALID_BILLING_CYCLES = ["one_time", "monthly", "yearly"];

export const DEFAULT_VAULT_PLANS = [
  {
    id: "BASIC",
    name: "Basic",
    displayName: "Basic Vault",
    priceRwf: 500,
    billingCycle: "one_time",
    durationDays: null,
    description: "Essential personal health vault for individuals.",
    features: [
      "Secure Patient Vault",
      "Unlimited basic clinical records",
      "Instant NFC data retrieval",
      "Digital prescriptions and lab results",
    ],
    isActive: true,
  },
  {
    id: "PREMIUM",
    name: "Premium",
    displayName: "Premium Vault",
    priceRwf: 1000,
    billingCycle: "one_time",
    durationDays: null,
    description: "Complete vault with family profiles, document storage, and connected NFC card.",
    features: [
      "Includes everything in Basic",
      "Full family and dependent profiles",
      "Lab reports, imaging and PDF document storage",
      "Direct clinic appointment booking",
      "Priority clinical data export and support",
    ],
    isActive: true,
  },
];

let ensurePromise = null;

export async function ensureDefaultVaultPlans() {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      for (const plan of DEFAULT_VAULT_PLANS) {
        await prisma.vaultPlanConfig.upsert({
          where: { id: plan.id },
          update: {},
          create: plan,
        });
      }
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

export function formatPeriodLabel(billingCycle) {
  if (billingCycle === "monthly") return "/ month";
  if (billingCycle === "yearly") return "/ year";
  return "one-time";
}

function serializePlan(plan) {
  return {
    id: plan.id,
    name: plan.name,
    displayName: plan.displayName,
    priceRwf: plan.priceRwf,
    billingCycle: plan.billingCycle,
    periodLabel: formatPeriodLabel(plan.billingCycle),
    durationDays: plan.durationDays,
    description: plan.description || "",
    features: Array.isArray(plan.features) ? plan.features : [],
    isActive: plan.isActive,
    updatedAt: plan.updatedAt,
  };
}

export async function getPublicVaultPlans() {
  await ensureDefaultVaultPlans();
  const rows = await prisma.vaultPlanConfig.findMany({
    orderBy: { id: "asc" },
  });
  // Keep BASIC before PREMIUM
  const order = { BASIC: 0, PREMIUM: 1 };
  rows.sort((a, b) => (order[a.id] ?? 99) - (order[b.id] ?? 99));
  return rows.map(serializePlan);
}

export async function getVaultPlanById(planId) {
  const code = String(planId || "").toUpperCase();
  if (!["BASIC", "PREMIUM"].includes(code)) {
    return null;
  }
  await ensureDefaultVaultPlans();
  const row = await prisma.vaultPlanConfig.findUnique({ where: { id: code } });
  return row ? serializePlan(row) : null;
}

export async function updateVaultPlanConfig(planId, payload) {
  const code = String(planId || "").toUpperCase();
  if (!["BASIC", "PREMIUM"].includes(code)) {
    const err = new Error("Invalid plan ID. Must be BASIC or PREMIUM");
    err.statusCode = 400;
    throw err;
  }

  await ensureDefaultVaultPlans();
  const existing = await prisma.vaultPlanConfig.findUnique({ where: { id: code } });
  if (!existing) {
    const err = new Error("Plan not found");
    err.statusCode = 404;
    throw err;
  }

  const data = {};

  if (payload.priceRwf !== undefined) {
    const price = Number(payload.priceRwf);
    if (!Number.isInteger(price) || price < 100) {
      const err = new Error("Price must be a whole number of at least 100 RWF");
      err.statusCode = 400;
      throw err;
    }
    data.priceRwf = price;
  }

  if (payload.billingCycle !== undefined) {
    const cycle = String(payload.billingCycle).toLowerCase();
    if (!VALID_BILLING_CYCLES.includes(cycle)) {
      const err = new Error("billingCycle must be one_time, monthly, or yearly");
      err.statusCode = 400;
      throw err;
    }
    data.billingCycle = cycle;
    if (cycle === "one_time") {
      data.durationDays = null;
    } else if (payload.durationDays === undefined) {
      data.durationDays = cycle === "yearly" ? 365 : 30;
    }
  }

  if (payload.durationDays !== undefined) {
    const nextCycle = data.billingCycle ?? existing.billingCycle;
    if (nextCycle === "one_time" || payload.durationDays === null || payload.durationDays === "") {
      data.durationDays = null;
    } else {
      const days = Number(payload.durationDays);
      if (!Number.isInteger(days) || days < 1) {
        const err = new Error("durationDays must be a positive integer");
        err.statusCode = 400;
        throw err;
      }
      data.durationDays = days;
    }
  }

  if (payload.name !== undefined) {
    const trimmed = String(payload.name).trim();
    if (!trimmed) {
      const err = new Error("Plan name cannot be empty");
      err.statusCode = 400;
      throw err;
    }
    data.name = trimmed;
  }

  if (payload.displayName !== undefined) {
    const trimmed = String(payload.displayName).trim();
    if (trimmed) data.displayName = trimmed;
  }

  if (payload.description !== undefined) {
    data.description = String(payload.description).trim();
  }

  if (payload.features !== undefined) {
    if (!Array.isArray(payload.features)) {
      const err = new Error("features must be an array of strings");
      err.statusCode = 400;
      throw err;
    }
    data.features = payload.features
      .map((item) => String(item).trim())
      .filter(Boolean);
  }

  if (payload.isActive !== undefined) {
    data.isActive = Boolean(payload.isActive);
  }

  const updated = await prisma.vaultPlanConfig.update({
    where: { id: code },
    data,
  });

  return serializePlan(updated);
}
