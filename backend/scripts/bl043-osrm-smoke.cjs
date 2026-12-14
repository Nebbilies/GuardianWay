const assert = require("node:assert/strict");
const { GenericContainer } = require("testcontainers");
const { buildTravelMatrix } = require("../dist/modules/planning/travel-matrix");

const image = "ghcr.io/project-osrm/osrm-backend:v26.11.0-debian";
const stops = [106.701, 106.703].map((longitude, index) => ({
    id: "00000000-0000-4000-8000-00000000000" + (index + 1),
    kind: index === 0 ? "SCHOOL" : "SERVICE_POINT",
    latitude: 10.8,
    longitude,
    allowsPickup: true,
    allowsDropoff: true,
}));

// Make a one-way block with a two-way side road at each intersection.
// Keep the synthetic road graph inside the disposable smoke test.
function buildRoadMap() {
    const corners = [
        [106.7, 10.8],
        [106.704, 10.8],
        [106.704, 10.803],
        [106.7, 10.803],
    ];
    const ends = corners.map(([lon, lat], i) => [
        lon,
        lat + (i < 2 ? -0.001 : 0.001),
    ]);
    const nodes = [...corners, ...ends].map(
        ([lon, lat], i) =>
            `<node id="${i + 1}" lat="${lat.toFixed(3)}" lon="${lon.toFixed(3)}"/>`,
    );
    const ways = [
        [1, 2, 3, 4, 1],
        [1, 5],
        [2, 6],
        [3, 7],
        [4, 8],
    ].map((ids, i) => {
        const refs = ids.map((id) => `<nd ref="${id}"/>`).join("");
        const oneWay = i === 0 ? '<tag k="oneway" v="yes"/>' : "";
        return `<way id="${10 + i}">${refs}<tag k="highway" v="residential"/>${oneWay}</way>`;
    });
    return [
        '<osm version="0.6" generator="GuardianWay">',
        ...nodes,
        ...ways,
        "</osm>",
    ].join("\n");
}

async function smoke() {
    const server = await new GenericContainer(image)
        .withCopyContentToContainer([
            {
                content: buildRoadMap(),
                target: "/tmp/bl043.osm",
            },
        ])
        .withCommand([
            "sh",
            "-ec",
            [
                "osrm-extract -p /opt/car.lua /tmp/bl043.osm",
                "osrm-contract /tmp/bl043.osrm",
                "exec osrm-routed --algorithm ch /tmp/bl043.osrm",
            ].join(" && "),
        ])
        .withExposedPorts(5000)
        .withStartupTimeout(60000)
        .start();
    try {
        const base =
            "http://" + server.getHost() + ":" + server.getMappedPort(5000);
        process.env.OSRM_BASE_URL = base;
        process.env.OSRM_PROFILE = "driving";
        const matrix = await buildTravelMatrix({
            schoolId: "00000000-0000-4000-8000-000000000003",
            direction: "PICKUP",
            schoolStopId: stops[0].id,
            stops,
        });
        assert.equal(matrix.source, "OSRM");
        assert.ok(matrix.distanceMetres[0][1] < matrix.distanceMetres[1][0]);
        for (const [from, to] of [
            [0, 1],
            [1, 0],
        ]) {
            const coordinates = [from, to]
                .map((i) => stops[i].longitude + "," + stops[i].latitude)
                .join(";");
            const response = await fetch(
                base + "/route/v1/driving/" + coordinates + "?overview=false",
                { signal: AbortSignal.timeout(5000) },
            );
            assert.equal(response.status, 200);
            const { routes } = await response.json();
            const { distance, duration } = routes[0];
            assert.ok(
                Math.abs(matrix.distanceMetres[from][to] - distance) <= 0.1,
            );
            assert.equal(matrix.durationSeconds[from][to], Math.ceil(duration));
        }
        console.log("OSRM Table and Route agree in both directions", {
            image,
            distanceMetres: matrix.distanceMetres,
            durationSeconds: matrix.durationSeconds,
        });
    } finally {
        await server.stop();
    }
}

smoke().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
