import prisma from "../config/database.js";
import {
  getBalance as getIntouchBalance,
  requestDeposit as requestIntouchDeposit,
} from "./intouchpay.service.js";
import {
  getPublicVaultPlans,
  updateVaultPlanConfig,
} from "./vault-plan.service.js";

function normalizeRwandaPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (/^2507\d{8}$/.test(digits)) {
    return digits;
  }
  if (/^07\d{8}$/.test(digits)) {
    return `250${digits.slice(1)}`;
  }
  if (/^7\d{8}$/.test(digits)) {
    return `250${digits}`;
  }
  const error = new Error("Enter a valid Rwanda mobile number (e.g. 0788123456 or 250788123456)");
  error.statusCode = 400;
  throw error;
}

function maskPhone(phone) {
  if (!phone) return "—";
  const str = String(phone).trim();
  if (str.length <= 6) return "***";
  const start = str.slice(0, Math.min(6, str.length - 3));
  const end = str.slice(-3);
  return `${start} *** ${end}`;
}

async function logAdminAction(adminUser, action, metadata = null, { ipAddress, userAgent } = {}) {
  try {
    await prisma.securityAuditLog.create({
      data: {
        userId: adminUser?.id || null,
        email: adminUser?.email || "system",
        action,
        ipAddress: ipAddress || null,
        userAgent: userAgent || null,
        metadata: metadata ? JSON.parse(JSON.stringify(metadata)) : null,
      },
    });
  } catch (err) {
    console.error("failed to log admin action:", err.message);
  }
}

export async function getOverview() {
  const [
    totalClinics,
    activeClinics,
    totalPatients,
    cardsIssued,
    activeSubscriptions,
    todayAppointments,
    allPayments,
  ] = await Promise.all([
    prisma.facility.count(),
    prisma.facility.count({ where: { status: "ACTIVE" } }),
    prisma.patient.count(),
    prisma.patientCard.count(),
    prisma.patientSubscription.count({ where: { status: "ACTIVE" } }),
    prisma.appointment.count({
      where: {
        scheduledAt: {
          gte: new Date(new Date().setHours(0, 0, 0, 0)),
          lte: new Date(new Date().setHours(23, 59, 59, 999)),
        },
      },
    }),
    prisma.patientVaultPayment.findMany({
      where: { status: { in: ["COMPLETED", "SUCCESS", "SUCCESSFUL"] } },
      select: { amount: true, createdAt: true },
    }),
  ]);

  const totalRevenue = allPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

  const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const monthRevenue = allPayments
    .filter((p) => new Date(p.createdAt) >= startOfMonth)
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

  return {
    counts: {
      clinics: totalClinics,
      activeClinics,
      patients: totalPatients,
      cardsIssued,
      activeSubscriptions,
      todayAppointments,
    },
    revenue: {
      total: totalRevenue,
      thisMonth: monthRevenue,
      currency: "RWF",
    },
  };
}

export async function getClinics() {
  const clinics = await prisma.facility.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      _count: {
        select: {
          users: true,
          appointments: true,
        },
      },
    },
  });

  return clinics.map((c) => ({
    id: c.id,
    name: c.name,
    code: c.code,
    phone: c.phone || "—",
    email: c.email || "—",
    address: c.address || "—",
    status: c.status,
    staffCount: c._count.users,
    appointmentCount: c._count.appointments,
    createdAt: c.createdAt,
  }));
}

export async function updateClinicStatus(clinicId, status, adminUser, context = {}) {
  const updated = await prisma.facility.update({
    where: { id: clinicId },
    data: { status },
  });

  await logAdminAction(
    adminUser,
    "CLINIC_STATUS_UPDATED",
    { clinicId, newStatus: status, clinicName: updated.name },
    context
  );

  return updated;
}

export async function createClinic(data, adminUser, context = {}) {
  const clinic = await prisma.facility.create({
    data: {
      name: data.name,
      code: data.code.toUpperCase().trim(),
      phone: data.phone || null,
      email: data.email || null,
      address: data.address || null,
      status: "ACTIVE",
    },
  });

  await logAdminAction(
    adminUser,
    "CLINIC_CREATED",
    { clinicId: clinic.id, name: clinic.name, code: clinic.code },
    context
  );

  return clinic;
}

