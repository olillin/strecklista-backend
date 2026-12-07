import { isValidComment } from '@/util/helpers.js'
import { prisma } from '@/lib/prisma.js'
import { enqueueTransactionPush } from '@/services/pushService.js'
import {
    getBareItem,
    getExternalCreatePurchasedItem,
    getItem,
    type Price,
} from '@/services/itemService.js'
import { Decimal } from '@prisma/client/runtime/client'
import type { TransactionType as PrismaTransactionType } from '@/generated/prisma/enums.js'
import {
    type PurchasedItem as PrismaPurchasedItem,
    type ItemStockUpdate as PrismaItemStockUpdate,
    Prisma,
} from '@/generated/prisma/client.js'
import {
    isPurchaseExternalItem,
    type PurchaseExternalItem,
    type PurchaseItem,
} from '@/routes/api/postPurchase.js'
import type { PostItemStockUpdate } from '@/routes/api/postStockUpdate.js'
import type {
    TransactionSelect,
    TransactionUpdateInput,
} from '@/generated/prisma/models/Transaction.js'
import type { PurchasedItemUncheckedCreateWithoutPurchaseInput } from '@/generated/prisma/models/PurchasedItem.js'
import type { ItemStockUpdateCreateManyStockUpdateInput } from '@/generated/prisma/models/ItemStockUpdate.js'

export type TransactionType = 'purchase' | 'deposit' | 'stockUpdate'
export interface Transaction<T extends TransactionType> {
    type: T
    id: number

    createdBy?: TransactionCreator
    createdTime: Date

    removed: boolean

    comment?: string
}
export type AnyTransaction = Purchase | Deposit | StockUpdate

export interface Purchase extends Transaction<'purchase'> {
    createdFor: number
    items: PurchasedItem[]
}

export interface PurchasedItem {
    item: {
        id?: number
        displayName: string
        icon?: string
    }
    quantity: number
    purchasePrice: Price
}

export type CreatePurchasedItem =
    PurchasedItemUncheckedCreateWithoutPurchaseInput

export interface Deposit extends Transaction<'deposit'> {
    createdFor: number
    total: Decimal
}

export interface StockUpdate extends Transaction<'stockUpdate'> {
    items: ItemStockUpdate[]
}

export interface ItemStockUpdate {
    id: number
    itemId?: number
    before: number
    after: number
    displayName: string
    icon?: string
}

export interface TransactionPatch {
    removed?: boolean
}

// Transactions
export type TransactionCreator =
    | {
          userId: number
          clientId?: never
      }
    | {
          userId?: never
          clientId: string
      }

export function createTransactionCreator(
    userId: number | null,
    clientId: string | null
): TransactionCreator | null {
    if (userId != null)
        return {
            userId: userId,
        }
    if (clientId != null)
        return {
            clientId: clientId,
        }

    return null
}

interface TransactionData {
    id: number
    type: PrismaTransactionType
    createdByUserId: number | null
    createdByClientId: string | null
    createdTime: Date
    removed: boolean
    comment: string | null

    purchase: {
        createdForId: number
        items: PrismaPurchasedItem[]
    } | null

    deposit: {
        createdForId: number
        total: Decimal
    } | null

    stockUpdate: {
        items: PrismaItemStockUpdate[]
    } | null
}

const selectTransactionData = {
    id: true,
    type: true,
    groupId: true,
    createdByUserId: true,
    createdByClientId: true,
    createdTime: true,
    removed: true,
    comment: true,

    purchase: {
        include: {
            items: true,
        },
    },
    deposit: true,
    stockUpdate: {
        include: {
            items: true,
        },
    },
} satisfies TransactionSelect

