import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { sendVerificationEmail, sendWelcomeEmail } from './email.service.js';
import {
  requestPayment as requestIntouchPayment,
  getTransactionStatus as getIntouchTransactionStatus,
} from './intouchpay.service.js';
import { getVaultPlanById } from './vault-plan.service.js';

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL,
});

const prisma = new PrismaClient({
  adapter,
});

function generateVerificationCode() {
  return crypto.randomInt(100000, 999999).toString();
}

function calculateExpiration() {
  return new Date(Date.now() + 10 * 60 * 1000);
}

/**
 * Register a patient or resume checkout for a previously verified account.
 */
export async function registerPatient(data) {
  const { phone, password, firstName, lastName, plan } = data;
  const email = data.email.trim().toLowerCase();

  const existingPatient = await prisma.patient.findFirst({
    where: { email },
  });

  if (existingPatient) {
    const passwordMatches =
      existingPatient.passwordHash &&
      await bcrypt.compare(password, existingPatient.passwordHash);

    if (!passwordMatches) {
      throw new Error('Email already registered');
    }

    const activeSubscription = await getPatientSubscription(existingPatient.id);
    return {
      success: true,
      alreadyVerified: true,
      hasActiveSubscription: Boolean(activeSubscription),
      patientId: existingPatient.id,
      message: activeSubscription
        ? 'Email already verified and subscription is active.'
        : 'Email already verified. Continue to payment.',
    };
  }

  const pendingRegistration = await prisma.verificationCode.findUnique({
    where: { email },
  });

  const code = generateVerificationCode();
  const expiresAt = calculateExpiration();
  const passwordHash = await bcrypt.hash(password, 10);

  if (pendingRegistration) {
    await prisma.verificationCode.update({
      where: { id: pendingRegistration.id },
      data: {
        code,
        expiresAt,
        verified: false,
        passwordHash,
        phone,
        firstName,
        lastName,
        plan,
      },
    });
  } else {
    await prisma.verificationCode.create({
      data: {
        email,
        code,
        expiresAt,
        passwordHash,
        phone,
        firstName,
        lastName,
        plan,
      },
    });
  }

  try {
    await sendVerificationEmail(email, code);
  } catch (error) {
    console.error('Verification email delivery failed:', error);
    throw new Error('Failed to send verification email');
  }

  return {
    success: true,
    message: 'Registration successful. Please check your email for verification code.',
    email,
  };
}

/**
 * Verify email with code and create patient account.
 */
export async function verifyEmail(email, code) {
  email = email.trim().toLowerCase();
  const verificationCode = await prisma.verificationCode.findFirst({
    where: {
      email,
      code,
      verified: false,
      expiresAt: { gte: new Date() },
    },
  });

  if (!verificationCode) {
    throw new Error('Invalid or expired verification code');
  }

  const existingPatient = await prisma.patient.findFirst({
    where: { email },
  });

  if (existingPatient) {
    await prisma.verificationCode.update({
      where: { id: verificationCode.id },
      data: { verified: true },
    });
    return {
      success: true,
      message: 'Email already verified',
      patientId: existingPatient.id,
    };
  }

  const patient = await prisma.patient.create({
    data: {
      patientNumber: `PAT${Date.now().toString().slice(-8)}`,
      firstName: verificationCode.firstName || 'Patient',
      lastName: verificationCode.lastName || 'User',
      email: verificationCode.email,
      phone: verificationCode.phone,
      passwordHash: verificationCode.passwordHash,
    },
  });

  await prisma.verificationCode.update({
    where: { id: verificationCode.id },
    data: { verified: true },
  });

  return {
    success: true,
    message: 'Email verified successfully',
    patientId: patient.id,
    email: patient.email,
  };
}

function formatRwandaPhone(phone) {
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('250')) {
    digits = `0${digits.slice(3)}`;
  } else if (digits.length === 9) {
    digits = `0${digits}`;
  }

  if (!/^0\d{9}$/.test(digits)) {
    throw new Error('Enter a valid Rwanda mobile number to receive the payment prompt');
  }

  return {
    local: digits,
    international: `250${digits.slice(1)}`,
  };
}

