export function tripReferenceLabel(label: string) {
    return label.replace(/^(.+?) \u00b7 (.+)$/u, "$1 ($2)");
}

export function tripDirectionLabel(direction: "PICKUP" | "DROPOFF") {
    return direction === "PICKUP" ? "Đón" : "Trả";
}
