import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { successResponse, errorResponse, UserRole, QUEUES } from '@smartload/shared';
import { parsePagination, buildPaginationMeta } from '@smartload/shared';
import { PODStatus, POStatus } from '@prisma/client';
import { enqueuePodDispatchNotifications } from '../../workers/pod-creation.processor.js';
import { dataUrlToBuffer, uploadObject } from '../../lib/object-storage.js';
import { generatePodPdfBuffer } from './pod-pdf.service.js';
import { emitPodConfirmed } from '../../renverse/emit-pod-confirmed.js';
import { orgForSession } from '../../renverse/job-meter.js';

export const podRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/v1/pod/link/:token — PUBLIC
  fastify.get('/link/:token', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const { token } = request.params as { token: string };

    const pod = await fastify.prisma.proofOfDelivery.findUnique({
      where: { linkToken: token },
      include: {
        session: {
          include: {
            purchaseOrder: {
              include: {
                client: true,
                lineItems: {
                  include: { variant: { include: { product: true } } },
                },
              },
            },
            vehicle: true,
          },
        },
        lineItems: {
          include: { lineItem: { include: { variant: { include: { product: true } } } } },
        },
      },
    });

    if (!pod) return reply.code(404).send(errorResponse('POD link not found'));
    if (new Date() > pod.linkExpiresAt) {
      await fastify.prisma.proofOfDelivery.update({
        where: { id: pod.id },
        data: { status: PODStatus.EXPIRED },
      });
      return reply.code(410).send(errorResponse('This delivery acknowledgement link has expired'));
    }

    return reply.send(successResponse(pod));
  });

  // POST /api/v1/pod/:id/request-otp — PUBLIC
  fastify.post('/:id/request-otp', {
    config: { rateLimit: { max: 5, timeWindow: '10 minutes' } },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { receiverPhone } = z.object({ receiverPhone: z.string().min(10) }).parse(request.body);

    const pod = await fastify.prisma.proofOfDelivery.findUnique({ where: { id } });
    if (!pod) return reply.code(404).send(errorResponse('POD not found'));
    if (new Date() > pod.linkExpiresAt) return reply.code(410).send(errorResponse('Link expired'));

    const otp = crypto.randomInt(100000, 999999).toString();
    const hashedOtp = await bcrypt.hash(otp, 10);
    const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await fastify.prisma.proofOfDelivery.update({
      where: { id },
      data: { otpHash: hashedOtp, otpExpiresAt, receiverPhone, status: PODStatus.LINK_SENT, otpAttempts: 0 },
    });

    // Queue SMS + WhatsApp OTP notifications
    const { Queue } = await import('bullmq');
    const notifQueue = new Queue(QUEUES.NOTIFICATIONS, {
      connection: {
        host: new URL(process.env.REDIS_URL || 'redis://localhost:6379').hostname,
        port: parseInt(new URL(process.env.REDIS_URL || 'redis://localhost:6379').port || '6379'),
      },
    });
    try {
      await notifQueue.add('pod-otp-sms', {
        channel: 'SMS',
        recipientPhone: receiverPhone,
        type: 'POD_OTP',
        variables: { otp, expiryMinutes: '10' },
      });
      // Also send WhatsApp OTP for better reachability
      await notifQueue.add('pod-otp-wa', {
        channel: 'WHATSAPP',
        recipientPhone: receiverPhone,
        type: 'POD_OTP',
        variables: { otp, expiryMinutes: '10' },
      });
    } finally {
      await notifQueue.close();
    }

    const maskedPhone = receiverPhone.slice(0, 3) + 'XXXXXX' + receiverPhone.slice(-2);
    return reply.send(successResponse({ message: `OTP sent to ${maskedPhone}` }));
  });

  // POST /api/v1/pod/:id/resend-otp — PUBLIC (resend to already-registered phone, no phone param needed)
  fastify.post('/:id/resend-otp', {
    config: { rateLimit: { max: 3, timeWindow: '10 minutes' } },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };

    const pod = await fastify.prisma.proofOfDelivery.findUnique({ where: { id } });
    if (!pod) return reply.code(404).send(errorResponse('POD not found'));
    if (new Date() > pod.linkExpiresAt) return reply.code(410).send(errorResponse('Link expired'));
    if (!pod.receiverPhone) return reply.code(400).send(errorResponse('No phone registered — use request-otp first'));

    const otp = crypto.randomInt(100000, 999999).toString();
    const hashedOtp = await bcrypt.hash(otp, 10);
    const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await fastify.prisma.proofOfDelivery.update({
      where: { id },
      data: { otpHash: hashedOtp, otpExpiresAt, otpAttempts: 0 },
    });

    const { Queue } = await import('bullmq');
    const notifQueue = new Queue(QUEUES.NOTIFICATIONS, {
      connection: {
        host: new URL(process.env.REDIS_URL || 'redis://localhost:6379').hostname,
        port: parseInt(new URL(process.env.REDIS_URL || 'redis://localhost:6379').port || '6379'),
      },
    });
    try {
      await notifQueue.add('pod-otp-resend-sms', {
        channel: 'SMS',
        recipientPhone: pod.receiverPhone,
        type: 'POD_OTP',
        variables: { otp, expiryMinutes: '10' },
      });
      await notifQueue.add('pod-otp-resend-wa', {
        channel: 'WHATSAPP',
        recipientPhone: pod.receiverPhone,
        type: 'POD_OTP',
        variables: { otp, expiryMinutes: '10' },
      });
    } finally {
      await notifQueue.close();
    }

    return reply.send(successResponse({ message: 'OTP resent successfully' }));
  });

  // POST /api/v1/pod/:id/verify-otp — PUBLIC
  fastify.post('/:id/verify-otp', {
    config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { otp } = z.object({ otp: z.string().length(6) }).parse(request.body);

    const pod = await fastify.prisma.proofOfDelivery.findUnique({ where: { id } });
    if (!pod) return reply.code(404).send(errorResponse('POD not found'));
    if (!pod.otpHash || !pod.otpExpiresAt) return reply.code(400).send(errorResponse('OTP not requested'));
    if (new Date() > pod.otpExpiresAt) return reply.code(400).send(errorResponse('OTP expired. Request a new one.'));
    if (pod.otpAttempts >= 5) return reply.code(429).send(errorResponse('Too many failed attempts. Request a new OTP.'));

    const valid = await bcrypt.compare(otp, pod.otpHash);
    if (!valid) {
      await fastify.prisma.proofOfDelivery.update({
        where: { id },
        data: { otpAttempts: { increment: 1 } },
      });
      return reply.code(400).send(errorResponse('Invalid OTP'));
    }

    await fastify.prisma.proofOfDelivery.update({
      where: { id },
      data: { status: PODStatus.OTP_VERIFIED },
    });

    // Issue short-lived POD token (double cast needed — POD payload is not the standard JwtPayload)
    const podToken = fastify.jwt.sign(
      { podId: id, type: 'pod' } as unknown as Parameters<typeof fastify.jwt.sign>[0],
      { expiresIn: '2h' },
    );

    return reply.send(successResponse({ podToken }));
  });

  // POST /api/v1/pod/:id/acknowledge — PUBLIC (pod-token)
  fastify.post('/:id/acknowledge', async (request, reply) => {
    const { id } = request.params as { id: string };

    // Verify POD-scoped JWT
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return reply.code(401).send(errorResponse('POD token required'));
    }
    try {
      const decoded = fastify.jwt.verify<{ podId: string; type: string }>(authHeader.slice(7));
      if (decoded.type !== 'pod' || decoded.podId !== id) {
        return reply.code(403).send(errorResponse('Invalid POD token'));
      }
    } catch {
      return reply.code(401).send(errorResponse('Invalid or expired POD token'));
    }

    const MAX_DATA_URL_CHARS = 6_500_000;
    const dto = z.object({
      receiverName: z.string().min(1),
      acknowledgedItems: z.array(z.object({
        lineItemId: z.string(),
        acknowledgedBoxes: z.number().int().min(0),
        discrepancyReason: z.string().optional(),
      })),
      discrepancyNotes: z.string().optional(),
      geoLat: z.number().optional(),
      geoLng: z.number().optional(),
      signatureDataUrl: z.string().max(MAX_DATA_URL_CHARS).optional(),
      deliveryPhotoDataUrl: z.string().max(MAX_DATA_URL_CHARS).optional(),
    }).parse(request.body);

    const pod = await fastify.prisma.proofOfDelivery.findUnique({
      where: { id },
      include: { lineItems: true },
    });

    if (!pod) return reply.code(404).send(errorResponse('POD not found'));
    if (pod.status === PODStatus.ACKNOWLEDGED || pod.status === PODStatus.DISPUTED) {
      return reply.code(400).send(errorResponse('POD already acknowledged'));
    }

    let hasDiscrepancy = false;

    await fastify.prisma.$transaction(async (tx) => {
      for (const item of dto.acknowledgedItems) {
        const podLineItem = pod.lineItems.find((li) => li.lineItemId === item.lineItemId);
        if (!podLineItem) continue;

        const discrepancyBoxes = podLineItem.deliveredBoxes - item.acknowledgedBoxes;
        if (discrepancyBoxes > 0) hasDiscrepancy = true;

        await tx.pODLineItem.update({
          where: { id: podLineItem.id },
          data: {
            acknowledgedBoxes: item.acknowledgedBoxes,
            discrepancyBoxes: Math.max(0, discrepancyBoxes),
            discrepancyReason: item.discrepancyReason,
          },
        });
      }

      const newStatus = hasDiscrepancy ? PODStatus.DISPUTED : PODStatus.ACKNOWLEDGED;

      await tx.proofOfDelivery.update({
        where: { id },
        data: {
          status: newStatus,
          receiverName: dto.receiverName,
          geoLat: dto.geoLat,
          geoLng: dto.geoLng,
          discrepancyNotes: dto.discrepancyNotes,
          acknowledgedAt: new Date(),
        },
      });

      // Update PO status to DELIVERED
      const session = await tx.dispatchSession.findUnique({ where: { id: pod.sessionId } });
      if (session) {
        await tx.purchaseOrder.update({
          where: { id: session.poId },
          data: { status: POStatus.DELIVERED },
        });
      }
    });

    let signatureImageUrl: string | null = null;
    if (dto.signatureDataUrl) {
      const parsed = dataUrlToBuffer(dto.signatureDataUrl);
      if (parsed) {
        if (parsed.buffer.length > 4 * 1024 * 1024) {
          fastify.log.warn('POD signature image exceeds 4MB; skipped');
        } else {
          try {
            signatureImageUrl = await uploadObject(
              `pod/${id}/signature-${Date.now()}.png`,
              parsed.buffer,
              parsed.contentType || 'image/png',
            );
            await fastify.prisma.proofOfDelivery.update({
              where: { id },
              data: { signatureImageUrl },
            });
          } catch (err) {
            fastify.log.warn({ err }, 'POD signature upload failed (check S3 / MinIO env)');
          }
        }
      }
    }

    let receiverPhotoUrl: string | null = null;
    if (dto.deliveryPhotoDataUrl) {
      const parsed = dataUrlToBuffer(dto.deliveryPhotoDataUrl);
      if (parsed) {
        if (parsed.buffer.length > 4 * 1024 * 1024) {
          fastify.log.warn('POD delivery photo exceeds 4MB; skipped');
        } else {
          const ext = (parsed.contentType || '').includes('png') ? 'png' : 'jpg';
          try {
            receiverPhotoUrl = await uploadObject(
              `pod/${id}/delivery-photo-${Date.now()}.${ext}`,
              parsed.buffer,
              parsed.contentType || 'image/jpeg',
            );
            await fastify.prisma.proofOfDelivery.update({
              where: { id },
              data: { receiverPhotoUrl },
            });
          } catch (err) {
            fastify.log.warn({ err }, 'POD delivery photo upload failed (check S3 / MinIO env)');
          }
        }
      }
    }

    let podPdfUrl: string | null = null;
    try {
      const pdfBuf = await generatePodPdfBuffer(
        fastify.prisma,
        id,
        dto.signatureDataUrl ?? null,
        dto.deliveryPhotoDataUrl ?? null,
      );
      podPdfUrl = await uploadObject(`pod/${id}/pod-${Date.now()}.pdf`, pdfBuf, 'application/pdf');
      await fastify.prisma.proofOfDelivery.update({
        where: { id },
        data: { podPdfUrl },
      });
    } catch (err) {
      fastify.log.warn({ err }, 'POD PDF generation or upload failed');
    }

    const accountsEmail = process.env.ACCOUNTS_NOTIFICATION_EMAIL;
    if (accountsEmail) {
      const { Queue } = await import('bullmq');
      const { QUEUES } = await import('@smartload/shared');
      const q = new Queue(QUEUES.NOTIFICATIONS, {
        connection: {
          host: new URL(process.env.REDIS_URL || 'redis://localhost:6379').hostname,
          port: parseInt(new URL(process.env.REDIS_URL || 'redis://localhost:6379').port || '6379'),
        },
      });
      try {
        await q.add('pod-ack-email', {
          channel: 'EMAIL',
          recipientEmail: accountsEmail,
          renverseOrgId: await orgForSession(fastify.prisma, pod.sessionId),
          type: 'POD_ACK_ACCOUNTS',
          variables: { podId: id, podPdfUrl: podPdfUrl ?? '' },
        });
      } finally {
        await q.close();
      }
    }

    // Suite Connect: emit POD confirmed when acknowledgement succeeds (not disputed)
    if (!hasDiscrepancy) {
      const session = await fastify.prisma.dispatchSession.findUnique({
        where: { id: pod.sessionId },
        include: { purchaseOrder: true },
      });
      let orgId = process.env.RENVERSE_ORG_ID || 'org_demo00000001';
      try {
        const orgLocalId = session?.purchaseOrder?.organizationId;
        if (orgLocalId) {
          const org = await fastify.prisma.organization.findUnique({
            where: { id: orgLocalId },
          });
          if (org?.renverseOrgId) orgId = org.renverseOrgId;
        }
      } catch {
        /* organization table may be absent pre-migrate */
      }
      try {
        await emitPodConfirmed({
          shipmentId: session?.poId || pod.sessionId,
          orgId,
          podId: id,
          writeOutbox: async (row) => {
            try {
              await fastify.prisma.$executeRawUnsafe(
                `INSERT INTO renverse_outbox (event_id, type, org_id, payload)
                 VALUES ($1, $2, $3, $4::jsonb)
                 ON CONFLICT (event_id) DO NOTHING`,
                row.eventId,
                row.type,
                row.orgId,
                JSON.stringify(row.payload),
              );
            } catch {
              /* optional */
            }
          },
        });
      } catch (err) {
        fastify.log.warn({ err }, '[renverse] pod.confirmed emit failed');
      }
    }

    return reply.send(successResponse({
      status: hasDiscrepancy ? 'DISPUTED' : 'ACKNOWLEDGED',
      message: hasDiscrepancy
        ? 'Delivery acknowledged with discrepancies. Our team will contact you.'
        : 'Delivery successfully acknowledged. Thank you!',
      podPdfUrl,
    }));
  });

  fastify.get(
    '/:id/pdf',
    { preHandler: fastify.requireRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.ACCOUNTS, UserRole.CLIENT) },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const pod = await fastify.prisma.proofOfDelivery.findUnique({ where: { id } });
      if (!pod) return reply.code(404).send(errorResponse('POD not found'));
      const buf = await generatePodPdfBuffer(fastify.prisma, id, null);
      reply.header('Content-Type', 'application/pdf');
      reply.header('Content-Disposition', `attachment; filename="POD-${id.slice(0, 8)}.pdf"`);
      return reply.send(buf);
    },
  );

  // GET /api/v1/pod/stats — PRIVATE: counts by status
  fastify.get(
    '/stats',
    { preHandler: fastify.requireRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.ACCOUNTS) },
    async (_request, reply) => {
      const groups = await fastify.prisma.proofOfDelivery.groupBy({
        by: ['status'],
        _count: { id: true },
      });
      const stats: Record<string, number> = {};
      for (const g of groups) stats[g.status] = g._count.id;
      return reply.send(successResponse(stats));
    },
  );

  // GET /api/v1/pod — PRIVATE: list all PODs
  fastify.get('/', { preHandler: fastify.requireAuth }, async (request, reply) => {
    const query = request.query as { page?: string; limit?: string; status?: PODStatus };
    const { page, limit, skip } = parsePagination({ page: Number(query.page), limit: Number(query.limit) });

    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (request.org?.organizationId) {
      where.session = {
        purchaseOrder: { organizationId: request.org.organizationId },
      };
    }

    const [pods, total] = await Promise.all([
      fastify.prisma.proofOfDelivery.findMany({
        where, skip, take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          session: {
            include: {
              purchaseOrder: { include: { client: { select: { id: true, name: true } } } },
              vehicle: { select: { registrationNumber: true } },
            },
          },
        },
      }),
      fastify.prisma.proofOfDelivery.count({ where }),
    ]);

    return reply.send(successResponse(pods, buildPaginationMeta(total, page, limit)));
  });

  // POST /api/v1/pod/:id/resend-link — PRIVATE
  fastify.post('/:id/resend-link', { preHandler: fastify.requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const pod = await fastify.prisma.proofOfDelivery.findUnique({
      where: { id },
      include: {
        lineItems: true,
        session: {
          include: {
            purchaseOrder: { include: { client: true } },
            vehicle: true,
          },
        },
      },
    });

    if (!pod) return reply.code(404).send(errorResponse('POD not found'));

    const podUrl = `${process.env.APP_BASE_URL}/pod/${pod.linkToken}`;
    const phone = pod.receiverPhone || pod.session.purchaseOrder.client.phone;
    const v = pod.session.vehicle;

    const variables = {
      companyName: process.env.COMPANY_NAME ?? 'SmartLoad',
      poNumber: pod.session.purchaseOrder.poNumber,
      vehicleReg: v.registrationNumber,
      driverName: v.driverName ?? '',
      driverPhone: v.driverPhone ?? '',
      podUrl,
      clientName: pod.session.purchaseOrder.client.name,
      itemCount: String(pod.lineItems.length),
      totalBoxes: String(pod.session.totalBoxesScanned ?? 0),
    };

    await enqueuePodDispatchNotifications(phone, pod.session.purchaseOrder.client.email, variables);

    return reply.send(successResponse({ message: `POD link resent to ${phone ?? 'client'}` }));
  });
};