function mapIntouchOutcome(result, attemptCreatedAt = null) {
  const responseCode =
    result?.responsecode !== undefined ? String(result.responsecode) : '';
  const statusText = String(result?.status || '').trim().toLowerCase();

  if (responseCode === '01') {
    return 'SUCCESS';
  }

  if (responseCode === '1000' || statusText === 'pending') {
    return 'PENDING';
  }

  // IntouchPay can briefly return 3100 ("Transaction Doesn't Exist") right after initiation.
  if (
    responseCode === '3100' &&
    attemptCreatedAt &&
    Date.now() - new Date(attemptCreatedAt).getTime() < 30000
  ) {
    return 'PENDING';
  }

  if (
    result?.success === false ||
    ['failed', 'cancelled', 'expired'].includes(statusText) ||
    (responseCode && responseCode !== '1000' && responseCode !== '01')
  ) {
    return 'FAILED';
  }

  return 'PENDING';
}

async function finalizeVaultPayment(attempt, outcome) {
  if (outcome === 'SUCCESS') {
    const planConfig = await getVaultPlanById(attempt.plan);
    const subscriptionEndDate =
      planConfig && planConfig.billingCycle !== 'one_time' && planConfig.durationDays
        ? new Date(Date.now() + planConfig.durationDays * 24 * 60 * 60 * 1000)
        : null;

    const subscription = await prisma.$transaction(async (tx) => {
      const claim = await tx.patientVaultPayment.updateMany({
        where: {
          id: attempt.id,
          status: { in: ['PENDING', 'INITIATING'] },
        },
        data: { status: 'PROCESSING' },
      });

      if (claim.count === 0) {
        const current = await tx.patientVaultPayment.findUnique({
          where: { id: attempt.id },
        });
        if (current?.status === 'SUCCESS') return null;
        throw new Error('Payment status is being updated. Please check again shortly.');
      }

      const existingSubscription = await tx.patientSubscription.findFirst({
        where: { paymentReference: attempt.customerReference },
      });
      if (existingSubscription) {
        await tx.patientVaultPayment.update({
          where: { id: attempt.id },
          data: { status: 'SUCCESS' },
        });
        return existingSubscription;
      }

      const activeSubscription = await tx.patientSubscription.findFirst({
        where: {
          patientId: attempt.patientId,
          status: 'ACTIVE',
          OR: [{ endDate: null }, { endDate: { gte: new Date() } }],
        },
      });
      if (activeSubscription) {
        if (activeSubscription.plan !== 'BASIC' || attempt.plan !== 'PREMIUM') {
          throw new Error('The active vault plan cannot be changed by this payment');
        }
        await tx.patientSubscription.update({
          where: { id: activeSubscription.id },
          data: { status: 'UPGRADED' },
        });
      }

      const created = await tx.patientSubscription.create({
        data: {
          patientId: attempt.patientId,
          plan: attempt.plan,
          amount: attempt.amount,
          currency: 'RWF',
          paymentMethod: attempt.paymentMethod,
          paymentReference: attempt.customerReference,
          startDate: new Date(),
          endDate: subscriptionEndDate,
          status: 'ACTIVE',
        },
      });

      await tx.patientVaultPayment.update({
        where: { id: attempt.id },
        data: { status: 'SUCCESS' },
      });
      return created;
    });

    if (subscription && attempt.patient?.email) {
      try {
        await sendWelcomeEmail(attempt.patient.email, attempt.patient.firstName, attempt.plan);
      } catch (emailError) {
        console.error('Failed to send welcome email:', emailError);
      }
    }
    return { status: 'SUCCESS' };
  }

  if (outcome === 'FAILED') {
    await prisma.patientVaultPayment.updateMany({
      where: { id: attempt.id, status: { in: ['PENDING', 'INITIATING'] } },
      data: { status: 'FAILED' },
    });
    return { status: 'FAILED' };
  }

  await prisma.patientVaultPayment.updateMany({
    where: { id: attempt.id, status: 'INITIATING' },
    data: { status: 'PENDING' },
  });
  return { status: 'PENDING' };
}

