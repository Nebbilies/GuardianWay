"use client";

import type { ReactNode } from "react";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import { currentUser } from "@/modules/system/auth/contracts";
import { ApiError } from "@/lib/api-client";
import type { PaginationMetadata } from "@/lib/http/contracts";

export const resultsPath = "/admin/trip-results";
export const noRetry = { shouldRetryOnError: false };
export const panel = "rounded-lg border border-border bg-card";
export const inputClass =
    "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

export function ResultPagination({
    metadata,
    onPageChange,
}: {
    metadata: PaginationMetadata;
    onPageChange: (page: number) => void;
}) {
    if (metadata.pageCount <= 1) return null;
    return (
        <nav
            aria-label="Phân trang"
            className="flex items-center justify-end gap-3 text-sm"
        >
            <Button
                size="sm"
                variant="outline"
                disabled={metadata.previousPage === null}
                onClick={() =>
                    metadata.previousPage && onPageChange(metadata.previousPage)
                }
            >
                Trang trước
            </Button>
            <span>
                Trang {metadata.currentPage}/{metadata.pageCount}
            </span>
            <Button
                size="sm"
                variant="outline"
                disabled={metadata.nextPage === null}
                onClick={() =>
                    metadata.nextPage && onPageChange(metadata.nextPage)
                }
            >
                Trang sau
            </Button>
        </nav>
    );
}

export function ResultError({
    error,
    retry,
}: {
    error: unknown;
    retry: () => void;
}) {
    const status = error instanceof ApiError ? error.status : 0;
    return (
        <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-md border border-border p-4 text-sm"
        >
            <span>
                {status === 403 || status === 404
                    ? "Không tìm thấy kết quả hoặc bạn không còn quyền xem."
                    : status === 401
                      ? "Phiên đã hết hạn. Đăng nhập lại để tiếp tục."
                      : status === 400
                        ? "Bộ lọc chưa hợp lệ. Kiểm tra lại ngày và học sinh."
                        : "Chưa tải được kết quả chuyến. Kiểm tra kết nối rồi thử lại."}
            </span>
            {status === 401 ? (
                <Button asChild size="sm" variant="outline">
                    <a href="/login">Đăng nhập</a>
                </Button>
            ) : (
                <Button size="sm" variant="outline" onClick={retry}>
                    Tải lại
                </Button>
            )}
        </div>
    );
}

export function ScopedResultPage({
    children,
}: {
    children: (scope: string) => ReactNode;
}) {
    const { data, error, mutate } = useSWR(
        "trip-results-session",
        currentUser,
        noRetry,
    );
    if (error) return <ResultError error={error} retry={() => void mutate()} />;
    if (!data) return <p role="status">Đang kiểm tra quyền xem…</p>;
    if (data.user.role !== "ADMIN" || !data.user.schoolId)
        return (
            <p role="alert">
                Bạn không có quyền xem kết quả chuyến của trường.
            </p>
        );
    const scope = data.user.id + ":" + data.user.schoolId;
    return <div key={scope}>{children(scope)}</div>;
}

export function ResultTable({
    columns,
    children,
}: {
    columns: string[];
    children: ReactNode;
}) {
    return (
        <div
            className={panel + " overflow-x-auto"}
            tabIndex={0}
            role="region"
            aria-label="Bảng kết quả"
        >
            <table className="w-full min-w-[38rem] text-left text-sm">
                <thead className="border-b bg-muted/50 text-muted-foreground">
                    <tr>
                        {columns.map((label) => (
                            <th
                                key={label}
                                scope="col"
                                className="px-4 py-3 font-medium"
                            >
                                {label}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody className="divide-y divide-border">{children}</tbody>
            </table>
        </div>
    );
}
