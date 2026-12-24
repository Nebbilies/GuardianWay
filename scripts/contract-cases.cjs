"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const root = path.resolve(__dirname, "..");
const requiredCases = ["auth.web.login", "auth.web.refresh", "auth.me", "auth.mobile.login", "auth.mobile.refresh", "auth.mobile.logout", "accounts.activate", "problem.credentials", "problem.trip.duplicate", "schools.create", "school.context", "accounts.create", "students.create", "students.detail", "guardians.create", "cards.assign", "drivers.onboard", "vehicles.create", "stops.create", "stops.terminal.create", "policies.create", "plans.create", "plans.approve", "schedules.create", "schedules.activate", "trips.create", "trips.update", "trips.cancel", "audit.list", "public.landing"];
requiredCases.push(...["registrations.parent.students","registrations.parent.points","registrations.parent.submit","registrations.list","registrations.detail","registrations.approve","registrations.parent.reviewed","registrations.parent.address-submit","registrations.reject","problem.registrations.reviewed","registrations.parent.forbidden"]);
requiredCases.push("assignments.list", "assignments.save");
requiredCases.push("manifests.populated", "manifests.empty", "manifests.noop", "manifests.changed", "problem.manifests.version", "problem.manifests.started", "problem.manifests.forbidden");
requiredCases.push("driver-trips.attendance.record", "driver-trips.attendance.replay", "driver-trips.attendance.manifest");
requiredCases.push("driver-trips.gps.record", "driver-trips.gps.replay");
requiredCases.push("absences.applied", "absences.pending", "absences.detail", "absences.history");
requiredCases.push("stop-changes.parent.context", "stop-changes.parent.submit", "stop-changes.parent.replay",
    "stop-changes.parent.history", "stop-changes.parent.detail", "stop-changes.web.queue", "stop-changes.web.detail",
    "stop-changes.web.approve", "stop-changes.web.reject");
requiredCases.push("trip-results.web.list", "trip-results.web.detail", "trip-results.web.empty",
    "trip-results.parent.list", "trip-results.parent.detail", "trip-results.parent.empty", "trip-results.parent.denied");
requiredCases.push("trip-tracking.web.list", "trip-tracking.web.detail",
    "trip-tracking.parent.list", "trip-tracking.parent.detail");
requiredCases.push("driver-trips.school", "driver-trips.open", "driver-trips.passengers", "driver-trips.list", "driver-trips.detail", "driver-trips.start", "driver-trips.recovery", "problem.driver-trips.forbidden", "problem.driver-trips.version", "problem.driver-trips.state");
function clientCases(application) {
    return requiredCases.filter(id => {
        if (id.startsWith("trip-results.")) return application === (id.startsWith("trip-results.web.") ? "frontend" : "mobile");
        if (id.startsWith("trip-tracking.")) return application === (id.startsWith("trip-tracking.web.") ? "frontend" : "mobile");
        if (id.startsWith("absences.")) return application === "mobile";
        if (id.startsWith("stop-changes.")) return application === (id.startsWith("stop-changes.web.") ? "frontend" : "mobile");
        if (id.startsWith("driver-trips.") || id.startsWith("problem.driver-trips.")) return application === "mobile";
        return application === "frontend" ? !id.startsWith("auth.mobile.") && !id.startsWith("registrations.parent.") : id.startsWith("auth.mobile.") || ["auth.me", "problem.credentials", "registrations.list", "registrations.detail"].includes(id) || id.startsWith("registrations.parent.");
    });
}
function fingerprint() {
    const hash = crypto.createHash("sha256");
    function scan(directory) {
        for (const item of fs.readdirSync(directory, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
            const target = path.join(directory, item.name);
            if (item.isDirectory()) scan(target);
            else if (/\.(ts|prisma|sql|json)$/.test(item.name)) { hash.update(path.relative(root, target).split(path.sep).join("/")); hash.update(fs.readFileSync(target)); }
        }
    }
    scan(path.join(root, "backend", "src")); scan(path.join(root, "backend", "prisma", "migrations"));
    hash.update(fs.readFileSync(path.join(root, "backend", "prisma", "schema.prisma")));
    hash.update(fs.readFileSync(path.join(root, "backend", "test", "integration", "client-contracts.integration.test.ts")));
    return hash.digest("hex");
}
function loadCases() {
    if (!process.env.CONTRACT_CASES_DIR || !process.env.CONTRACT_RUN_ID) throw new Error("Run contract consumers through npm run test:contracts");
    const data = JSON.parse(fs.readFileSync(path.join(process.env.CONTRACT_CASES_DIR, "provider.json"), "utf8"));
    if (data.formatVersion !== 1 || data.runId !== process.env.CONTRACT_RUN_ID || data.providerFingerprint !== fingerprint() || !Array.isArray(data.cases)) throw new Error("Contract cases are stale or invalid");
    for (const id of requiredCases) if (!data.cases.some(item => item.id === id)) throw new Error("Missing provider case: " + id);
    return data;
}
function consumed(application, ids) {
    const data = loadCases();
    fs.writeFileSync(path.join(process.env.CONTRACT_CASES_DIR, application + ".json"), JSON.stringify({ runId: data.runId, providerFingerprint: data.providerFingerprint, ids }));
}
module.exports = { requiredCases, clientCases, fingerprint, loadCases, consumed };