export async function getUsers({ search, role, page = 1, limit = 10 }) {
  const take = Number(limit) || 10;
  const currentPage = Math.max(1, Number(page) || 1);
  const skip = (currentPage - 1) * take;

  // If filtered specifically to VAULT_USER, query the Patient model
  if (role === "VAULT_USER") {
    const patientWhere = {
      passwordHash: { not: null },
    };

    if (search && search.trim()) {
      const s = search.trim();
      patientWhere.OR = [
        { firstName: { contains: s, mode: "insensitive" } },
        { lastName: { contains: s, mode: "insensitive" } },
        { email: { contains: s, mode: "insensitive" } },
        { patientNumber: { contains: s, mode: "insensitive" } },
      ];
    }

    const [patients, total] = await Promise.all([
      prisma.patient.findMany({
        where: patientWhere,
        skip,
        take,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          patientNumber: true,
          createdAt: true,
        },
      }),
      prisma.patient.count({ where: patientWhere }),
    ]);

    const users = patients.map((p) => ({
      id: p.id,
      firstName: p.firstName,
      lastName: p.lastName,
      email: p.email || p.phone || p.patientNumber,
      role: "VAULT_USER",
      isActive: true,
      createdAt: p.createdAt,
      facility: null,
      accountType: "Personal Vault",
    }));

    return {
      users,
      pagination: {
        total,
        page: currentPage,
        limit: take,
        totalPages: Math.ceil(total / take) || 1,
      },
    };
  }

  const where = {};

  if (role && role !== "ALL") {
    where.role = role;
  }

  if (search && search.trim()) {
    const s = search.trim();
    where.OR = [
      { firstName: { contains: s, mode: "insensitive" } },
      { lastName: { contains: s, mode: "insensitive" } },
      { email: { contains: s, mode: "insensitive" } },
    ];
  }

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
        facility: {
          select: {
            id: true,
            name: true,
            code: true,
          },
        },
      },
    }),
    prisma.user.count({ where }),
  ]);

  return {
    users,
    pagination: {
      total,
      page: currentPage,
      limit: take,
      totalPages: Math.ceil(total / take) || 1,
    },
  };
}

export async function updateUserStatus(userId, isActive, adminUser, context = {}) {
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { isActive },
    select: {
      id: true,
      email: true,
      role: true,
      isActive: true,
    },
  });

  await logAdminAction(
    adminUser,
    "USER_STATUS_UPDATED",
    { targetUserId: userId, targetEmail: updated.email, isActive },
    context
  );

  return updated;
}

export async function getCards({ search, status, page = 1, limit = 20 }) {
  const skip = (Math.max(1, Number(page)) - 1) * Number(limit);
  const where = {};

  if (status && status !== "ALL") {
    where.status = status;
  }

  if (search && search.trim()) {
    const s = search.trim();
    where.OR = [
      { cardUid: { contains: s, mode: "insensitive" } },
      {
        patient: {
          OR: [
            { patientNumber: { contains: s, mode: "insensitive" } },
            { firstName: { contains: s, mode: "insensitive" } },
            { lastName: { contains: s, mode: "insensitive" } },
            { nationalId: { contains: s, mode: "insensitive" } },
          ],
        },
      },
    ];
  }

  const [cards, total] = await Promise.all([
    prisma.patientCard.findMany({
      where,
      skip,
      take: Number(limit),
      orderBy: { issuedAt: "desc" },
      select: {
        id: true,
        cardUid: true,
        status: true,
        issuedAt: true,
        expiresAt: true,
        lastUsedAt: true,
        patient: {
          select: {
            id: true,
            patientNumber: true,
            firstName: true,
            lastName: true,
            phone: true,
            nationalId: true,
          },
        },
      },
    }),
    prisma.patientCard.count({ where }),
  ]);

  const sanitizedCards = cards.map((c) => ({
    id: c.id,
    cardUid: c.cardUid,
    status: c.status,
    issuedAt: c.issuedAt,
    expiresAt: c.expiresAt,
    lastUsedAt: c.lastUsedAt,
    patient: c.patient
      ? {
          id: c.patient.id,
          patientNumber: c.patient.patientNumber,
          name: `${c.patient.firstName} ${c.patient.lastName}`,
          maskedPhone: maskPhone(c.patient.phone),
          maskedNationalId: c.patient.nationalId
            ? `${c.patient.nationalId.slice(0, 4)} *** ${c.patient.nationalId.slice(-3)}`
            : "—",
        }
      : null,
  }));

  return {
    cards: sanitizedCards,
    pagination: {
      total,
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / Number(limit)),
    },
  };
}

export async function linkCard({ cardUid, patientIdentifier }, adminUser, context = {}) {
  const patient = await prisma.patient.findFirst({
    where: {
      OR: [
        { patientNumber: patientIdentifier },
        { nationalId: patientIdentifier },
        { id: patientIdentifier },
      ],
    },
  });

  if (!patient) {
    throw new Error("Patient not found by that identifier");
  }

  const existingCard = await prisma.patientCard.findUnique({
    where: { cardUid },
  });

  let card;
  if (existingCard) {
    card = await prisma.patientCard.update({
      where: { cardUid },
      data: {
        patientId: patient.id,
        status: "ACTIVE",
      },
    });
  } else {
    card = await prisma.patientCard.create({
      data: {
        cardUid,
        patientId: patient.id,
        status: "ACTIVE",
      },
    });
  }

  await logAdminAction(
    adminUser,
    "CARD_LINKED",
    { cardUid, patientId: patient.id, patientNumber: patient.patientNumber },
    context
  );

  return card;
}

export async function updateCardStatus(cardUid, status, adminUser, context = {}) {
  const card = await prisma.patientCard.update({
    where: { cardUid },
    data: { status },
  });

  await logAdminAction(
    adminUser,
    "CARD_STATUS_UPDATED",
    { cardUid, newStatus: status },
    context
  );

  return card;
}

export async function getPlans() {
  const [planConfigs, basicCount, premiumCount] = await Promise.all([
    getPublicVaultPlans(),
    prisma.patientSubscription.count({
      where: {
        plan: { in: ["BASIC", "Basic", "STANDARD", "Standard"] },
        status: "ACTIVE",
      },
    }),
    prisma.patientSubscription.count({
      where: {
        plan: { in: ["PREMIUM", "Premium", "Premium Vault"] },
        status: "ACTIVE",
      },
    }),
  ]);

  const counts = { BASIC: basicCount, PREMIUM: premiumCount };

  return {
    plans: planConfigs.map((plan) => ({
      ...plan,
      activeSubscribers: counts[plan.id] ?? 0,
    })),
  };
}

