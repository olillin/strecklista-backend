import type { Request, Response } from 'express'
import { Prisma } from '@/generated/prisma/client.js'
import env from '@/lib/env.js'
import { ApiError, sendError } from '@/lib/errors.js'
import { prisma } from '@/lib/prisma.js'
import { createResponseBody } from '@/lib/responses.js'
import { getUserId } from '@/lib/token.js'
import { pushEnabled } from '@/services/pushService.js'

export async function getPushConfig(_req: Request, res: Response) {
    if (!pushEnabled) {
        sendError(res, 503, 'Web Push is not configured')
        return
    }
    res.json(createResponseBody({ publicKey: env.VAPID_PUBLIC_KEY }))
}

export async function postPushSubscription(req: Request, res: Response) {
    const userId = getUserId(res)
    if (userId == null) {
        sendError(res, ApiError.Unauthorized)
        return
    }
    if (!pushEnabled) {
        sendError(res, 503, 'Web Push is not configured')
        return
    }
    const { endpoint, keys } = req.body as {
        endpoint: string
        keys: { p256dh: string; auth: string }
    }
    const existing = await prisma.pushSubscription.findUnique({
        where: { endpoint },
    })
    if (existing && existing.userId !== userId) {
        sendError(res, 409, 'Push subscription is already registered')
        return
    }
    try {
        const subscription = existing
            ? await prisma.pushSubscription.update({
                  where: { id: existing.id, userId },
                  data: { p256dh: keys.p256dh, auth: keys.auth },
              })
            : await prisma.pushSubscription.create({
                  data: {
                      userId,
                      endpoint,
                      p256dh: keys.p256dh,
                      auth: keys.auth,
                  },
              })
        res.status(existing ? 200 : 201).json(
            createResponseBody({ id: subscription.id })
        )
    } catch (error) {
        if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
        ) {
            sendError(res, 409, 'Push subscription is already registered')
            return
        }
        throw error
    }
}

export async function deletePushSubscription(req: Request, res: Response) {
    const userId = getUserId(res)
    if (userId == null) {
        sendError(res, ApiError.Unauthorized)
        return
    }
    await prisma.pushSubscription.deleteMany({
        where: { id: Number(req.params.id), userId },
    })
    res.status(204).end()
}

export async function getPushPreferences(_req: Request, res: Response) {
    const userId = getUserId(res)
    if (userId == null) {
        sendError(res, ApiError.Unauthorized)
        return
    }
    const preference = await prisma.pushPreference.findUnique({
        where: { userId },
    })
    res.json(
        createResponseBody({
            purchases: preference?.purchases ?? true,
            deposits: preference?.deposits ?? true,
        })
    )
}

export async function patchPushPreferences(req: Request, res: Response) {
    const userId = getUserId(res)
    if (userId == null) {
        sendError(res, ApiError.Unauthorized)
        return
    }
    const { purchases, deposits } = req.body as {
        purchases?: boolean
        deposits?: boolean
    }
    const data = {
        ...(purchases === undefined ? {} : { purchases }),
        ...(deposits === undefined ? {} : { deposits }),
    }
    const preference = await prisma.pushPreference.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
    })
    res.json(
        createResponseBody({
            purchases: preference.purchases,
            deposits: preference.deposits,
        })
    )
}