/**
 * Start an IntouchPay Mobile Money collection for a verified patient.
 */
export async function initiateVaultPayment(patientId, plan, paymentMethod, paymentPhone) {
  const normalizedPlan = String(plan || '').toUpperCase();
  const planConfig = await getVaultPlanById(normalizedPlan);
  if (!planConfig || !planConfig.isActive) {
    throw new Error('Invalid or inactive vault plan');
  }
  const amount = planConfig.priceRwf;
  if (paymentMethod !== 'MOBILE_MONEY') {
    throw new Error('Invalid payment method');
  }

  const patient = await prisma.patient.findUnique({
    where: { id: patientId },
  });
  if (!patient || !patient.email) {
    throw new Error('Verified patient account not found');
  }
  if (typeof paymentPhone !== 'string' || !paymentPhone.trim()) {
    throw new Error('A phone number is required for Mobile Money payment');
  }
  const phone = formatRwandaPhone(paymentPhone);
  const customerReference = `MC-${crypto.randomUUID()}`;
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Patient" WHERE "id" = ${patientId} FOR UPDATE`;

    const activeSubscription = await tx.patientSubscription.findFirst({
      where: {
        patientId,
        status: 'ACTIVE',
        OR: [{ endDate: null }, { endDate: { gte: new Date() } }],
      },
    });
    if (activeSubscription && !(activeSubscription.plan === 'BASIC' && plan === 'PREMIUM')) {
      throw new Error(
        activeSubscription.plan === 'PREMIUM'
          ? 'Your Premium vault is already active'
          : 'Only Basic-to-Premium upgrades are available while a plan is active',
      );
    }

    const pendingPayment = await tx.patientVaultPayment.findFirst({
      where: {
        patientId,
        status: { in: ['INITIATING', 'PENDING', 'PROCESSING'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (pendingPayment) {
      if (pendingPayment.plan !== plan) {
        throw new Error('A different vault payment is already in progress');
      }
      return { payment: pendingPayment, reused: true };
    }

    const payment = await tx.patientVaultPayment.create({
      data: {
        patientId,
        plan,
        amount,
        paymentMethod,
        phone: paymentPhone.trim(),
        customerReference,
        status: 'INITIATING',
      },
    });
    return { payment, reused: false };
  });

  if (result.reused) {
    return {
      paymentId: result.payment.id,
      status: result.payment.status,
      phone: result.payment.phone,
      message: 'A payment is already in progress for this account.',
    };
  }

  const attempt = result.payment;

  try {
    const gatewayResult = await requestIntouchPayment({
      amount,
      mobilePhone: phone.international,
      requestTransactionId: customerReference,
      meta: {
        initiatedBy: patient.email,
        actorId: patient.id,
        source: 'VAULT_CHECKOUT',
        reason: `Patient Vault ${normalizedPlan}`,
      },
    });

    const responseCode =
      gatewayResult?.responsecode !== undefined
        ? String(gatewayResult.responsecode)
        : '';

    if (
      !gatewayResult?.success ||
      !gatewayResult?.transactionid ||
      (responseCode !== '1000' && responseCode !== '01')
    ) {
      throw new Error(
        `IntouchPay did not accept the payment request: ${gatewayResult?.message || 'unknown response'}`
      );
    }

    const payment = await prisma.patientVaultPayment.update({
      where: { id: attempt.id },
      data: {
        gatewayReference: String(gatewayResult.transactionid),
        status: 'PENDING',
      },
    });

    if (responseCode === '01') {
      await finalizeVaultPayment({ ...payment, patient }, 'SUCCESS');
      return {
        paymentId: payment.id,
        status: 'SUCCESS',
        phone: payment.phone,
        message: 'Payment confirmed.',
      };
    }

    return {
      paymentId: payment.id,
      status: payment.status,
      phone: payment.phone,
      message: 'Payment prompt sent. Approve it on your phone.',
    };
  } catch (error) {
    await prisma.patientVaultPayment.update({
      where: { id: attempt.id },
      data: { status: 'FAILED' },
    });
    throw error;
  }
}

/**
 * Poll IntouchPay and activate the subscription only after confirmed success.
 */
export async function getVaultPaymentStatus(paymentId, ownerId) {
  const attempt = await prisma.patientVaultPayment.findUnique({
    where: { id: paymentId },
    include: { patient: true },
  });
  if (!attempt) throw new Error('Payment attempt not found');
  if (ownerId && attempt.patientId !== ownerId) throw new Error('Payment attempt not found');
  if (attempt.status === 'SUCCESS' || attempt.status === 'FAILED') {
    return { status: attempt.status };
  }
  if (attempt.status === 'PROCESSING') return { status: 'PENDING' };
  if (!attempt.gatewayReference) return { status: attempt.status };

  const result = await getIntouchTransactionStatus({
    requestTransactionId: attempt.customerReference,
    transactionId: attempt.gatewayReference,
  });

  const outcome = mapIntouchOutcome(result, attempt.createdAt);
  if (outcome === 'FAILED') {
    console.warn('[IntouchPay Status] Vault payment failed:', {
      paymentId: attempt.id,
      requestTransactionId: attempt.customerReference,
      transactionId: attempt.gatewayReference,
      responsecode: result?.responsecode,
      status: result?.status,
      message: result?.message,
    });
  }
  const finalized = await finalizeVaultPayment(attempt, outcome);
  return outcome === 'FAILED' && result?.message
    ? { ...finalized, message: String(result.message) }
    : finalized;
}

/**
 * Verify an IntouchPay webhook callback against getTransactionStatus and finalize payment.
 */
export async function processIntouchVaultCallback({
  requestTransactionId,
  transactionId,
}) {
  if (!requestTransactionId) {
    return { found: false, reason: 'missing_request_transaction_id' };
  }

  const attempt = await prisma.patientVaultPayment.findUnique({
    where: { customerReference: String(requestTransactionId) },
    include: { patient: true },
  });

  if (!attempt) {
    return { found: false, reason: 'not_a_vault_payment' };
  }

  if (attempt.status === 'SUCCESS' || attempt.status === 'FAILED') {
    return { found: true, status: attempt.status, alreadyFinalized: true };
  }

  const resolvedTransactionId =
    attempt.gatewayReference || (transactionId ? String(transactionId) : null);

  if (!resolvedTransactionId) {
    return { found: true, status: attempt.status, skipped: 'missing_gateway_reference' };
  }

  if (
    attempt.gatewayReference &&
    transactionId &&
    attempt.gatewayReference !== String(transactionId)
  ) {
    console.warn('[IntouchPay Webhook] Transaction ID mismatch ignored:', {
      requestTransactionId,
      expected: attempt.gatewayReference,
      received: transactionId,
    });
    return { found: true, status: attempt.status, rejected: 'transaction_id_mismatch' };
  }

  const verified = await getIntouchTransactionStatus({
    requestTransactionId: attempt.customerReference,
    transactionId: resolvedTransactionId,
  });

  const outcome = mapIntouchOutcome(verified, attempt.createdAt);
  const finalized = await finalizeVaultPayment(attempt, outcome);

  return {
    found: true,
    status: finalized.status,
    verified: true,
  };
}

/**
 * Get registration details by email (for payment plan info).
 */
export async function getRegistrationDetails(email) {
  const verificationCode = await prisma.verificationCode.findFirst({
    where: {
      email: email.trim().toLowerCase(),
      verified: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!verificationCode) return null;
  return {
    plan: verificationCode.plan,
    firstName: verificationCode.firstName,
    lastName: verificationCode.lastName,
  };
}

export async function getPatientSubscription(patientId) {
  return prisma.patientSubscription.findFirst({
    where: {
      patientId,
      status: 'ACTIVE',
      OR: [{ endDate: null }, { endDate: { gte: new Date() } }],
    },
    orderBy: { createdAt: 'desc' },
  });
}
