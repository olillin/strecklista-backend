import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import webPush from 'web-push'

const databaseUrl = process.env.PUSH_TEST_DATABASE_URL
if (!databaseUrl) throw new Error('PUSH_TEST_DATABASE_URL is required')
process.env.DATABASE_URL = databaseUrl
process.env.GAMMA_CLIENT_ID = 'test'
process.env.GAMMA_CLIENT_SECRET = 'test'
process.env.GAMMA_API_AUTHORIZATION = 'test'
process.env.GAMMA_REDIRECT_URI = 'http://localhost/callback'
process.env.JWT_SECRET = 'test-only-secret'
const vapid = webPush.generateVAPIDKeys()
process.env.VAPID_PUBLIC_KEY = vapid.publicKey
process.env.VAPID_PRIVATE_KEY = vapid.privateKey
process.env.VAPID_SUBJECT = 'mailto:test@example.invalid'

const { prisma } = await import('../src/lib/prisma.js')
const { default: createApiRouter } = await import('../src/routers/api.js')
const { signUserJwt, signGroupClientJwt } = await import('../src/lib/token.js')
const { createDeposit, createPurchase } =
    await import('../src/services/transactionService.js')
const { startPushWorker } = await import('../src/services/pushService.js')

async function waitFor(condition: () => Promise<boolean>) {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
        if (await condition()) return
        await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('Timed out waiting for push worker')
}

