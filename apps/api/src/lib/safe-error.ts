import { Prisma } from "@prisma/client";

export const GENERIC_ERROR_MESSAGE =
  "Ocurrió un error. Intenta de nuevo o contacta a soporte.";

const UNEXPECTED_ERROR_TYPES: Array<new (...args: any[]) => Error> = [
  Prisma.PrismaClientKnownRequestError,
  Prisma.PrismaClientUnknownRequestError,
  Prisma.PrismaClientRustPanicError,
  Prisma.PrismaClientInitializationError,
  Prisma.PrismaClientValidationError,
  TypeError,
  RangeError,
  ReferenceError,
  SyntaxError,
  EvalError,
  URIError,
];

// Errores de negocio (ShippingError, validaciones con `throw new Error("mensaje en español")`,
// etc.) no están en esta lista y conservan su mensaje original porque ya está pensado para
// mostrarse al usuario. Prisma y los errores nativos de Node sí se consideran "inesperados".
export function isUnexpectedError(error: unknown): boolean {
  return UNEXPECTED_ERROR_TYPES.some((ErrorType) => error instanceof ErrorType);
}

export function logUnexpectedError(context: string, error: unknown): void {
  console.error(context, error instanceof Error ? error.stack ?? error.message : error);
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    console.error(`${context} [Prisma code: ${error.code}]`);
  }
}

export function safeErrorResponse(
  error: unknown,
  fallbackMessage: string
): { status: number; body: { code?: string; error: string } } {
  if (isUnexpectedError(error)) {
    return { status: 500, body: { code: "INTERNAL_ERROR", error: GENERIC_ERROR_MESSAGE } };
  }
  const message = error instanceof Error && error.message ? error.message : fallbackMessage;
  return { status: 400, body: { error: message } };
}
