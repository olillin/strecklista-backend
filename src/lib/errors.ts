import type { Location } from 'express-validator'
import type { ErrorResponseBody } from '@/lib/responses.js'
import type { Response } from 'express'
import { acceptedGrantTypes } from '@/lib/token.js'

export interface ErrorDefinition {
    code: number
    message: string
}
export type ErrorResolvable = ErrorDefinition | ApiError

// Pre-defined errors
export enum ApiError {
    InvalidUserId,
    UserNotExist,
    InvalidItemId,
    ItemNotExist,
    InvalidTransactionId,
    TransactionNotExist,
    InvalidUrl,
    InvalidClientId,
    ClientNotExist,
    InvalidExternalId,
    ExternalIdNotUnique,

    // Authorization
    Unauthorized,
    Forbidden,
    InsufficientScope,
    UnsupportedGrantType,
    ExpiredToken,
    InvalidToken,
    RevokedToken,
    BeforeNbf,
    NoPermission,
    InvalidCredentials,
    InvalidAuthorizationHeader,

    // Gamma
    GammaToken,
    InvalidGammaResponse,
    UnreachableGamma,
    FailedGetUser,
    FailedGetGroup,

    // Login
    NoAuthorizationCode,
    AuthorizationCodeUsed,

    // Create purchase
    PurchaseItemCount,
    PurchaseNothing,
    PurchaseInvisible,
    InvalidComment,
    PurchaseExternalWithPrice,
    PurchaseDoubleItemId,
    PurchaseDoubleUserId,

    // Create deposit
    InvalidTotal,

    // Create stock update
    StockItemCount,
    StockNothing,

    // Delete transaction
    CannotDeleteTransaction,

    // List transactions
    InvalidOffset,
    InvalidLimit,

    // Create/modify item
    DisplayNameNotUnique,
    MissingPrices,

    // List items
    UnknownSortMode,

    // Create client
    NoScope,
    InvalidPushSubscription,
}

function err(code: number, message: string): ErrorDefinition {
    return { code, message }
}

const errorDefinitions: { [key in ApiError]: ErrorDefinition } = {
    [ApiError.InvalidUserId]: err(400, 'Invalid user ID'),
    [ApiError.UserNotExist]: err(404, 'User does not exist'),
    [ApiError.InvalidItemId]: err(400, 'Invalid item ID'),
    [ApiError.ItemNotExist]: err(404, 'Item does not exist'),
    [ApiError.InvalidTransactionId]: err(400, 'Invalid transaction ID'),
    [ApiError.TransactionNotExist]: err(404, 'Transaction does not exist'),
    [ApiError.InvalidUrl]: err(400, 'URL is invalid'),
    [ApiError.InvalidClientId]: err(400, 'Invalid client ID'),
    [ApiError.ClientNotExist]: err(404, 'Client does not exist'),
    [ApiError.InvalidExternalId]: err(
        400,
        'Invalid external ID, must be a string which is at most 100 characters long'
    ),
    [ApiError.ExternalIdNotUnique]: err(403, 'External ID must be unique'),

    // Authorization
    [ApiError.Unauthorized]: err(401, 'Unauthorized'),
    [ApiError.Forbidden]: err(403, 'Forbidden'),
    [ApiError.InsufficientScope]: err(403, 'Insufficient scope'),
    [ApiError.UnsupportedGrantType]: err(
        403,
        `Unsupported grant_type, expected ${acceptedGrantTypes.join(', ')}`
    ),
    [ApiError.ExpiredToken]: err(401, 'Token is expired'),
    [ApiError.InvalidToken]: err(401, 'Token is invalid, generate a new one'),
    [ApiError.RevokedToken]: err(
        401,
        'Token has been revoked, generate a new one'
    ),
    [ApiError.BeforeNbf]: err(401, 'Token cannot be used yet'),
    [ApiError.NoPermission]: err(403, 'No permission to access this service'),
    [ApiError.InvalidCredentials]: err(401, `Invalid credentials`),
    [ApiError.InvalidAuthorizationHeader]: err(
        400,
        `Invalid authorization header`
    ),

    // Gamma
    [ApiError.GammaToken]: err(
        502,
        'Failed to get token from Gamma, your authorization code may be invalid'
    ),
    [ApiError.InvalidGammaResponse]: err(
        502,
        'Received an invalid response from Gamma'
    ),
    [ApiError.UnreachableGamma]: err(504, 'Unable to reach Gamma'),
    [ApiError.FailedGetUser]: err(502, 'Failed to get user from Gamma'),
    [ApiError.FailedGetGroup]: err(502, 'Failed to get group from Gamma'),

    // Login
    [ApiError.NoAuthorizationCode]: err(401, 'No authorization code provided'),
    [ApiError.AuthorizationCodeUsed]: err(
        401,
        'Authorization code has already been used'
    ),

    // Create purchase
    [ApiError.PurchaseItemCount]: err(
        400,
        'Item count must be an integer greater than 0'
    ),
    [ApiError.PurchaseNothing]: err(400, 'Must purchase at least one item'),
    [ApiError.PurchaseInvisible]: err(
        403,
        'Cannot purchase a non-visible item'
    ),
    [ApiError.InvalidComment]: err(
        400,
        'Comment must not be longer than 1000 characters'
    ),
    [ApiError.PurchaseExternalWithPrice]: err(
        400,
        'Item cannot have externalId and purchasePrice'
    ),
    [ApiError.PurchaseDoubleItemId]: err(
        400,
        'Item cannot have id and externalId'
    ),
    [ApiError.PurchaseDoubleUserId]: err(
        400,
        'Cannot purchase with userId and externalUserId'
    ),

    // Create deposit
    [ApiError.InvalidTotal]: err(400, 'Total must be a number'),

    // Create stock update
    [ApiError.StockItemCount]: err(400, 'Item quantity must be an integer'),
    [ApiError.StockNothing]: err(
        400,
        'Must update the stock of at least one item'
    ),

    // Delete transaction
    [ApiError.CannotDeleteTransaction]: err(
        405,
        "Transactions cannot be deleted, please use PATCH and the 'removed' flag"
    ),

    // List purchase
    [ApiError.InvalidLimit]: err(
        400,
        'Limit must be an integer between 1 and 100'
    ),
    [ApiError.InvalidOffset]: err(400, 'Offset must be a positive integer'),

    // Create/modify Item
    [ApiError.DisplayNameNotUnique]: err(403, 'Display name must be unique'),
    [ApiError.MissingPrices]: err(400, 'An item must have at least one price'),

    // List items
    [ApiError.UnknownSortMode]: err(400, 'Unknown sort order'),

    // Create client
    [ApiError.NoScope]: err(400, 'Client must have at least one scope'),
    [ApiError.InvalidPushSubscription]: err(400, 'Invalid push subscription'),
}