export async function updatePlan(planId, payload, adminUser, context = {}) {
  const updated = await updateVaultPlanConfig(planId, payload);

  await logAdminAction(
    adminUser,
    "VAULT_PLAN_UPDATED",
    {
      planId: updated.id,
      priceRwf: updated.priceRwf,
      billingCycle: updated.billingCycle,
      durationDays: updated.durationDays,
      isActive: updated.isActive,
    },
    context
  );

  return updated;
}

export async function getFinanceOverview() {
  const [payments, withdrawalLogs, balanceResult] = await Promise.all([
    prisma.patientVaultPayment.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        amount: true,
        currency: true,
        plan: true,
        paymentMethod: true,
        status: true,
        createdAt: true,
      },
    }),
    prisma.securityAuditLog.findMany({
      where: {
        action: { in: ["PLATFORM_FUNDS_WITHDRAWN", "PLATFORM_WITHDRAWAL_FAILED"] },
      },
      orderBy: { createdAt: "desc" },
      take: 15,
    }),
    getIntouchBalance()
      .then((res) => ({
        available: res?.balance !== undefined ? Number(res.balance) : null,
        currency: res?.currency || "RWF",
        provider: "IntouchPay",
        fetchedAt: new Date().toISOString(),
        error: res?.success === false ? (res?.message || "Balance inquiry failed") : null,
      }))
      .catch((err) => ({
        available: null,
        currency: "RWF",
        provider: "IntouchPay",
        fetchedAt: new Date().toISOString(),
        error: err.message || "Unable to fetch live IntouchPay balance",
      })),
  ]);

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - now.getDay());
  startOfWeek.setHours(0, 0, 0, 0);
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  let totalRevenue = 0;
  let todayRevenue = 0;
  let weekRevenue = 0;
  let monthRevenue = 0;

  const byPlan = { Basic: 0, Premium: 0 };
  const byMethod = { MOBILE_MONEY: 0, CARD: 0, OTHER: 0 };

  for (const p of payments) {
    const isSuccess = ["COMPLETED", "SUCCESS", "SUCCESSFUL"].includes(p.status);
    const amount = Number(p.amount) || 0;
    const createdAt = new Date(p.createdAt);

    if (isSuccess) {
      totalRevenue += amount;
      if (createdAt >= startOfToday) todayRevenue += amount;
      if (createdAt >= startOfWeek) weekRevenue += amount;
      if (createdAt >= startOfMonth) monthRevenue += amount;

      const planKey = (p.plan || "").toUpperCase().includes("PREM") ? "Premium" : "Basic";
      byPlan[planKey] = (byPlan[planKey] || 0) + amount;

      const methodKey = (p.paymentMethod || "").toUpperCase().includes("CARD")
        ? "CARD"
        : (p.paymentMethod || "").toUpperCase().includes("MONEY") || (p.paymentMethod || "").toUpperCase().includes("MOMO")
        ? "MOBILE_MONEY"
        : "OTHER";
      byMethod[methodKey] = (byMethod[methodKey] || 0) + amount;
    }
  }

  const recentWithdrawals = withdrawalLogs.map((log) => {
    const meta = log.metadata && typeof log.metadata === "object" ? log.metadata : {};
    const isFailed = log.action === "PLATFORM_WITHDRAWAL_FAILED";
    return {
      id: log.id,
      reference: meta.reference || "—",
      gatewayTransactionId: meta.gatewayTransactionId || meta.referenceId || "—",
      amount: Number(meta.amount) || 0,
      currency: "RWF",
      telco: meta.telco || "MOMO",
      phone: meta.phone || "—",
      reason: meta.reason || "Platform payout",
      status: meta.status || (isFailed ? "FAILED" : "COMPLETED"),
      errorMessage: meta.gatewayMessage || meta.error || null,
      initiatedBy: log.email || "admin",
      createdAt: log.createdAt,
    };
  });

  return {
    totals: {
      allTime: totalRevenue,
      thisMonth: monthRevenue,
      thisWeek: weekRevenue,
      today: todayRevenue,
      currency: "RWF",
    },
    gatewayBalance: balanceResult,
    recentWithdrawals,
    byPlan,
    byMethod,
    successfulCount: payments.filter((p) => ["COMPLETED", "SUCCESS", "SUCCESSFUL"].includes(p.status)).length,
    totalAttemptCount: payments.length,
  };
}

function normalizeLedgerStatus(rawStatus) {
  const s = String(rawStatus || "").trim().toUpperCase();
  if (["COMPLETED", "SUCCESS", "SUCCESSFUL"].includes(s)) return "COMPLETED";
  if (["FAILED", "CANCELLED", "EXPIRED"].includes(s)) return "FAILED";
  if (["REFUNDED"].includes(s)) return "REFUNDED";
  return "PENDING";
}

