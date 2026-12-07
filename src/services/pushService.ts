import webPush from 'web-push'
import type { Prisma } from '@/generated/prisma/client.js'
import type { TransactionType } from '@/generated/prisma/enums.js'
import env from '@/lib/env.js'
import { prisma } from '@/lib/prisma.js'
import type { TransactionCreator } from '@/services/transactionService.js'

const vapidValues = [
    env.VAPID_PUBLIC_KEY,
    env.VAPID_PRIVATE_KEY,
    env.VAPID_SUBJECT,
]
if (vapidValues.some(Boolean) && !vapidValues.every(Boolean)) {
    throw new Error('All VAPID settings must be provided to enable Web Push')
}

export const pushEnabled = vapidValues.every(Boolean)
if (pushEnabled) {
    webPush.setVapidDetails(
        env.VAPID_SUBJECT,
        env.VAPID_PUBLIC_KEY,
        env.VAPID_PRIVATE_KEY
    )
}

export function isAllowedPushEndpoint(endpoint: string): boolean {
    try {
        const url = new URL(endpoint)
        const host = url.hostname
        return (
            url.protocol === 'https:' &&
            !url.username &&
            !url.password &&
            !url.port &&
            (host === 'fcm.googleapis.com' ||
                host === 'updates.push.services.mozilla.com' ||
                host.endsWith('.push.apple.com'))
        )
    } catch {
        return false
    }
}

export async function enqueueTransactionPush(
    tx: Prisma.TransactionClient,
    transactionId: number,
    groupId: number,
    type: 'PURCHASE' | 'DEPOSIT',
    recipientId: number,
    creator: TransactionCreator
): Promise<void> {
    if (!pushEnabled || creator.userId === recipientId) return

    const preference = await tx.pushPreference.findUnique({
        where: { userId: recipientId },
    })
    if (
        (type === 'PURCHASE' && preference?.purchases === false) ||
        (type === 'DEPOSIT' && preference?.deposits === false)
    ) {
        return
    }
    const subscriptions = await tx.pushSubscription.findMany({
        where: { userId: recipientId },
        select: { id: true },
    })
    if (subscriptions.length) {
        await tx.pushDelivery.createMany({
            data: subscriptions.map(subscription => ({
                subscriptionId: subscription.id,
                transactionId,
                groupId,
                type,
            })),
        })
    }
}

interface ClaimedDelivery {
    id: number
    subscriptionId: number
    transactionId: number
    groupId: number
    type: TransactionType
    attempts: number
}

async function deliverOne(): Promise<boolean> {
    const [delivery] = await prisma.$queryRaw<ClaimedDelivery[]>`
        UPDATE "PushDelivery"
        SET "attempts" = "attempts" + 1,
            "availableAt" = NOW() + INTERVAL '1 minute'
        WHERE "id" = (
            SELECT "id" FROM "PushDelivery"
            WHERE "failedAt" IS NULL AND "attempts" < 5
              AND "availableAt" <= NOW()
            ORDER BY "availableAt", "id"
            FOR UPDATE SKIP LOCKED LIMIT 1
        )
        RETURNING "id", "subscriptionId", "transactionId", "groupId", "type", "attempts"
    `
    if (!delivery) return false

    const subscription = await prisma.pushSubscription.findUnique({
        where: { id: delivery.subscriptionId },
        include: { user: { include: { pushPreference: true } } },
    })
    if (!subscription) return true

    const transaction = await prisma.transaction.findUnique({
        where: { id: delivery.transactionId },
        select: { removed: true, groupId: true },
    })
    const membership = await prisma.groupUser.findUnique({
        where: {
            groupId_userId: {
                groupId: delivery.groupId,
                userId: subscription.userId,
            },
        },
        select: { userId: true },
    })
    const preference = subscription.user.pushPreference
    if (
        !transaction ||
        transaction.removed ||
        transaction.groupId !== delivery.groupId ||
        !membership ||
        (delivery.type === 'PURCHASE' && preference?.purchases === false) ||
        (delivery.type === 'DEPOSIT' && preference?.deposits === false)
    ) {
        await prisma.pushDelivery.deleteMany({ where: { id: delivery.id } })
        return true
    }

    if (!isAllowedPushEndpoint(subscription.endpoint)) {
        throw new Error(
            `Invalid endpoint for push subscription ${subscription.id}`
        )
    }
    try {
        await webPush.sendNotification(
            {
                endpoint: subscription.endpoint,
                keys: { p256dh: subscription.p256dh, auth: subscription.auth },
            },
            JSON.stringify({
                title: 'Strecklista',
                body:
                    delivery.type === 'PURCHASE'
                        ? 'A purchase was registered for you.'
                        : 'A deposit was registered for you.',
                groupId: delivery.groupId,
                transactionId: delivery.transactionId,
                type: delivery.type.toLowerCase(),
            }),
            { TTL: 3600, timeout: 10000 }
        )
        await prisma.pushDelivery.deleteMany({ where: { id: delivery.id } })
    } catch (error) {
        const status =
            error instanceof webPush.WebPushError ? error.statusCode : undefined
        if (status === 404 || status === 410) {
            await prisma.pushSubscription.deleteMany({
                where: {
                    id: subscription.id,
                    endpoint: subscription.endpoint,
                    p256dh: subscription.p256dh,
                    auth: subscription.auth,
                },
            })
        } else {
            console.error(
                `Push delivery ${delivery.id} failed (status ${status ?? 'unknown'})`
            )
            await prisma.pushDelivery.updateMany({
                where: { id: delivery.id },
                data:
                    delivery.attempts >= 5
                        ? { failedAt: new Date() }
                        : {
                              availableAt: new Date(
                                  Date.now() +
                                      Math.min(
                                          60 * 2 ** delivery.attempts,
                                          3600
                                      ) *
                                          1000
                              ),
                          },
            })
        }
    }
    return true
}

export function startPushWorker(): () => void {
    if (!pushEnabled) return () => {}
    let running = false
    const timer = setInterval(async () => {
        if (running) return
        running = true
        try {
            await prisma.pushDelivery.updateMany({
                where: {
                    failedAt: null,
                    attempts: { gte: 5 },
                    availableAt: { lte: new Date() },
                },
                data: { failedAt: new Date() },
            })
            for (let i = 0; i < 50 && (await deliverOne()); i++) {
                // Drain a bounded batch before the next poll.
            }
        } catch (error) {
            console.error('Push delivery worker failed', error)
        } finally {
            running = false
        }
    }, 5000)
    timer.unref()
    return () => clearInterval(timer)
}