export function getErrorDefinition(error: ApiError): ErrorDefinition {
    const definition = errorDefinitions[error]
    return err(definition.code, definition.message)
}

export function getErrorCode(error: ApiError): number {
    return errorDefinitions[error].code
}

export function getErrorMessage(error: ApiError): string {
    return errorDefinitions[error].message
}

// #region Parameterized Errors
export function missingRequiredPropertyError(
    name: string,
    location: Location
): ErrorDefinition {
    return err(400, `Missing required property '${name}' in ${location}`)
}

export function invalidPropertyError(
    name: string,
    location: Location
): ErrorDefinition {
    return err(400, `Property '${name}' is invalid in ${location}`)
}

export function unknownPropertyError(
    name: string,
    location: Location
): ErrorDefinition {
    return err(400, `Unknown property '${name}' is not allowed in ${location}`)
}

export function unsupportedScopeError(
    unsupportedScope: string
): ErrorDefinition {
    return err(400, `Unsupported client scope: ${unsupportedScope}`)
}

export function unexpectedError(details: string) {
    return err(
        500,
        `An unexpected issue occured. Please create an issue on GitHub. Details: ${details}`
    )
}

export function tokenSignError(details: string): ErrorDefinition {
    return err(500, `Failed to sign JWT: ${details}`)
}
// #endregion Parameterized Errors

export function resolveError(error: ErrorResolvable): ErrorDefinition {
    if (typeof error === 'number') {
        // error is ApiError
        return getErrorDefinition(error)
    } else {
        return error
    }
}

export function sendError(res: Response, error: ErrorResolvable): void
export function sendError(res: Response, code: number, message: string): void
export function sendError(
    res: Response,
    a: number | ErrorResolvable,
    b?: string
): void {
    if (res.headersSent) return

    let code: number
    let message: string

    if (b) {
        code = a as number
        message = b
    } else {
        const error = resolveError(a as ErrorResolvable)
        code = error.code
        message = error.message
    }

    const body: ErrorResponseBody = {
        error: {
            code: code,
            message: message,
        },
    }
    res.status(code).json(body)
}