function parseTransaction(transaction: TransactionData): AnyTransaction {
    const creator = createTransactionCreator(
        transaction.createdByUserId,
        transaction.createdByClientId
    )

    const basicTransaction: Transaction<'purchase'> = {
        type: 'purchase',
        id: transaction.id,
        createdBy: creator ?? undefined,
        createdTime: transaction.createdTime,
        removed: transaction.removed,
        comment: transaction.comment ?? undefined,
    }

    switch (transaction.type) {
        case 'PURCHASE': {
            return {
                ...basicTransaction,
                type: 'purchase',
                createdFor: transaction.purchase!.createdForId,
                items: transaction.purchase!.items.map<PurchasedItem>(item => ({
                    item: {
                        id: item.itemId ?? undefined,
                        displayName: item.displayName,
                        icon: item.iconUrl ?? undefined,
                    },
                    quantity: item.quantity,
                    purchasePrice: {
                        price: item.purchasePrice,
                        displayName: item.purchasePriceName,
                    },
                })),
            } satisfies Purchase
        }
        case 'DEPOSIT': {
            return {
                ...basicTransaction,
                type: 'deposit',
                createdFor: transaction.deposit!.createdForId,
                total: transaction.deposit!.total,
            } satisfies Deposit
        }
        case 'STOCK_UPDATE': {
            return {
                ...basicTransaction,
                type: 'stockUpdate',
                items: transaction.stockUpdate!.items.map<ItemStockUpdate>(
                    item => ({
                        id: item.id,
                        itemId: item.itemId ?? undefined,
                        before: item.before,
                        after: item.after,
                        displayName: item.displayName,
                        icon: item.iconUrl ?? undefined,
                    })
                ),
            } satisfies StockUpdate
        }
    }
}

export async function getTransaction(
    transactionId: number
): Promise<AnyTransaction> {
    const transaction: TransactionData | null =
        await prisma.transaction.findFirst({
            where: {
                id: transactionId,
            },
            select: selectTransactionData,
        })

    if (!transaction) {
        throw new Error(`Transaction with id ${transactionId} does not exist`)
    }
    return parseTransaction(transaction)
}

export async function transactionExistsInGroup(
    transactionId: number,
    groupId: number
): Promise<boolean> {
    return await prisma.transaction
        .findFirst({
            where: {
                id: transactionId,
                groupId: groupId,
            },
        })
        .then(transaction => transaction !== null)
}

export interface TransactionFilterOptions {
    createdBy?: TransactionCreator
    createdFor?: number
}

export async function countTransactionsInGroup(
    groupId: number,
    options: TransactionFilterOptions = {}
): Promise<number> {
    return await prisma.transaction.count({
        where: {
            groupId: groupId,
            createdByUserId: options.createdBy?.userId ?? Prisma.skip,
            createdByClientId: options.createdBy?.clientId ?? Prisma.skip,
            ...(options.createdFor == undefined
                ? {}
                : {
                      OR: [
                          {
                              purchase: {
                                  createdForId: options.createdFor,
                              },
                          },
                          {
                              deposit: {
                                  createdForId: options.createdFor,
                              },
                          },
                      ],
                  }),
        },
    })
}

export async function getTransactionsInGroup(
    groupId: number,
    limit: number,
    offset: number,
    options: TransactionFilterOptions = {}
): Promise<Array<AnyTransaction>> {
    const transactions = await prisma.transaction.findMany({
        where: {
            groupId: groupId,
            createdByUserId: options.createdBy?.userId ?? Prisma.skip,
            createdByClientId: options.createdBy?.clientId ?? Prisma.skip,
            ...(options.createdFor == undefined
                ? {}
                : {
                      OR: [
                          {
                              purchase: {
                                  createdForId: options.createdFor,
                              },
                          },
                          {
                              deposit: {
                                  createdForId: options.createdFor,
                              },
                          },
                      ],
                  }),
        },
        skip: offset,
        take: limit,
        orderBy: {
            createdTime: 'desc',
        },
        select: selectTransactionData,
    })
    return transactions.map(transaction => parseTransaction(transaction))
}

export async function updateTransaction(
    transactionId: number,
    patch: TransactionPatch
): Promise<AnyTransaction> {
    const data =
        patch.removed == undefined
            ? {}
            : ({
                  removed: patch.removed,
              } satisfies TransactionUpdateInput)

    const transaction: TransactionData = await prisma.transaction.update({
        where: {
            id: transactionId,
        },
        data,
        select: selectTransactionData,
    })

    return parseTransaction(transaction)
}

