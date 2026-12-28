import { useState, useEffect } from "react";
import AppLayout from "../../components/layout/AppLayout";
import { fetchPlans, updatePlan, getAdminData } from "../../services/admin";
import {
  Check,
  CreditCard,
  Users,
  RefreshCw,
  Pencil,
  X,
  LoaderCircle,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";

type BillingCycle = "one_time" | "monthly" | "yearly";

interface PlanItem {
  id: string;
  name: string;
  displayName?: string;
  priceRwf: number;
  billingCycle: BillingCycle;
  periodLabel?: string;
  durationDays?: number | null;
  description: string;
  activeSubscribers: number;
  features: string[];
  isActive?: boolean;
}

export default function AdminPlansPage() {
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Edit modal state
  const [editingPlan, setEditingPlan] = useState<PlanItem | null>(null);
  const [formName, setFormName] = useState("");
  const [formPrice, setFormPrice] = useState("");
  const [formCycle, setFormCycle] = useState<BillingCycle>("one_time");
  const [formDurationDays, setFormDurationDays] = useState("30");
  const [formDescription, setFormDescription] = useState("");
  const [formFeaturesText, setFormFeaturesText] = useState("");
  const [formActive, setFormActive] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const admin = getAdminData();

  const loadPlans = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await fetchPlans();
      setPlans(data.plans);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load plans");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadPlans();
  }, []);

  const openEditModal = (plan: PlanItem) => {
    setEditingPlan(plan);
    setFormName(plan.name);
    setFormPrice(String(plan.priceRwf));
    setFormCycle(plan.billingCycle || "one_time");
    setFormDurationDays(
      plan.durationDays ? String(plan.durationDays) : plan.billingCycle === "yearly" ? "365" : "30"
    );
    setFormDescription(plan.description || "");
    setFormFeaturesText((plan.features || []).join("\n"));
    setFormActive(plan.isActive !== false);
    setSaveError(null);
  };

  const handleCycleChange = (cycle: BillingCycle) => {
    setFormCycle(cycle);
    if (cycle === "monthly") setFormDurationDays("30");
    if (cycle === "yearly") setFormDurationDays("365");
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlan) return;
    setIsSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      const features = formFeaturesText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      await updatePlan(editingPlan.id, {
        name: formName.trim(),
        priceRwf: Number(formPrice),
        billingCycle: formCycle,
        durationDays: formCycle === "one_time" ? null : Number(formDurationDays || 30),
        description: formDescription.trim(),
        features,
        isActive: formActive,
      });

      setNotice(
        `${formName.trim()} plan updated (${Number(formPrice).toLocaleString()} RWF ${
          formCycle === "one_time" ? "one-time" : formCycle === "monthly" ? "/ month" : "/ year"
        }). Changes are live immediately.`
      );
      setEditingPlan(null);
      await loadPlans();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save plan changes");
    } finally {
      setIsSaving(false);
    }
  };

  const formatRwf = (amount: number) => {
    return new Intl.NumberFormat("en-RW", {
      style: "currency",
      currency: "RWF",
      maximumFractionDigits: 0,
    }).format(amount);
  };

  const getPeriodText = (plan: PlanItem) => {
    if (plan.periodLabel) return plan.periodLabel;
    if (plan.billingCycle === "monthly") return "/ month";
    if (plan.billingCycle === "yearly") return "/ year";
    return "one-time";
  };

  return (
    <AppLayout
      currentRole="platform_admin"
      pageTitle="Patient Vault plans and configuration"
      pageSubtitle="Adjust subscription pricing, billing model (one-time or recurring), and plan capabilities"
      activeNavId="plans"
      userDisplayName={admin.firstName ? `${admin.firstName} ${admin.lastName}` : "Platform Admin"}
      userEmail={admin.email || "admin@medcard.rw"}
      actionButton={{
        label: "Refresh",
        onClick: loadPlans,
        icon: <RefreshCw size={14} className={isLoading ? "animate-spin" : ""} />,
      }}
    >
      <div className="p-6 space-y-6">
        {error && (
          <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">
            {error}
          </div>
        )}

        {notice && (
          <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-800 flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {plans.map((plan) => {
            const isPremium = plan.id === "PREMIUM";

            return (
              <div
                key={plan.id}
                className={`bg-white border rounded-xl p-6 flex flex-col justify-between ${
                  isPremium ? "border-[#00A3B8]/40 ring-1 ring-[#00A3B8]/20" : "border-[#E4EBF0]"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <span className="text-xs font-semibold text-[#7A8D9B] uppercase tracking-wider block mb-1">
                        Vault tier
                      </span>
                      <h3 className="text-xl font-bold text-[#0B1F3A]">{plan.name}</h3>
                    </div>
                    <div className="flex items-center gap-2">
                      {isPremium ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#EEF9FB] text-[#00A3B8] border border-[#00A3B8]/20">
                          <CreditCard size={12} />
                          Physical NFC Card Included
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-[#F6F8FA] text-[#7A8D9B] border border-[#E4EBF0]">
                          Digital Vault
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditModal(plan)}
                        className="h-8 px-3 rounded-lg text-xs font-semibold bg-teal text-white hover:bg-teal-hover transition-colors shadow-sm inline-flex items-center gap-1.5"
                      >
                        <Pencil size={12} />
                        Adjust plan
                      </button>
                    </div>
                  </div>

                  <p className="text-sm text-[#475B6B] mb-6">{plan.description}</p>

                  <div className="p-4 rounded-lg bg-[#F6F8FA] border border-[#E4EBF0] mb-6 flex items-baseline justify-between">
                    <div>
                      <span className="text-3xl font-bold text-[#0B1F3A]">
                        {formatRwf(plan.priceRwf)}
                      </span>
                      <span className="text-xs text-[#7A8D9B] ml-1.5">
                        {getPeriodText(plan)}
                        {plan.billingCycle !== "one_time" && plan.durationDays
                          ? ` (${plan.durationDays} days)`
                          : ""}
                      </span>
                    </div>
                    <div className="text-right">
                      <div className="flex items-center gap-1 text-xs text-[#7A8D9B]">
                        <Users size={12} />
                        <span>Active subscribers</span>
                      </div>
                      <div className="text-base font-semibold text-[#0B1F3A]">
                        {isLoading ? "—" : plan.activeSubscribers.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <span className="text-xs font-semibold text-[#0B1F3A] block">
                      Included capabilities
                    </span>
                    <ul className="space-y-2">
                      {plan.features.map((feature, idx) => (
                        <li key={idx} className="flex items-start gap-2 text-xs text-[#475B6B]">
                          <Check size={14} className="text-[#00A3B8] shrink-0 mt-0.5" />
                          <span>{feature}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div className="mt-8 pt-4 border-t border-[#E4EBF0] flex items-center justify-between text-xs text-[#7A8D9B]">
                  <span>
                    Status:{" "}
                    {plan.isActive === false
                      ? "Hidden from public checkout"
                      : "Active for public subscription"}
                  </span>
                  <span className="font-mono text-[11px] bg-[#F6F8FA] px-2 py-0.5 rounded border border-[#E4EBF0]">
                    tier_{plan.id.toLowerCase()}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Edit Plan Modal */}
        {editingPlan && (
          <div className="fixed inset-0 z-50 bg-[#0B1F3A]/40 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-5 border border-[#E4EBF0] shadow-xl max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between pb-3 border-b border-[#E4EBF0]">
                <div>
                  <h3 className="font-semibold text-[#0B1F3A] text-base">
                    Configure {editingPlan.id} plan
                  </h3>
                  <p className="text-xs text-[#7A8D9B]">
                    Updates apply immediately to landing page, signup checkout, and upgrades
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingPlan(null)}
                  className="p-1 rounded-lg text-[#7A8D9B] hover:text-[#0B1F3A] hover:bg-[#F6F8FA]"
                >
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleSavePlan} className="space-y-4">
                {saveError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-2 text-xs text-rose-700">
                    <AlertCircle size={15} className="shrink-0 mt-0.5" />
                    <span>{saveError}</span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1F3A] mb-1">
                      Plan name
                    </label>
                    <input
                      type="text"
                      required
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                      className="w-full h-9 px-3 border border-[#E4EBF0] rounded-lg text-sm text-[#0B1F3A] focus:outline-none focus:ring-2 focus:ring-[#00A3B8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1F3A] mb-1">
                      Price (RWF)
                    </label>
                    <input
                      type="number"
                      required
                      min={100}
                      step={50}
                      value={formPrice}
                      onChange={(e) => setFormPrice(e.target.value)}
                      className="w-full h-9 px-3 border border-[#E4EBF0] rounded-lg text-sm text-[#0B1F3A] focus:outline-none focus:ring-2 focus:ring-[#00A3B8]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#0B1F3A] mb-1">
                    Business model (Billing cycle)
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: "one_time", label: "One-time" },
                      { id: "monthly", label: "Monthly" },
                      { id: "yearly", label: "Yearly" },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleCycleChange(opt.id as BillingCycle)}
                        className={`h-9 px-3 rounded-lg border text-xs font-semibold transition-all ${
                          formCycle === opt.id
                            ? "border-[#00A3B8] bg-teal/10 text-teal ring-1 ring-[#00A3B8]"
                            : "border-[#E4EBF0] bg-white text-[#475B6B] hover:bg-[#F6F8FA]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {formCycle !== "one_time" && (
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1F3A] mb-1">
                      Access duration (days)
                    </label>
                    <input
                      type="number"
                      required
                      min={1}
                      value={formDurationDays}
                      onChange={(e) => setFormDurationDays(e.target.value)}
                      className="w-full h-9 px-3 border border-[#E4EBF0] rounded-lg text-sm text-[#0B1F3A] focus:outline-none focus:ring-2 focus:ring-[#00A3B8]"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[#0B1F3A] mb-1">
                    Description
                  </label>
                  <input
                    type="text"
                    value={formDescription}
                    onChange={(e) => setFormDescription(e.target.value)}
                    className="w-full h-9 px-3 border border-[#E4EBF0] rounded-lg text-sm text-[#0B1F3A] focus:outline-none focus:ring-2 focus:ring-[#00A3B8]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#0B1F3A] mb-1">
                    Included capabilities (one per line)
                  </label>
                  <textarea
                    rows={4}
                    value={formFeaturesText}
                    onChange={(e) => setFormFeaturesText(e.target.value)}
                    className="w-full p-3 border border-[#E4EBF0] rounded-lg text-xs text-[#0B1F3A] focus:outline-none focus:ring-2 focus:ring-[#00A3B8]"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs font-medium text-[#0B1F3A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formActive}
                    onChange={(e) => setFormActive(e.target.checked)}
                    className="rounded border-[#E4EBF0] text-teal focus:ring-[#00A3B8]"
                  />
                  <span>Active for public subscription</span>
                </label>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E4EBF0]">
                  <button
                    type="button"
                    onClick={() => setEditingPlan(null)}
                    className="h-9 px-4 rounded-lg text-xs font-semibold text-[#475B6B] border border-[#E4EBF0] hover:bg-[#F6F8FA]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="h-9 px-4 rounded-lg text-xs font-semibold bg-teal text-white hover:bg-teal-hover inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {isSaving ? (
                      <>
                        <LoaderCircle size={14} className="animate-spin" />
                        Saving...
                      </>
                    ) : (
                      "Save changes"
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
