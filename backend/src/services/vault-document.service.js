import prisma from "../config/database.js";
import {
  uploadDocumentToStorage,
  getSignedDocumentUrl,
  deleteDocumentFromStorage,
} from "./storage.service.js";

const ALLOWED_TYPES = [
  "MEDICAL_REPORT",
  "LAB_RESULT",
  "RADIOLOGY_REPORT",
  "PRESCRIPTION",
  "REFERRAL",
  "INSURANCE_DOCUMENT",
  "IDENTIFICATION",
  "OTHER",
];

function notFound(msg) {
  const e = new Error(msg);
  e.statusCode = 404;
  return e;
}
function forbidden(msg) {
  const e = new Error(msg);
  e.statusCode = 403;
  return e;
}
function bad(msg) {
  const e = new Error(msg);
  e.statusCode = 400;
  return e;
}

let cachedUploaderId = null;
async function getUploaderId() {
  if (cachedUploaderId) return cachedUploaderId;
  const uploader =
    (await prisma.user.findFirst({ where: { role: "PLATFORM_ADMIN" }, select: { id: true } })) ||
    (await prisma.user.findFirst({ select: { id: true } }));
  if (uploader) {
    cachedUploaderId = uploader.id;
  }
  return cachedUploaderId;
}

/**
 * Verify that the patient is on an active PREMIUM plan.
 */
async function assertPremium(patientId) {
  const sub = await prisma.patientSubscription.findFirst({
    where: {
      patientId,
      plan: "PREMIUM",
      status: "ACTIVE",
      OR: [{ endDate: null }, { endDate: { gte: new Date() } }],
    },
    select: { id: true },
  });

  if (!sub) {
    throw forbidden(
      "Document uploads are available on the Premium plan. Upgrade to unlock this feature."
    );
  }
}

/**
 * Verify that profileId belongs to the logged-in patient (or their dependent).
 */
async function assertOwnedProfile(ownerId, profileId) {
  if (ownerId === profileId) {
    const p = await prisma.patient.findUnique({
      where: { id: ownerId },
      select: { id: true },
    });
    if (!p) throw notFound("Patient profile not found");
    return p;
  }

  const dep = await prisma.patient.findFirst({
    where: { id: profileId, guardianId: ownerId },
    select: { id: true },
  });
  if (!dep) throw notFound("Profile not found or not accessible");
  return dep;
}

/**
 * POST /api/v1/vault/profiles/:profileId/documents
 * Upload a medical document for the given profile (Premium only).
 *
 * Expects multipart/form-data with:
 *   - file    (required) — PDF / JPEG / PNG / WebP ≤ 15 MB
 *   - title   (required) — display name, 1–200 chars
 *   - type    (required) — one of ALLOWED_TYPES
 *   - description (optional)
 */
export async function uploadDocument(req, res) {
  try {
    const ownerId = req.user.id;
    const { profileId } = req.params;

    // 1. Fast parallel validation: profile ownership + Premium plan + uploader ID
    const [profile, , uploaderId] = await Promise.all([
      assertOwnedProfile(ownerId, profileId),
      assertPremium(ownerId),
      getUploaderId(),
    ]);

    if (!uploaderId) {
      throw new Error("No system user available to record document ownership.");
    }

    // 2. Validate required fields
    const { title, type, description = "" } = req.body;
    if (!title || title.trim().length === 0 || title.length > 200) {
      throw bad("Title is required and must be between 1 and 200 characters.");
    }
    if (!type || !ALLOWED_TYPES.includes(type.toUpperCase())) {
      throw bad(`Document type must be one of: ${ALLOWED_TYPES.join(", ")}`);
    }

    // 3. Ensure a file was actually included
    if (!req.file) {
      throw bad("A file (PDF, JPEG, PNG or WebP) is required.");
    }

    // 4. Upload to Supabase Storage
    const storagePath = await uploadDocumentToStorage(
      profile.id,
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype
    );

    // 5. Save document record in database (with storage rollback if DB fails)
    let doc;
    try {
      doc = await prisma.medicalDocument.create({
        data: {
          patientId: profile.id,
          encounterId: null, // null identifies self-uploaded patient documents
          uploadedById: uploaderId,
          type: type.toUpperCase(),
          title: title.trim(),
          description: description?.trim() || null,
          fileUrl: storagePath,
          mimeType: req.file.mimetype,
        },
      });
    } catch (dbErr) {
      await deleteDocumentFromStorage(storagePath);
      throw dbErr;
    }

    res.status(201).json({
      success: true,
      message: "Document uploaded successfully.",
      data: {
        id: doc.id,
        title: doc.title,
        type: doc.type,
        mimeType: doc.mimeType,
        createdAt: doc.createdAt,
      },
    });
  } catch (err) {
    console.error("[uploadDocument]", err.message);
    res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : "Failed to upload document.",
    });
  }
}

/**
 * GET /api/v1/vault/profiles/:profileId/documents/:documentId/download
 * Returns a 15-minute signed URL for a private document.
 */
export async function getDocumentDownloadUrl(req, res) {
  try {
    const ownerId = req.user.id;
    const { profileId, documentId } = req.params;

    await assertOwnedProfile(ownerId, profileId);

    const doc = await prisma.medicalDocument.findFirst({
      where: { id: documentId, patientId: profileId },
      select: { id: true, fileUrl: true, title: true, mimeType: true },
    });

    if (!doc) throw notFound("Document not found.");

    const signedUrl = await getSignedDocumentUrl(doc.fileUrl);

    res.json({
      success: true,
      data: {
        signedUrl,
        expiresInSeconds: 900,
        title: doc.title,
        mimeType: doc.mimeType,
      },
    });
  } catch (err) {
    console.error("[getDocumentDownloadUrl]", err.message);
    res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : "Could not generate download link.",
    });
  }
}

/**
 * DELETE /api/v1/vault/profiles/:profileId/documents/:documentId
 * Remove a patient-uploaded document (Premium only).
 * Documents uploaded by clinicians cannot be deleted by the patient.
 */
export async function deleteDocument(req, res) {
  try {
    const ownerId = req.user.id;
    const { profileId, documentId } = req.params;

    await assertOwnedProfile(ownerId, profileId);

    const doc = await prisma.medicalDocument.findFirst({
      where: { id: documentId, patientId: profileId },
      select: { id: true, fileUrl: true, encounterId: true },
    });

    if (!doc) throw notFound("Document not found.");

    // Documents attached to a clinical encounter cannot be deleted by the patient
    if (doc.encounterId) {
      throw forbidden("Clinical documents released by a healthcare facility cannot be deleted.");
    }

    // Delete from storage first, then remove the DB record
    await deleteDocumentFromStorage(doc.fileUrl);
    await prisma.medicalDocument.delete({ where: { id: documentId } });

    res.json({ success: true, message: "Document deleted." });
  } catch (err) {
    console.error("[deleteDocument]", err.message);
    res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : "Could not delete document.",
    });
  }
}

