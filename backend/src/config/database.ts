import { Prisma } from "@prisma/client";
import prisma from "./prisma";
import { mapPrismaError } from "../errors/prisma-error.mapper";

export type Database = Prisma.TransactionClient;

export async function requireSerializableTransaction(database: Database) {
    const [row] = await database.$queryRaw<{ transaction_isolation: string }[]>`
        SHOW transaction_isolation
    `;
    if (row?.transaction_isolation !== "serializable") {
        throw new Error("A Serializable transaction is required");
    }
}

export async function transaction<T>(
    work: (database: Database) => Promise<T>,
    isolationLevel?: Prisma.TransactionIsolationLevel,
): Promise<T> {
    try {
        return await prisma.$transaction(work, { isolationLevel });
    } catch (error) {
        throw mapPrismaError(error);
    }
}