function getTypeLabel(type) {
  switch (type) {
    case "VAULT_PAYMENT":
      return "Vault Subscription";
    case "WITHDRAWAL":
      return "Withdrawal";
    case "GATEWAY_COLLECTION":
      return "Gateway Collection";
    case "GATEWAY_DISBURSEMENT":
      return "Gateway Payout";
    case "CLINIC_PAYMENT":
      return "Clinic Payment";
    case "WALLET_CREDIT":
      return "Wallet Top-up";
    case "WALLET_DEBIT":
      return "Wallet Spend";
    case "WALLET_REFUND":
      return "Wallet Refund";
    default:
      return type;
  }
}

function buildDateFilter(startDate, endDate) {
  if (!startDate && !endDate) return undefined;
  const createdAt = {};
  if (startDate) createdAt.gte = new Date(startDate);
  if (endDate) {
    const e = new Date(endDate);
    e.setHours(23, 59, 59, 999);
    createdAt.lte = e;
  }
  return createdAt;
}

export async function getFinanceTransactions({
  search,
  type = "ALL",
  status = "ALL",
  plan = "ALL",
  paymentMethod = "ALL",
  startDate,
  endDate,
  page = 1,
  limit = 25,
}) {
  const dateFilter = buildDateFilter(startDate, endDate);
  const createdWhere = dateFilter ? { createdAt: dateFilter } : {};

  const [
    vaultPayments,
    withdrawalLogs,
    gatewayLogs,
    clinicPayments,
    walletTxs,
  ] = await Promise.all([
    prisma.patientVaultPayment.findMany({
      where: createdWhere,
      orderBy: { createdAt: "desc" },
      take: 300,
      include: {
        patient: {
          select: {
            id: true,
            patientNumber: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    }),
    prisma.securityAuditLog.findMany({
      where: {
        ...createdWhere,
        action: { in: ["PLATFORM_FUNDS_WITHDRAWN", "PLATFORM_WITHDRAWAL_FAILED"] },
      },
      orderBy: { createdAt: "desc" },
      take: 300,
    }),
    prisma.gatewayTransactionLog
      .findMany({
        where: createdWhere,
        orderBy: { createdAt: "desc" },
        take: 300,
      })
      .catch(() => []),
    prisma.payment.findMany({
      where: createdWhere,
      orderBy: { createdAt: "desc" },
      take: 300,
      include: {
        patient: {
          select: {
            id: true,
            patientNumber: true,
            firstName: true,
            lastName: true,
            phone: true,
          },
        },
        charge: {
          select: {
            description: true,
            service: { select: { name: true } },
            encounter: {
              select: {
                facility: { select: { name: true } },
              },
            },
          },
        },
      },
    }),
    prisma.walletTransaction.findMany({
      where: createdWhere,
      orderBy: { createdAt: "desc" },
      take: 300,
      include: {
        wallet: {
          select: {
            patient: {
              select: {
                id: true,
                patientNumber: true,
                firstName: true,
                lastName: true,
                phone: true,
              },
            },
          },
        },
      },
    }),
  ]);

  const vaultRefs = new Set(vaultPayments.map((p) => p.customerReference).filter(Boolean));
  const withdrawalRefs = new Set(
    withdrawalLogs
      .map((l) => (l.metadata && typeof l.metadata === "object" ? l.metadata.reference : null))
      .filter(Boolean)
  );

  const unified = [];

  for (const p of vaultPayments) {
    const fullName = p.patient ? `${p.patient.firstName} ${p.patient.lastName}` : "Patient";
    unified.push({
      id: `vault:${p.id}`,
      rawId: p.id,
      type: "VAULT_PAYMENT",
      typeLabel: getTypeLabel("VAULT_PAYMENT"),
      direction: "IN",
      source: "Patient Vault",
      actorName: fullName,
      actorRole: "Patient",
      customerReference: p.customerReference,
      gatewayReference: p.gatewayReference ? `REF-${p.gatewayReference.slice(-6)}` : "—",
      fullGatewayReference: p.gatewayReference || "—",
      plan: p.plan,
      description: `${p.plan} Vault subscription`,
      amount: Number(p.amount) || 0,
      currency: p.currency || "RWF",
      paymentMethod: p.paymentMethod,
      maskedPhone: maskPhone(p.phone),
      status: normalizeLedgerStatus(p.status),
      rawStatus: p.status,
      patientName: fullName,
      patientNumber: p.patient?.patientNumber || "—",
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    });
  }

  for (const log of withdrawalLogs) {
    const meta = log.metadata && typeof log.metadata === "object" ? log.metadata : {};
    const isFailed = log.action === "PLATFORM_WITHDRAWAL_FAILED";
    const status = meta.status
      ? normalizeLedgerStatus(meta.status)
      : isFailed
      ? "FAILED"
      : "COMPLETED";
    unified.push({
      id: `withdrawal:${log.id}`,
      rawId: log.id,
      type: "WITHDRAWAL",
      typeLabel: getTypeLabel("WITHDRAWAL"),
      direction: "OUT",
      source: "Admin Payout",
      actorName: log.email || "Platform Admin",
      actorRole: "Platform Admin",
      customerReference: meta.reference || `WD-${log.id.slice(0, 8)}`,
      gatewayReference: meta.gatewayTransactionId
        ? `TX-${String(meta.gatewayTransactionId).slice(-6)}`
        : meta.referenceId || "—",
      fullGatewayReference: meta.gatewayTransactionId || meta.referenceId || "—",
      plan: "PAYOUT",
      description: meta.gatewayMessage || meta.error || meta.reason || "Platform withdrawal",
      amount: Number(meta.amount) || 0,
      currency: "RWF",
      paymentMethod: meta.telco ? `${meta.telco} MOMO` : "MOBILE_MONEY",
      maskedPhone: meta.phone || "—",
      status,
      rawStatus: meta.gatewayStatus || (isFailed ? "FAILED" : "COMPLETED"),
      patientName: log.email || "Platform Admin",
      patientNumber: meta.phone || "Admin payout",
      createdAt: log.createdAt,
      updatedAt: log.createdAt,
    });
  }

  for (const gw of gatewayLogs) {
    // Avoid duplicating items already represented by Vault or Admin Withdrawal rows
    if (vaultRefs.has(gw.requestTransactionId) || withdrawalRefs.has(gw.requestTransactionId)) {
      continue;
    }
    const txType = gw.type === "DISBURSEMENT" ? "GATEWAY_DISBURSEMENT" : "GATEWAY_COLLECTION";
    const actorRole =
      gw.source === "CLI"
        ? "CLI Script"
        : gw.source === "ADMIN_API"
        ? "Admin API"
        : gw.source === "WEBHOOK"
        ? "Gateway Webhook"
        : "System";
    unified.push({
      id: `gateway:${gw.id}`,
      rawId: gw.id,
      type: txType,
      typeLabel: getTypeLabel(txType),
      direction: gw.direction === "OUT" ? "OUT" : "IN",
      source: gw.source || "Direct Gateway",
      actorName: gw.initiatedBy || actorRole,
      actorRole,
      customerReference: gw.requestTransactionId,
      gatewayReference: gw.gatewayTransactionId
        ? `TX-${gw.gatewayTransactionId.slice(-6)}`
        : gw.referenceNo || "—",
      fullGatewayReference: gw.gatewayTransactionId || gw.referenceNo || "—",
      plan: gw.type,
      description: gw.reason || gw.statusMessage || "Direct IntouchPay call",
      amount: Number(gw.amount) || 0,
      currency: gw.currency || "RWF",
      paymentMethod: gw.telco ? `${gw.telco} MOMO` : "MOBILE_MONEY",
      maskedPhone: maskPhone(gw.phone),
      status: normalizeLedgerStatus(gw.status),
      rawStatus: gw.responseCode ? `${gw.status} (${gw.responseCode})` : gw.status,
      patientName: gw.initiatedBy || actorRole,
      patientNumber: gw.source || "GATEWAY",
      createdAt: gw.createdAt,
      updatedAt: gw.updatedAt,
    });
  }

  for (const cp of clinicPayments) {
    const fullName = cp.patient ? `${cp.patient.firstName} ${cp.patient.lastName}` : "Patient";
    const facilityName = cp.charge?.encounter?.facility?.name || "Clinic";
    const serviceName = cp.charge?.service?.name || cp.charge?.description || "Clinical charge";
    unified.push({
      id: `clinic:${cp.id}`,
      rawId: cp.id,
      type: "CLINIC_PAYMENT",
      typeLabel: getTypeLabel("CLINIC_PAYMENT"),
      direction: "IN",
      source: facilityName,
      actorName: fullName,
      actorRole: "Patient (Clinic)",
      customerReference: cp.reference || `PAY-${cp.id.slice(0, 8)}`,
      gatewayReference: facilityName,
      fullGatewayReference: cp.reference || cp.id,
      plan: "CLINIC",
      description: `${serviceName} • ${facilityName}`,
      amount: Number(cp.amount) || 0,
      currency: cp.currency || "RWF",
      paymentMethod: cp.method,
      maskedPhone: maskPhone(cp.patient?.phone),
      status: normalizeLedgerStatus(cp.status),
      rawStatus: cp.status,
      patientName: fullName,
      patientNumber: cp.patient?.patientNumber || "—",
      createdAt: cp.paidAt || cp.createdAt,
      updatedAt: cp.updatedAt,
    });
  }

  for (const wt of walletTxs) {
    const patient = wt.wallet?.patient;
    const fullName = patient ? `${patient.firstName} ${patient.lastName}` : "Patient";
    const txType =
      wt.type === "CREDIT"
        ? "WALLET_CREDIT"
        : wt.type === "REFUND"
        ? "WALLET_REFUND"
        : "WALLET_DEBIT";
    unified.push({
      id: `wallet:${wt.id}`,
      rawId: wt.id,
      type: txType,
      typeLabel: getTypeLabel(txType),
      direction: wt.type === "DEBIT" ? "OUT" : "IN",
      source: "MedCard Wallet",
      actorName: fullName,
      actorRole: "Patient Wallet",
      customerReference: wt.reference || `WLT-${wt.id.slice(0, 8)}`,
      gatewayReference: "MEDCARD_WALLET",
      fullGatewayReference: wt.reference || wt.id,
      plan: "WALLET",
      description: wt.description || `Wallet ${wt.type.toLowerCase()}`,
      amount: Number(wt.amount) || 0,
      currency: "RWF",
      paymentMethod: "MEDCARD",
      maskedPhone: maskPhone(patient?.phone),
      status: "COMPLETED",
      rawStatus: wt.type,
      patientName: fullName,
      patientNumber: patient?.patientNumber || "—",
      createdAt: wt.createdAt,
      updatedAt: wt.createdAt,
    });
  }

  const filtered = unified.filter((item) => {
    if (type && type !== "ALL") {
      if (type === "GATEWAY") {
        if (!["GATEWAY_COLLECTION", "GATEWAY_DISBURSEMENT"].includes(item.type)) return false;
      } else if (type === "WALLET") {
        if (!["WALLET_CREDIT", "WALLET_DEBIT", "WALLET_REFUND"].includes(item.type)) return false;
      } else if (item.type !== type) {
        return false;
      }
    }

    if (status && status !== "ALL" && item.status !== status.toUpperCase()) {
      return false;
    }

    if (plan && plan !== "ALL") {
      if (!String(item.plan || "").toLowerCase().includes(plan.toLowerCase())) {
        return false;
      }
    }

    if (paymentMethod && paymentMethod !== "ALL") {
      const m = String(item.paymentMethod || "").toUpperCase();
      if (paymentMethod === "MOBILE_MONEY") {
        if (!m.includes("MONEY") && !m.includes("MOMO")) return false;
      } else if (m !== paymentMethod.toUpperCase()) {
        return false;
      }
    }

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      const haystack = [
        item.customerReference,
        item.fullGatewayReference,
        item.actorName,
        item.actorRole,
        item.source,
        item.description,
        item.patientNumber,
        item.maskedPhone,
        item.typeLabel,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  filtered.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Math.min(10000, Number(limit) || 25));
  const total = filtered.length;
  const startIndex = (pageNum - 1) * limitNum;
  const paginated = filtered.slice(startIndex, startIndex + limitNum);

  const summary = filtered.reduce(
    (acc, item) => {
      if (item.status === "COMPLETED") {
        if (item.direction === "IN") acc.totalIn += item.amount;
        else acc.totalOut += item.amount;
      }
      return acc;
    },
    { totalIn: 0, totalOut: 0 }
  );

  return {
    transactions: paginated,
    summary,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(total / limitNum)),
    },
  };
}

export async function getFinanceTransactionDetail(id) {
  const [prefix, rawId] = String(id || "").includes(":")
    ? String(id).split(":", 2)
    : ["vault", String(id)];

  if (prefix === "vault") {
    const payment = await prisma.patientVaultPayment.findUnique({
      where: { id: rawId },
      include: {
        patient: {
          select: {
            id: true,
            patientNumber: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });

    if (payment) {
      const gatewayLog = await prisma.gatewayTransactionLog
        .findUnique({ where: { requestTransactionId: payment.customerReference } })
        .catch(() => null);

      return {
        id: `vault:${payment.id}`,
        type: "VAULT_PAYMENT",
        typeLabel: getTypeLabel("VAULT_PAYMENT"),
        direction: "IN",
        source: "Patient Vault",
        actorName: payment.patient ? `${payment.patient.firstName} ${payment.patient.lastName}` : "Patient",
        actorRole: "Patient",
        actorEmail: payment.patient?.email || null,
        customerReference: payment.customerReference,
        gatewayReference: payment.gatewayReference || "—",
        referenceNo: gatewayLog?.referenceNo || null,
        responseCode: gatewayLog?.responseCode || null,
        statusMessage: gatewayLog?.statusMessage || null,
        plan: payment.plan,
        description: `${payment.plan} Vault subscription`,
        amount: payment.amount,
        currency: payment.currency,
        paymentMethod: payment.paymentMethod,
        maskedPhone: maskPhone(payment.phone),
        status: normalizeLedgerStatus(payment.status),
        rawStatus: payment.status,
        patientName: payment.patient ? `${payment.patient.firstName} ${payment.patient.lastName}` : "—",
        patientNumber: payment.patient ? payment.patient.patientNumber : "—",
        createdAt: payment.createdAt,
        updatedAt: payment.updatedAt,
      };
    }
  }

  if (prefix === "withdrawal") {
    const log = await prisma.securityAuditLog.findUnique({ where: { id: rawId } });
    if (log) {
      const meta = log.metadata && typeof log.metadata === "object" ? log.metadata : {};
      const isFailed = log.action === "PLATFORM_WITHDRAWAL_FAILED";
      return {
        id: `withdrawal:${log.id}`,
        type: "WITHDRAWAL",
        typeLabel: getTypeLabel("WITHDRAWAL"),
        direction: "OUT",
        source: "Admin Payout",
        actorName: log.email || "Platform Admin",
        actorRole: "Platform Admin",
        actorEmail: log.email,
        ipAddress: log.ipAddress || null,
        customerReference: meta.reference || log.id,
        gatewayReference: meta.gatewayTransactionId || meta.referenceId || "—",
        referenceNo: meta.referenceId || null,
        responseCode: meta.responseCode || null,
        statusMessage: meta.gatewayMessage || meta.error || meta.gatewayStatus || null,
        plan: "PAYOUT",
        description: meta.reason || "Platform withdrawal",
        amount: Number(meta.amount) || 0,
        currency: "RWF",
        paymentMethod: meta.telco ? `${meta.telco} MOMO` : "MOBILE_MONEY",
        maskedPhone: meta.phone || "—",
        status: meta.status ? normalizeLedgerStatus(meta.status) : isFailed ? "FAILED" : "COMPLETED",
        rawStatus: meta.gatewayStatus || log.action,
        patientName: log.email || "Platform Admin",
        patientNumber: "Admin Payout",
        createdAt: log.createdAt,
        updatedAt: log.createdAt,
      };
    }
  }

  if (prefix === "gateway") {
    const gw = await prisma.gatewayTransactionLog.findUnique({ where: { id: rawId } });
    if (gw) {
      const txType = gw.type === "DISBURSEMENT" ? "GATEWAY_DISBURSEMENT" : "GATEWAY_COLLECTION";
      return {
        id: `gateway:${gw.id}`,
        type: txType,
        typeLabel: getTypeLabel(txType),
        direction: gw.direction,
        source: gw.source || "Direct Gateway",
        actorName: gw.initiatedBy || "System",
        actorRole: gw.source || "Gateway",
        customerReference: gw.requestTransactionId,
        gatewayReference: gw.gatewayTransactionId || "—",
        referenceNo: gw.referenceNo || null,
        responseCode: gw.responseCode || null,
        statusMessage: gw.statusMessage || null,
        plan: gw.type,
        description: gw.reason || "Direct IntouchPay transaction",
        amount: gw.amount,
        currency: gw.currency,
        paymentMethod: gw.telco ? `${gw.telco} MOMO` : "MOBILE_MONEY",
        maskedPhone: maskPhone(gw.phone),
        status: normalizeLedgerStatus(gw.status),
        rawStatus: gw.status,
        patientName: gw.initiatedBy || "System",
        patientNumber: gw.source || "GATEWAY",
        createdAt: gw.createdAt,
        updatedAt: gw.updatedAt,
      };
    }
  }

  if (prefix === "clinic") {
    const cp = await prisma.payment.findUnique({
      where: { id: rawId },
      include: {
        patient: {
          select: { patientNumber: true, firstName: true, lastName: true, phone: true },
        },
        charge: {
          select: {
            description: true,
            service: { select: { name: true } },
            encounter: { select: { facility: { select: { name: true } } } },
          },
        },
      },
    });
    if (cp) {
      const fullName = cp.patient ? `${cp.patient.firstName} ${cp.patient.lastName}` : "Patient";
      const facilityName = cp.charge?.encounter?.facility?.name || "Clinic";
      return {
        id: `clinic:${cp.id}`,
        type: "CLINIC_PAYMENT",
        typeLabel: getTypeLabel("CLINIC_PAYMENT"),
        direction: "IN",
        source: facilityName,
        actorName: fullName,
        actorRole: "Patient (Clinic)",
        customerReference: cp.reference || cp.id,
        gatewayReference: facilityName,
        plan: "CLINIC",
        description: `${cp.charge?.service?.name || cp.charge?.description || "Clinic charge"} • ${facilityName}`,
        amount: Number(cp.amount) || 0,
        currency: cp.currency,
        paymentMethod: cp.method,
        maskedPhone: maskPhone(cp.patient?.phone),
        status: normalizeLedgerStatus(cp.status),
        rawStatus: cp.status,
        patientName: fullName,
        patientNumber: cp.patient?.patientNumber || "—",
        createdAt: cp.paidAt || cp.createdAt,
        updatedAt: cp.updatedAt,
      };
    }
  }

  if (prefix === "wallet") {
    const wt = await prisma.walletTransaction.findUnique({
      where: { id: rawId },
      include: {
        wallet: {
          select: {
            patient: {
              select: { patientNumber: true, firstName: true, lastName: true, phone: true },
            },
          },
        },
      },
    });
    if (wt) {
      const patient = wt.wallet?.patient;
      const fullName = patient ? `${patient.firstName} ${patient.lastName}` : "Patient";
      const txType =
        wt.type === "CREDIT"
          ? "WALLET_CREDIT"
          : wt.type === "REFUND"
          ? "WALLET_REFUND"
          : "WALLET_DEBIT";
      return {
        id: `wallet:${wt.id}`,
        type: txType,
        typeLabel: getTypeLabel(txType),
        direction: wt.type === "DEBIT" ? "OUT" : "IN",
        source: "MedCard Wallet",
        actorName: fullName,
        actorRole: "Patient Wallet",
        customerReference: wt.reference || wt.id,
        gatewayReference: "MEDCARD_WALLET",
        statusMessage: `Balance: ${wt.balanceBefore} -> ${wt.balanceAfter} RWF`,
        plan: "WALLET",
        description: wt.description || `Wallet ${wt.type.toLowerCase()}`,
        amount: Number(wt.amount) || 0,
        currency: "RWF",
        paymentMethod: "MEDCARD",
        maskedPhone: maskPhone(patient?.phone),
        status: "COMPLETED",
        rawStatus: wt.type,
        patientName: fullName,
        patientNumber: patient?.patientNumber || "—",
        createdAt: wt.createdAt,
        updatedAt: wt.createdAt,
      };
    }
  }

  throw new Error("Transaction not found");
}

export async function exportFinanceTransactions(query, adminUser, context = {}) {
  const { transactions } = await getFinanceTransactions({ ...query, page: 1, limit: 10000 });

  await logAdminAction(
    adminUser,
    "FINANCE_EXPORT_DOWNLOADED",
    { filterQuery: query, recordCount: transactions.length },
    context
  );

  const headers = [
    "Date",
    "Type",
    "Direction",
    "Source",
    "Initiated By",
    "Actor Role",
    "Reference",
    "Gateway Ref",
    "Description",
    "Amount",
    "Currency",
    "Method",
    "Phone (Masked)",
    "Status",
  ];

  const rows = transactions.map((t) => [
    new Date(t.createdAt).toISOString(),
    `"${t.typeLabel}"`,
    `"${t.direction}"`,
    `"${t.source}"`,
    `"${t.actorName}"`,
    `"${t.actorRole}"`,
    `"${t.customerReference}"`,
    `"${t.fullGatewayReference || t.gatewayReference}"`,
    `"${String(t.description || "").replace(/"/g, '""')}"`,
    t.amount,
    t.currency,
    `"${t.paymentMethod}"`,
    `"${t.maskedPhone}"`,
    `"${t.status}"`,
  ]);

  return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
}

export async function withdrawPlatformFunds({ amount, telco, phone, reason }, adminUser, context = {}) {
  const parsedAmount = Number(amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount < 100) {
    const error = new Error("Minimum withdrawal amount is 100 RWF");
    error.statusCode = 400;
    throw error;
  }

  const formattedPhone = normalizeRwandaPhone(phone);
  const withdrawalReference = `WD-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const withdrawalReason = (reason || "").trim() || "MedCard platform withdrawal";

  let gatewayResult;
  try {
    gatewayResult = await requestIntouchDeposit({
      amount: parsedAmount,
      mobilePhone: formattedPhone,
      requestTransactionId: withdrawalReference,
      reason: withdrawalReason,
      withdrawCharge: 1,
      sid: 1,
      meta: {
        initiatedBy: adminUser?.email || "admin",
        actorId: adminUser?.id || null,
        source: "ADMIN_WITHDRAWAL",
      },
    });
  } catch (err) {
    await logAdminAction(
      adminUser,
      "PLATFORM_WITHDRAWAL_FAILED",
      {
        amount: parsedAmount,
        telco: telco || "MTN",
        phone: maskPhone(formattedPhone),
        reference: withdrawalReference,
        reason: withdrawalReason,
        error: err.message,
      },
      context
    );
    throw err;
  }

  const responseCode =
    gatewayResult?.responsecode !== undefined ? String(gatewayResult.responsecode) : "";
  const isAccepted = Boolean(gatewayResult?.success) && responseCode === "2001";

  if (!isAccepted) {
    const gatewayMsg =
      gatewayResult?.statusdesc ||
      (typeof gatewayResult?.message === "string"
        ? gatewayResult.message
        : JSON.stringify(gatewayResult?.message || gatewayResult)) ||
      "IntouchPay rejected the withdrawal request";

    await logAdminAction(
      adminUser,
      "PLATFORM_WITHDRAWAL_FAILED",
      {
        amount: parsedAmount,
        telco: telco || "MTN",
        phone: maskPhone(formattedPhone),
        reference: withdrawalReference,
        reason: withdrawalReason,
        responseCode,
        gatewayMessage: gatewayMsg,
      },
      context
    );

    const error = new Error(`IntouchPay disbursement failed (${responseCode || "error"}): ${gatewayMsg}`);
    error.statusCode = 400;
    throw error;
  }

  const gatewayStatus = gatewayResult?.status || "Successfull";
  const gatewayTransactionId = gatewayResult?.transactionid
    ? String(gatewayResult.transactionid)
    : null;
  const referenceId = gatewayResult?.referenceid
    ? String(gatewayResult.referenceid)
    : gatewayResult?.referenceno
    ? String(gatewayResult.referenceno)
    : null;

  await logAdminAction(
    adminUser,
    "PLATFORM_FUNDS_WITHDRAWN",
    {
      amount: parsedAmount,
      telco: gatewayResult?.provider?.code || telco || "MTN",
      phone: maskPhone(formattedPhone),
      reference: withdrawalReference,
      gatewayTransactionId,
      referenceId,
      responseCode,
      status: "COMPLETED",
      gatewayStatus,
      reason: withdrawalReason,
    },
    context
  );

  return {
    reference: withdrawalReference,
    gatewayTransactionId,
    referenceId,
    responseCode,
    amount: parsedAmount,
    currency: "RWF",
    telco: gatewayResult?.provider?.code || telco || "MTN",
    phone: maskPhone(formattedPhone),
    status: "COMPLETED",
    gatewayStatus,
    estimatedArrival: "Transferred immediately to Mobile Money wallet",
    timestamp: new Date().toISOString(),
  };
}

export async function getAuditLogs({ search, action, page = 1, limit = 50 }) {
  const skip = (Math.max(1, Number(page)) - 1) * Number(limit);
  const where = {};

  if (action && action !== "ALL") {
    where.action = action;
  }

  if (search && search.trim()) {
    const s = search.trim();
    where.OR = [
      { email: { contains: s, mode: "insensitive" } },
      { action: { contains: s, mode: "insensitive" } },
      { ipAddress: { contains: s, mode: "insensitive" } },
    ];
  }

  const [logs, total] = await Promise.all([
    prisma.securityAuditLog.findMany({
      where,
      skip,
      take: Number(limit),
      orderBy: { createdAt: "desc" },
    }),
    prisma.securityAuditLog.count({ where }),
  ]);

  return {
    logs,
    pagination: {
      total,
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / Number(limit)),
    },
  };
}