test('subscriptions, preferences, transactional queue and delivery', async t => {
    const suffix = randomBytes(8).toString('hex')
    const group = await prisma.group.create({
        data: { gammaId: `group-${suffix}` },
    })
    const recipient = await prisma.user.create({
        data: { gammaId: `recipient-${suffix}` },
    })
    const sender = await prisma.user.create({
        data: { gammaId: `sender-${suffix}` },
    })
    await prisma.groupUser.createMany({
        data: [
            { groupId: group.id, userId: recipient.id },
            { groupId: group.id, userId: sender.id },
        ],
    })
    const item = await prisma.item.create({
        data: { groupId: group.id, displayName: `item-${suffix}` },
    })
    const client = await prisma.apiClient.create({
        data: {
            groupId: group.id,
            ownerId: sender.id,
            displayName: 'Test client',
            salt: 'test',
            secret: 'test',
            scope: 'transactions.create',
        },
    })
    const tokenFor = async (user: typeof sender) =>
        (
            await signUserJwt({
                user: { id: user.id, gammaId: user.gammaId as never },
                group: { id: group.id, gammaId: group.gammaId as never },
            })
        ).access_token
    const recipientToken = await tokenFor(recipient)
    const senderToken = await tokenFor(sender)
    const clientToken = (
        await signGroupClientJwt({
            client: { id: client.id, displayName: client.displayName },
            group: { id: group.id, gammaId: group.gammaId as never },
            scope: client.scope,
        })
    ).access_token
    const app = express()
    app.use(express.json())
    app.use(await createApiRouter())
    const server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const base = `http://127.0.0.1:${address.port}`
    t.after(async () => {
        server.close()
        await prisma.$disconnect()
    })

    const request = (
        path: string,
        token: string,
        method = 'GET',
        body?: object
    ) =>
        fetch(base + path, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        })
    const subscription = {
        endpoint: `https://fcm.googleapis.com/fcm/send/${suffix}`,
        keys: {
            p256dh: webPush.generateVAPIDKeys().publicKey,
            auth: randomBytes(16).toString('base64url'),
        },
        expirationTime: null,
    }

    assert.equal((await request('/user/push/config', clientToken)).status, 403)
    assert.equal(
        (await request('/user/push/config', recipientToken)).status,
        200
    )
    assert.equal(
        (
            await request('/user/push/subscription', recipientToken, 'POST', {
                ...subscription,
                endpoint: 'https://127.0.0.1/private',
            })
        ).status,
        400
    )
    assert.equal(
        (
            await request('/user/push/subscription', recipientToken, 'POST', {
                ...subscription,
                keys: {
                    ...subscription.keys,
                    p256dh: Buffer.alloc(65).toString('base64url'),
                },
            })
        ).status,
        400
    )
    assert.equal(
        (
            await request('/user/push/subscription', recipientToken, 'POST', {
                ...subscription,
                keys: { ...subscription.keys, auth: 'invalid' },
            })
        ).status,
        400
    )
    const registered = await request(
        '/user/push/subscription',
        recipientToken,
        'POST',
        subscription
    )
    assert.equal(registered.status, 201)
    const subscriptionId = (await registered.json()).data.id as number
    assert.equal(
        (
            await request(
                '/user/push/subscription',
                senderToken,
                'POST',
                subscription
            )
        ).status,
        409
    )
    assert.equal(
        (
            await request(
                `/user/push/subscription/${subscriptionId}`,
                senderToken,
                'DELETE'
            )
        ).status,
        204
    )
    assert.ok(
        await prisma.pushSubscription.findUnique({
            where: { id: subscriptionId },
        })
    )

    const transactionsBefore = await prisma.transaction.count({
        where: { groupId: group.id },
    })
    await prisma.$executeRaw`ALTER TABLE "PushDelivery" ADD CONSTRAINT "push_test_reject" CHECK ("attempts" < 0)`
    try {
        await assert.rejects(
            createDeposit(
                group.id,
                { userId: sender.id },
                recipient.id,
                null,
                10
            )
        )
        assert.equal(
            await prisma.transaction.count({ where: { groupId: group.id } }),
            transactionsBefore
        )
    } finally {
        await prisma.$executeRaw`ALTER TABLE "PushDelivery" DROP CONSTRAINT "push_test_reject"`
    }

    await createDeposit(
        group.id,
        { userId: recipient.id },
        recipient.id,
        null,
        10
    )
    assert.equal(await prisma.pushDelivery.count(), 0)
    const purchase = await createPurchase(
        group.id,
        { userId: sender.id },
        recipient.id,
        null,
        [
            {
                id: item.id,
                quantity: 1,
                purchasePrice: { price: 5, displayName: 'normal' },
            },
        ]
    )
    const deposit = await createDeposit(
        group.id,
        { clientId: client.id },
        recipient.id,
        null,
        20
    )
    assert.equal(await prisma.pushDelivery.count(), 2)

    await request('/user/push/preferences', recipientToken, 'PATCH', {
        purchases: false,
        deposits: false,
    })
    await createDeposit(group.id, { userId: sender.id }, recipient.id, null, 10)
    assert.equal(await prisma.pushDelivery.count(), 2)

    const sent: string[] = []
    let response: 'success' | 'retry' | 'expired' = 'success'
    const originalSend = webPush.sendNotification
    webPush.sendNotification = async (_subscription, payload) => {
        if (response !== 'success') {
            throw new webPush.WebPushError(
                'test',
                response === 'retry' ? 500 : 410,
                {},
                '',
                subscription.endpoint
            )
        }
        sent.push(String(payload))
        return { statusCode: 201, body: '', headers: {} }
    }
    const stopWorker = startPushWorker()
    const stopSecondWorker = startPushWorker()
    t.after(() => {
        stopWorker()
        stopSecondWorker()
        webPush.sendNotification = originalSend
    })
    await waitFor(async () => (await prisma.pushDelivery.count()) === 0)
    assert.equal(sent.length, 0)

    await request('/user/push/preferences', recipientToken, 'PATCH', {
        purchases: true,
        deposits: true,
    })
    const newPurchase = await createPurchase(
        group.id,
        { userId: sender.id },
        recipient.id,
        null,
        [
            {
                id: item.id,
                quantity: 1,
                purchasePrice: { price: 5, displayName: 'normal' },
            },
        ]
    )
    await prisma.transaction.update({
        where: { id: newPurchase.id },
        data: { removed: true },
    })
    const newDeposit = await createDeposit(
        group.id,
        { userId: sender.id },
        recipient.id,
        null,
        20
    )
    const deliveredPurchase = await createPurchase(
        group.id,
        { userId: sender.id },
        recipient.id,
        null,
        [
            {
                id: item.id,
                quantity: 1,
                purchasePrice: { price: 5, displayName: 'normal' },
            },
        ]
    )
    await waitFor(async () => (await prisma.pushDelivery.count()) === 0)
    assert.equal(sent.length, 2)
    const messages = sent.map(message => JSON.parse(message))
    assert.deepEqual(
        messages.find(message => message.type === 'deposit'),
        {
            title: 'Strecklista',
            body: 'A deposit was registered for you.',
            groupId: group.id,
            transactionId: newDeposit.id,
            type: 'deposit',
        }
    )
    assert.deepEqual(
        messages.find(message => message.type === 'purchase'),
        {
            title: 'Strecklista',
            body: 'A purchase was registered for you.',
            groupId: group.id,
            transactionId: deliveredPurchase.id,
            type: 'purchase',
        }
    )
    assert.notEqual(purchase.id, deposit.id)

    response = 'retry'
    await createDeposit(group.id, { userId: sender.id }, recipient.id, null, 20)
    await waitFor(
        async () => (await prisma.pushDelivery.findFirst())?.attempts === 1
    )
    response = 'expired'
    await prisma.pushDelivery.updateMany({ data: { availableAt: new Date(0) } })
    await waitFor(
        async () =>
            !(await prisma.pushSubscription.findUnique({
                where: { id: subscriptionId },
            }))
    )
    assert.equal(await prisma.pushDelivery.count(), 0)
})