// Deposit
export async function createDeposit(
    groupId: number,
    createdBy: TransactionCreator,
    createdFor: number,
    comment: string | null,
    total: number
): Promise<Deposit> {
    if (!isValidComment(comment)) {
        comment = null
    }

    const transaction: TransactionData = await prisma.$transaction(async tx => {
        const created = await tx.transaction.create({
            data: {
                type: 'DEPOSIT',
                groupId: groupId,
                createdByUserId: createdBy.userId ?? Prisma.skip,
                createdByClientId: createdBy.clientId ?? Prisma.skip,
                comment: comment,
                deposit: {
                    create: {
                        createdForId: createdFor,
                        total: total,
                    },
                },
            },
            select: selectTransactionData,
        })
        await enqueueTransactionPush(
            tx,
            created.id,
            groupId,
            'DEPOSIT',
            createdFor,
            createdBy
        )
        return created
    })

    return parseTransaction(transaction) as Deposit
}

// Purchases
export async function createPurchase(
    groupId: number,
    createdBy: TransactionCreator,
    createdFor: number,
    comment: string | null,
    items: PurchaseItem[] | PurchaseExternalItem[]
): Promise<Purchase> {
    if (!isValidComment(comment)) {
        comment = null
    }

    // Map items
    const purchasedItems = await Promise.all(
        items.map<Promise<CreatePurchasedItem>>(async item => {
            if (isPurchaseExternalItem(item)) {
                const createPurchasedItem =
                    await getExternalCreatePurchasedItem(item, groupId)
                if (!createPurchasedItem) {
                    throw new Error(
                        `Item with external id ${item.externalId} does not exist`
                    )
                }
                return createPurchasedItem
            }

            const dbItem = await getBareItem(item.id)
            if (!dbItem) {
                throw new Error(`Item with id ${item.id} does not exist`)
            }

            return {
                itemId: item.id,
                displayName: dbItem.displayName,
                iconUrl: dbItem.iconUrl,
                quantity: item.quantity,
                purchasePrice: new Decimal(item.purchasePrice.price),
                purchasePriceName: item.purchasePrice.displayName,
            }
        })
    )

    const transaction: TransactionData = await prisma.$transaction(async tx => {
        const created = await tx.transaction.create({
            data: {
                type: 'PURCHASE',
                groupId: groupId,
                createdByUserId: createdBy.userId ?? Prisma.skip,
                createdByClientId: createdBy.clientId ?? Prisma.skip,
                comment: comment,
                purchase: {
                    create: {
                        createdForId: createdFor,
                        items: {
                            createMany: {
                                data: purchasedItems,
                            },
                        },
                    },
                },
            },
            select: selectTransactionData,
        })
        await enqueueTransactionPush(
            tx,
            created.id,
            groupId,
            'PURCHASE',
            createdFor,
            createdBy
        )
        return created
    })

    return parseTransaction(transaction) as Purchase
}

// Stock updates
export async function createStockUpdate(
    groupId: number,
    createdBy: TransactionCreator,
    comment: string | null | null,
    items: PostItemStockUpdate[]
): Promise<StockUpdate> {
    if (!isValidComment(comment)) {
        comment = null
    }

    // Map items
    const stockedItems = await Promise.all(
        items.map(async item => {
            const dbItem = await getItem(item.id, 0)
            if (dbItem == null) {
                throw new Error(`Item with id ${item.id} does not exist`)
            }
            const currentStock = dbItem.stock

            const newStock = item.absolute
                ? item.quantity
                : currentStock + item.quantity

            return {
                itemId: item.id,
                before: currentStock,
                after: newStock,
                displayName: dbItem.displayName,
                iconUrl: dbItem.icon ?? Prisma.skip,
            } satisfies ItemStockUpdateCreateManyStockUpdateInput
        })
    )

    const transaction: TransactionData = await prisma.transaction.create({
        data: {
            type: 'STOCK_UPDATE',
            groupId: groupId,
            createdByUserId: createdBy.userId ?? Prisma.skip,
            createdByClientId: createdBy.clientId ?? Prisma.skip,
            comment: comment,
            stockUpdate: {
                create: {
                    items: {
                        createMany: {
                            data: stockedItems,
                        },
                    },
                },
            },
        },
        select: selectTransactionData,
    })

    return parseTransaction(transaction) as StockUpdate
}
