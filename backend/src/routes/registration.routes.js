import express from 'express';
import {
  getVaultPlans,
  register,
  verify,
  initiatePayment,
  getPaymentStatus,
  getSubscription,
  getRegistrationDetails,
} from '../controllers/registration.controller.js';

const router = express.Router();

/**
 * @route   GET /api/v1/registration/plans
 * @desc    Get current public Vault plans and pricing
 * @access  Public
 */
router.get('/plans', getVaultPlans);

/**
 * @route   POST /api/v1/registration/register
 * @desc    Register a new patient
 * @access  Public
 */
router.post('/register', register);

/**
 * @route   POST /api/v1/registration/verify
 * @desc    Verify email with code
 * @access  Public
 */
router.post('/verify', verify);

/**
 * @route   POST /api/v1/registration/payment/initiate
 * @desc    Initiate an IntouchPay Mobile Money collection
 * @access  Public
 */
router.post('/payment/initiate', initiatePayment);

/**
 * @route   GET /api/v1/registration/payment/:paymentId/status
 * @desc    Check an IntouchPay collection and activate the subscription on success
 * @access  Public
 */
router.get('/payment/:paymentId/status', getPaymentStatus);

/**
 * @route   GET /api/v1/registration/subscription/:patientId
 * @desc    Get patient subscription
 * @access  Public (token required in header)
 */
router.get('/subscription/:patientId', getSubscription);

/**
 * @route   GET /api/v1/registration/details/:email
 * @desc    Get registration details by email
 * @access  Public
 */
router.get('/details/:email', getRegistrationDetails);

export default router;
