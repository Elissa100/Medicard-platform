// Vault plan pricing (defaults: 500 / 1,000 RWF one-time; overridden by live DB config)
export interface PlanFeature {
  text: string;
  active: boolean;
}

export type BillingCycle = "one_time" | "monthly" | "yearly";

export interface VaultPlan {
  id: "BASIC" | "PREMIUM";
  name: string;
  displayName: string;
  price: string;
  amountRwf: number;
  billingCycle: BillingCycle;
  period: string;
  durationDays: number | null;
  subtitle: string;
  featured: boolean;
  isActive: boolean;
  features: PlanFeature[];
}

export const VAULT_PLANS: Record<"BASIC" | "PREMIUM", VaultPlan> = {
  BASIC: {
    id: "BASIC",
    name: "Basic",
    displayName: "Basic Vault",
    price: "500 RWF",
    amountRwf: 500,
    billingCycle: "one_time",
    period: "one-time",
    durationDays: null,
    subtitle: "Essential personal digital health record access and clinic history.",
    featured: false,
    isActive: true,
    features: [
      { text: "Unlimited basic clinical records", active: true },
      { text: "Emergency contacts and allergy profile", active: true },
      { text: "View consultation history", active: true },
      { text: "MedCard NFC card synchronization", active: true },
      { text: "Document uploads and family profiles", active: false },
    ],
  },
  PREMIUM: {
    id: "PREMIUM",
    name: "Premium",
    displayName: "Premium Vault",
    price: "1,000 RWF",
    amountRwf: 1000,
    billingCycle: "one_time",
    period: "one-time",
    durationDays: null,
    subtitle: "Complete family health management, laboratory reports, and digital document storage.",
    featured: true,
    isActive: true,
    features: [
      { text: "Includes everything in Basic", active: true },
      { text: "Full family and dependent profiles", active: true },
      { text: "Lab reports, imaging and PDF document storage", active: true },
      { text: "Direct clinic appointment booking", active: true },
      { text: "Priority clinical data export and support", active: true },
    ],
  },
};

export function formatPlanPeriod(billingCycle?: string): string {
  if (billingCycle === "monthly") return "/ month";
  if (billingCycle === "yearly") return "/ year";
  return "one-time";
}

export async function fetchLiveVaultPlans(): Promise<Record<"BASIC" | "PREMIUM", VaultPlan>> {
  const apiUrl =
    import.meta.env.VITE_API_URL || "https://medicard-platform.onrender.com/api/v1";
  try {
    const res = await fetch(`${apiUrl}/registration/plans`);
    if (!res.ok) return VAULT_PLANS;
    const json = await res.json();
    const list = json?.data?.plans;
    if (!Array.isArray(list)) return VAULT_PLANS;

    const merged: Record<"BASIC" | "PREMIUM", VaultPlan> = {
      BASIC: { ...VAULT_PLANS.BASIC },
      PREMIUM: { ...VAULT_PLANS.PREMIUM },
    };

    for (const item of list) {
      const id = String(item?.id || "").toUpperCase();
      if (id !== "BASIC" && id !== "PREMIUM") continue;
      const base = merged[id];
      const amountRwf = Number(item.priceRwf) || base.amountRwf;
      const cycle = (item.billingCycle || base.billingCycle) as BillingCycle;
      const formattedNum = amountRwf.toLocaleString("en-US");
      const rawFeatures = Array.isArray(item.features) ? item.features : null;

      merged[id] = {
        ...base,
        name: item.name || base.name,
        displayName: item.displayName || base.displayName,
        amountRwf,
        price: `${formattedNum} RWF`,
        billingCycle: cycle,
        period: formatPlanPeriod(cycle),
        durationDays: item.durationDays ?? null,
        subtitle: item.description || base.subtitle,
        isActive: item.isActive !== undefined ? Boolean(item.isActive) : base.isActive,
        features: rawFeatures
          ? rawFeatures.map((text: string) => ({ text, active: true }))
          : base.features,
      };
    }

    return merged;
  } catch {
    return VAULT_PLANS;
  }
}

