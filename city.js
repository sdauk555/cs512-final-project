// Seeded blocks, tightly packed lots, and a spatial index for analytic ray tracing.
const CITY = (() => {
    // Edit these defaults, or pass overrides to generate(seed, { width, ... }).
    const CONFIG = Object.freeze({
        width: 1200,              // X extent in world units; use multiples of STREET.CELL_SIZE.
        depth: 1200,              // Z extent in world units.
        densityTaper: 0.45,      // Outer fraction of the city radius that thins out (0 = no taper).
        edgeSparseness: 0.88,    // Fraction of lots omitted at the outer edge (0 = full, 1 = empty).
    });
    const GRID_CELL = 12, CELL_CAPACITY = 16;
    const BASE_Y = -0.75;
    const LAYOUT_MARGIN = 6.5, MAIN_ROAD_WIDTH = 4.5, MAIN_ROAD_CLEARANCE = 1.0;
    const BUILDING_RADIUS = 0.96, ROAD_RADIUS = 0.84;
    const CORE_OCCUPANCY = 0.97;
    const OPEN_SPACE_FRACTION = 0.04;
    const PARK_PATH_HALF_WIDTH = 0.75;
    const TREE_STYLE = 4;

    function configure(options) {
        for (const key of Object.keys(options)) {
            if (!Object.hasOwn(CONFIG, key)) throw new RangeError(`Unknown city setting: ${key}`);
        }
        const config = Object.freeze({ ...CONFIG, ...options });
        for (const key of ['width', 'depth']) {
            const value = config[key];
            if (!Number.isFinite(value) || value < 32 || !Number.isInteger(value / STREET.CELL_SIZE)) {
                throw new RangeError(`City ${key} must be at least 32 and a multiple of STREET.CELL_SIZE`);
            }
        }
        for (const key of ['densityTaper', 'edgeSparseness']) {
            if (!Number.isFinite(config[key]) || config[key] < 0 || config[key] > 1) {
                throw new RangeError(`City ${key} must be between 0 and 1`);
            }
        }
        return config;
    }

    function normalizedRadius(x, z, config) {
        return Math.hypot(x / (config.width * 0.5), z / (config.depth * 0.5));
    }

    function densityAt(radius, config) {
        const fade = config.densityTaper === 0 ? 1
            : Math.min(1, Math.max(0, (1 - radius) / config.densityTaper));
        const edgeOccupancy = 1 - config.edgeSparseness;
        const innerOccupancy = Math.max(CORE_OCCUPANCY, edgeOccupancy);
        const occupancy = radius <= 1 - config.densityTaper ? 1
            : edgeOccupancy + (innerOccupancy - edgeOccupancy) * fade;
        return { fade, occupancy };
    }

    function selectOpenSpaces(blocks, config) {
        const candidates = [];
        let central = -1;
        let largestCentralArea = 0;
        let closestDistance = Infinity;
        for (const block of blocks) {
            const x = (block.x0 + block.x1) / 2;
            const z = (block.z0 + block.z1) / 2;
            const width = block.x1 - block.x0;
            const depth = block.z1 - block.z0;
            const radius = normalizedRadius(x, z, config);
            if (width < 12 || depth < 12 || radius > ROAD_RADIUS - 0.05) continue;

            const area = width * depth;
            if (radius <= 0.18 ? area > largestCentralArea
                : largestCentralArea === 0 && radius < closestDistance) {
                central = candidates.length;
                closestDistance = radius;
                if (radius <= 0.18) largestCentralArea = area;
            }
            candidates.push({ block, x, z, distanceSquared: Infinity });
        }

        const openSpaces = new Map();
        if (central < 0) return openSpaces;
        const count = Math.max(1, Math.round(candidates.length * OPEN_SPACE_FRACTION));
        let next = central;
        for (let i = 0; i < count; i++) {
            const [selected] = candidates.splice(next, 1);
            const type = i === 0 ? "centralPark" : i % 2 === 0 ? "park" : "courtyard";
            openSpaces.set(selected.block, type);
            let farthest = -1;
            for (let j = 0; j < candidates.length; j++) {
                const candidate = candidates[j];
                const distanceSquared = (candidate.x - selected.x) ** 2 + (candidate.z - selected.z) ** 2;
                candidate.distanceSquared = Math.min(candidate.distanceSquared, distanceSquared);
                if (candidate.distanceSquared > farthest) {
                    next = j;
                    farthest = candidate.distanceSquared;
                }
            }
        }
        return openSpaces;
    }

    function generate(seed = 512, options = {}) {
        const config = configure(options);
        let state = seed >>> 0;
        const random = () => {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            return state / 4294967296;
        };
        const between = (a, b) => a + (b - a) * random();
        const roads = [], blocks = [], buildings = [];
        const origin = [-config.width / 2, -config.depth / 2];
        function road(x0, z0, x1, z1, axis, width) {
            roads.push({ x0, z0, x1, z1, axis, width });
        }
        road(origin[0], 0, -origin[0], 0, 0, MAIN_ROAD_WIDTH);

        function divide(x0, z0, x1, z1, depth = 0) {
            const w = x1 - x0, d = z1 - z0;
            if (Math.max(w, d) < between(34, 46)) {
                blocks.push({ x0, z0, x1, z1 });
                return;
            }
            const axis = w > d * 1.25 ? 0 : d > w * 1.25 ? 1 : (random() < 0.5 ? 0 : 1);
            const length = axis === 0 ? w : d;
            if (length < 43) { blocks.push({ x0, z0, x1, z1 }); return; }
            const width = depth < 2 ? 6.5 : 4.5;
            const half = width / 2 + 0.75;
            const start = axis === 0 ? x0 : z0;
            const cut = start + Math.max(18 + half, Math.min(length - 18 - half, length * between(0.36, 0.64)));
            // Children split independently: local streets end at an avenue,
            // producing offset junctions and unequal blocks instead of a lattice.
            if (axis === 0) {
                road(cut, z0 - 4, cut, z1 + 4, 1, width);
                divide(x0, z0, cut - half, z1, depth + 1);
                divide(cut + half, z0, x1, z1, depth + 1);
            } else {
                road(x0 - 4, cut, x1 + 4, cut, 0, width);
                divide(x0, z0, x1, cut - half, depth + 1);
                divide(x0, cut + half, x1, z1, depth + 1);
            }
        }
        const innerX = config.width / 2 - LAYOUT_MARGIN;
        const innerZ = config.depth / 2 - LAYOUT_MARGIN;
        const mainRoadHalf = MAIN_ROAD_WIDTH / 2 + MAIN_ROAD_CLEARANCE;
        divide(-innerX, -innerZ, innerX, -mainRoadHalf);
        divide(-innerX, mainRoadHalf, innerX, innerZ);

        const openSpaces = selectOpenSpaces(blocks, config);
        for (const block of blocks) {
            const reserved = openSpaces.has(block);
            const w = block.x1 - block.x0, d = block.z1 - block.z0;
            const columns = Math.max(1, Math.round(w / between(8, 12)));
            const rows = Math.max(1, Math.round(d / between(8, 12)));
            // Unequal frontage sizes maintain continuous street walls without
            // repeating the same building footprint across every block.
            const cuts = (start, length, count) => {
                const weights = Array.from({ length: count }, () => between(0.8, 1.2));
                const total = weights.reduce((a, b) => a + b, 0);
                const positions = [start];
                for (const weight of weights) positions.push(positions.at(-1) + length * weight / total);
                return positions;
            };
            const xs = cuts(block.x0, w, columns), zs = cuts(block.z0, d, rows);
            for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
                const x = (xs[column] + xs[column + 1]) / 2;
                const z = (zs[row] + zs[row + 1]) / 2;
                const gap = between(0.35, 0.7);
                // Scale the downtown center and spread with the city's dimensions.
                const dx = x / config.width + 25 / 352;
                const dz = z / config.depth + 26 / 308;
                const downtown = Math.exp(-(dx * dx / (7200 / (352 * 352)) + dz * dz / (5000 / (308 * 308))));
                const distNorm = normalizedRadius(x, z, config);
                const { fade: cityFade, occupancy } = densityAt(distNorm, config);
                if (distNorm > BUILDING_RADIUS || (distNorm > 1 - config.densityTaper && random() > occupancy)) continue;
                const landmark = downtown > 0.52 && random() < 0.13;
                const baseLevels = between(3, 8) + downtown * between(3, 21);
                const levels = landmark ? Math.round(between(30, 50)) : Math.max(1, Math.round(baseLevels * (0.2 + 0.8 * cityFade)));
                const style = landmark ? 2 : Math.floor(random() * 4);
                const palettes = [[0.67, 0.62, 0.51], [0.46, 0.25, 0.17], [0.62, 0.65, 0.65], [0.24, 0.37, 0.42]];
                const tint = between(0.86, 1.12);
                const variation = random();
                // Keep the seeded lot sequence intact for the surrounding blocks.
                if (reserved) continue;
                buildings.push({ x, z, height: levels * BUILDING.FLOOR_HEIGHT,
                    halfWidth: (xs[column + 1] - xs[column] - gap) / 2,
                    halfDepth: (zs[row + 1] - zs[row] - gap) / 2,
                    style, variation, color: palettes[style].map(v => v * tint) });
            }
        }

        const plantedSpaces = plantOpenSpaces(openSpaces, seed);
        const trees = plantedSpaces.flatMap(space => space.trees);
        const objects = buildings.concat(trees);
        const streets = createStreetLayout(config, origin, buildings, roads, plantedSpaces);
        const spatial = createSpatialIndex(config, origin, objects);
        return { seed, config, buildings, trees, roads, blocks, streets, ...spatial,
            maxHeight: objects.reduce((max, object) => Math.max(max, object.height), 0) + 3 };
    }

    function plantOpenSpaces(openSpaces, seed) {
        let state = (seed ^ 0x9e3779b9) >>> 0;
        const random = () => {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            return state / 4294967296;
        };
        return Array.from(openSpaces, ([block, type]) => {
            const halfWidth = (block.x1 - block.x0) / 2;
            const halfDepth = (block.z1 - block.z0) / 2;
            const centerX = (block.x0 + block.x1) / 2;
            const centerZ = (block.z0 + block.z1) / 2;
            const inset = Math.min(4, Math.min(halfWidth, halfDepth) * 0.46);
            const bedRadius = Math.min(1.8, inset * 0.7);
            const slots = type === "courtyard" ? [[1, 1]]
                : type === "centralPark" ? [
                    [0, 0], [0.5, 0], [1, 0], [0, 0.5],
                    [1, 0.5], [0, 1], [0.5, 1], [1, 1],
                ]
                : [[0, 0], [1, 0], [0, 1]];
            // Limit canopy diameter by the tightest spacing of the three rows.
            const centralRadius = Math.min(1.55,
                (Math.min(halfWidth, halfDepth) - PARK_PATH_HALF_WIDTH - 0.8) / 7);
            const trees = [];
            for (const sideX of [-1, 1]) for (const sideZ of [-1, 1]) {
                for (const [slotX, slotZ] of slots) {
                    const radius = type === "centralPark" ? centralRadius * (0.8 + random() * 0.2)
                        : type === "park" ? 0.8 + random() * 0.25 : 1.2 + random() * 0.55;
                    const minimum = PARK_PATH_HALF_WIDTH + radius + 0.4;
                    const offsetX = type === "courtyard" ? halfWidth - inset
                        : minimum + (0.94 * slotX + 0.06 * random()) * (halfWidth - radius - 0.4 - minimum);
                    const offsetZ = type === "courtyard" ? halfDepth - inset
                        : minimum + (0.94 * slotZ + 0.06 * random()) * (halfDepth - radius - 0.4 - minimum);
                    const shade = 0.85 + random() * 0.3;
                    trees.push({
                        x: centerX + sideX * offsetX,
                        z: centerZ + sideZ * offsetZ,
                        height: 3.8 + random() * 1.2,
                        halfWidth: radius, halfDepth: radius, style: TREE_STYLE, variation: 0,
                        color: [0.15 * shade, 0.37 * shade, 0.095 * shade],
                    });
                }
            }
            return { block, type, centerX, centerZ, bedRadius, trees };
        });
    }

    function createStreetLayout(config, origin, buildings, roads, openSpaces) {
        const width = config.width / STREET.CELL_SIZE, height = config.depth / STREET.CELL_SIZE;
        const pixels = new Uint8Array(width * height).fill(STREET.MATERIAL.grass);
        const coverage = new Uint8Array(width * height);
        for (const b of buildings) {
            const pad = 1.5;
            const x0 = Math.max(0, Math.floor((b.x - b.halfWidth - pad - origin[0]) / STREET.CELL_SIZE));
            const x1 = Math.min(width, Math.ceil((b.x + b.halfWidth + pad - origin[0]) / STREET.CELL_SIZE));
            const z0 = Math.max(0, Math.floor((b.z - b.halfDepth - pad - origin[1]) / STREET.CELL_SIZE));
            const z1 = Math.min(height, Math.ceil((b.z + b.halfDepth + pad - origin[1]) / STREET.CELL_SIZE));
            for (let iz = z0; iz < z1; iz++) for (let ix = x0; ix < x1; ix++) {
                pixels[iz * width + ix] = STREET.MATERIAL.concrete;
            }
        }
        const cellSize = STREET.CELL_SIZE;
        for (const { block, type, centerX, centerZ, bedRadius, trees } of openSpaces) {
            const x0 = Math.ceil((block.x0 - origin[0]) / cellSize - 0.5);
            const x1 = Math.ceil((block.x1 - origin[0]) / cellSize - 0.5);
            const z0 = Math.ceil((block.z0 - origin[1]) / cellSize - 0.5);
            const z1 = Math.ceil((block.z1 - origin[1]) / cellSize - 0.5);
            for (let iz = z0; iz < z1; iz++) for (let ix = x0; ix < x1; ix++) {
                const x = origin[0] + (ix + 0.5) * cellSize;
                const z = origin[1] + (iz + 0.5) * cellSize;
                const paved = type === "courtyard"
                    ? !trees.some(tree => (x - tree.x) ** 2 + (z - tree.z) ** 2 < bedRadius ** 2)
                    : Math.abs(x - centerX) < PARK_PATH_HALF_WIDTH || Math.abs(z - centerZ) < PARK_PATH_HALF_WIDTH;
                pixels[iz * width + ix] = paved ? STREET.MATERIAL.concrete : STREET.MATERIAL.grass;
            }
        }
        for (const r of roads) {
            const half = r.width / 2;
            const x0 = Math.max(0, Math.floor((r.x0 - (r.axis === 1 ? half : 0) - origin[0]) / STREET.CELL_SIZE));
            const x1 = Math.min(width, Math.ceil((r.x1 + (r.axis === 1 ? half : 0) - origin[0]) / STREET.CELL_SIZE));
            const z0 = Math.max(0, Math.floor((r.z0 - (r.axis === 0 ? half : 0) - origin[1]) / STREET.CELL_SIZE));
            const z1 = Math.min(height, Math.ceil((r.z1 + (r.axis === 0 ? half : 0) - origin[1]) / STREET.CELL_SIZE));
            for (let iz = z0; iz < z1; iz++) for (let ix = x0; ix < x1; ix++) {
                const wx = origin[0] + (ix + 0.5) * STREET.CELL_SIZE;
                const wz = origin[1] + (iz + 0.5) * STREET.CELL_SIZE;
                const rDist = normalizedRadius(wx, wz, config);
                const wobble = 0.05 * Math.sin(wx * 0.07) * Math.cos(wz * 0.07);
                if (rDist + wobble > ROAD_RADIUS) continue;
                const i = iz * width + ix;
                const across = r.axis === 0 ? wz - r.z0 : wx - r.x0;
                coverage[i]++;
                pixels[i] = Math.abs(across) < STREET.CELL_SIZE / 2
                    ? (r.axis === 0 ? STREET.MATERIAL.stripeX : STREET.MATERIAL.stripeZ) : STREET.MATERIAL.asphalt;
            }
        }
        for (let i = 0; i < pixels.length; i++) if (coverage[i] > 1) pixels[i] = STREET.MATERIAL.asphalt;
        return { width, height, origin, pixels };
    }

    function createSpatialIndex(config, origin, objects) {
        const gridWidth = Math.ceil(config.width / GRID_CELL), gridHeight = Math.ceil(config.depth / GRID_CELL);
        const cells = Array.from({ length: gridWidth * gridHeight }, () => []);
        objects.forEach((b, index) => {
            const minX = Math.floor((b.x - b.halfWidth - origin[0]) / GRID_CELL);
            const maxX = Math.floor((b.x + b.halfWidth - origin[0]) / GRID_CELL);
            const minZ = Math.floor((b.z - b.halfDepth - origin[1]) / GRID_CELL);
            const maxZ = Math.floor((b.z + b.halfDepth - origin[1]) / GRID_CELL);
            for (let z = minZ; z <= maxZ; z++) for (let x = minX; x <= maxX; x++) cells[z * gridWidth + x].push(index + 1);
        });
        const maxCellCount = cells.reduce((max, cell) => Math.max(max, cell.length), 0);
        const cellCapacity = Math.max(CELL_CAPACITY, maxCellCount);
        const indices = new Int32Array(cells.length * cellCapacity);
        cells.forEach((cell, i) => indices.set(cell, i * cellCapacity));
        return { gridWidth, gridHeight, indices, maxCellCount, cellCapacity };
    }

    // Keep each record within a row; shader lookups derive the layout from textureSize.
    function packTexture(data, texelsPerRecord, channels, maxSize, label) {
        const recordCount = Math.max(1, data.length / (texelsPerRecord * channels));
        const recordsPerRow = Math.min(Math.floor(maxSize / texelsPerRecord),
            Math.ceil(Math.sqrt(recordCount / texelsPerRecord)));
        const width = recordsPerRow * texelsPerRecord;
        const height = Math.ceil(recordCount / recordsPerRow);
        if (recordsPerRow < 1 || height > maxSize) {
            throw new RangeError(`City ${label} data exceeds the GPU texture capacity (${maxSize} x ${maxSize})`);
        }
        const pixels = data.length === width * height * channels
            ? data : new data.constructor(width * height * channels);
        if (pixels !== data) pixels.set(data);
        return { width, height, pixels };
    }

    function upload(gl, program, city) {
        const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
        if (city.streets.width > maxSize || city.streets.height > maxSize) {
            throw new RangeError(`City street texture (${city.streets.width} x ${city.streets.height}) exceeds the GPU limit (${maxSize}); reduce width or depth`);
        }
        const objects = city.buildings.concat(city.trees);
        // Keep a valid texture even if an extremely sparse city has no objects.
        const data = new Float32Array(Math.max(1, objects.length) * 12);
        objects.forEach((b, i) => data.set([b.x, BASE_Y, b.z, b.height,
            b.halfWidth, b.halfDepth, b.style, b.variation, ...b.color, 0], i * 12));
        const buildingTexture = packTexture(data, 3, 4, maxSize, 'building');
        const indexTexture = packTexture(city.indices, city.cellCapacity, 1, maxSize, 'spatial index');
        function texture(unit, internal, width, height, format, type, pixels) {
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
            gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, pixels);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        }
        texture(3, gl.RGBA32F, buildingTexture.width, buildingTexture.height,
            gl.RGBA, gl.FLOAT, buildingTexture.pixels);
        texture(4, gl.R32I, indexTexture.width, indexTexture.height,
            gl.RED_INTEGER, gl.INT, indexTexture.pixels);
        gl.uniform1i(gl.getUniformLocation(program, "cityBuildings"), 3);
        gl.uniform1i(gl.getUniformLocation(program, "cityIndex"), 4);
        gl.uniform2i(gl.getUniformLocation(program, "cityGridSize"), city.gridWidth, city.gridHeight);
        gl.uniform1i(gl.getUniformLocation(program, "cityCellCapacity"), city.cellCapacity);
        gl.uniform2fv(gl.getUniformLocation(program, "cityOrigin"), city.streets.origin);
        gl.uniform2f(gl.getUniformLocation(program, "citySize"), city.config.width, city.config.depth);
        gl.uniform1f(gl.getUniformLocation(program, "cityMaxHeight"), city.maxHeight);
    }

    const shader = `
uniform highp sampler2D cityBuildings;
uniform highp isampler2D cityIndex;
uniform ivec2 cityGridSize;
uniform int cityCellCapacity;
uniform float cityMaxHeight;
uniform vec2 cityOrigin;
uniform vec2 citySize;
uniform bool uPerformanceMode;
const float CITY_CELL = ${GRID_CELL}.0;
const float CITY_TREE_STYLE = ${TREE_STYLE}.0;
uniform highp sampler2D concreteTex;
uniform highp sampler2D concreteBump;
uniform highp sampler2D brickTex;
uniform highp sampler2D brickBump;

float wallTex(highp sampler2D tex, vec3 p, vec3 n, float t, float tile, float seed) {
    if (t >= 450.0) return 1.0;
    vec2 uv = abs(n.z) > 0.5 ? p.xy : p.zy;
    uv = uv / tile + vec2(seed * 7.0, 0.0);
    float size = float(textureSize(tex, 0).x);
    float lod = clamp(log2(max(t, 0.001) * 0.0012 * size / tile), 0.0, 10.0);
    vec3 c = textureLod(tex, uv, lod).rgb;
    vec3 avg = textureLod(tex, vec2(0.5), log2(size)).rgb;
    const vec3 W = vec3(0.299, 0.587, 0.114);
    return clamp(dot(c, W) / max(dot(avg, W), 0.001), 0.4, 1.8);
}

vec3 wallBump(highp sampler2D tex, vec3 p, vec3 n, float t, float tile, float seed, float depth) {
    if (t >= 250.0) return n;
    vec2 uv = abs(n.z) > 0.5 ? p.xy : p.zy;
    uv = uv / tile + vec2(seed * 7.0, 0.0);
    vec3 tangent = abs(n.z) > 0.5 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
    vec3 bitangent = vec3(0.0, 1.0, 0.0);
    float size = float(textureSize(tex, 0).x);
    float lod = clamp(log2(max(t, 0.001) * 0.0012 * size / tile), 0.0, 10.0);
    float e = exp2(lod) / size;
    float du = textureLod(tex, uv + vec2(e, 0.0), lod).r - textureLod(tex, uv - vec2(e, 0.0), lod).r;
    float dv = textureLod(tex, uv + vec2(0.0, e), lod).r - textureLod(tex, uv - vec2(0.0, e), lod).r;
    vec2 slope = vec2(du, dv) / (2.0 * e * tile);
    float fade = 1.0 - smoothstep(80.0, 250.0, t);
    return normalize(n - depth * fade * (slope.x * tangent + slope.y * bitangent));
}

ivec2 cityBuildingTexel(int id) {
    int perRow = textureSize(cityBuildings, 0).x / 3;
    return ivec2((id % perRow) * 3, id / perRow);
}

void cityPart(Ray ray, vec3 center, vec3 size, vec3 stone, float style, float variation,
              inout HitData hit) {
    float t; vec3 normal;
    if (!intersectBox(ray, center, size, t, normal) || t >= hit.t) return;
    vec3 p = ray.origin + ray.direction * t;
    vec3 color = stone;
    bool window = false;
    float pane = 0.0;
    vec2 paneId = vec2(0.0);
    if (abs(normal.y) < 0.5) {
        float across = abs(normal.z) > 0.5 ? p.x : p.z;
        float paneWidth = style == 3.0 ? 0.85 : 0.72;
        float u = fract(across / paneWidth);
        float v = fract(p.y / ${BUILDING.FLOOR_HEIGHT});
        window = u > 0.17 && u < 0.83 && v > 0.23 && v < 0.84;
        if (style == 3.0) window = u > 0.04 && u < 0.96 && v > 0.10;
        if (window) {
            paneId = floor(vec2(across / paneWidth, p.y / ${BUILDING.FLOOR_HEIGHT}));
            pane = fract(sin(dot(paneId, vec2(12.9898, 78.233)) + variation * 51.0) * 43758.5453);
            color = mix(vec3(0.16, 0.25, 0.31), vec3(0.40, 0.53, 0.59), pane * 0.65 + variation * 0.35);
        } else if (style == 1.0) {
            //vec2 brick = vec2(p.y / 0.18, across / 0.42 + step(0.5, fract(p.y / 0.36)) * 0.5);
            //if (fract(brick.x) < 0.08 || fract(brick.y) < 0.05) color *= 0.77;
            color *= wallTex(brickTex, p, normal, t, 3.0, variation);
            normal = wallBump(brickBump, p, normal, t, 3.0, variation, 0.5);
        } else if (style != 3.0) {
            color *= wallTex(concreteTex, p, normal, t, 1.0, variation);
            normal = wallBump(concreteBump, p, normal, t, 1.0, variation, 0.05);
        } else {
            color = stone * 0.4;    
        }

        if (center.y + size.y - p.y < 0.16) { color = stone * 1.15; window = false; }
    } else {
        color = stone * 0.57;
        vec2 edge = size.xz - abs(p.xz - center.xz);
        if (min(edge.x, edge.y) < 0.15) color = stone;
    }
    //float reflectivity = window && !uPerformanceMode ? 0.16 : 0.;
    float reflectivity = window && !uPerformanceMode ? (style == 3.0 ? 0.5 : 0.16) : 0.;
    vec3 emission = vec3(0.0);
    if (window) {
        // Spread switch times evenly over 35 seconds of the four-minute orbit.
        const float switchSpan = 6.2831853 * (35.0 / 240.0);
        float elevation = asin(clamp(uSunDirection.y, -1.0, 1.0));
        float switchProgress = (0.10 - elevation) / switchSpan;
        if (switchProgress > 0.0 && pane < 0.40) {
            // Seed the schedule with the building, facade, and pane.
            float facade = dot(normal.xz, vec2(1.0, 2.0));
            float switchTime = fract(sin(dot(paneId, vec2(31.413, 17.719))
                + variation * 251.73 + facade * 5.81) * 43758.5453);
            float lit = step(switchTime, switchProgress);
            float tint = fract(pane * 137.17 + variation);
            vec3 amber = vec3(1.0, 0.64, 0.30);
            vec3 warmWhite = vec3(1.0, 0.89, 0.74);
            vec3 paleYellow = vec3(1.0, 0.86, 0.46);
            vec3 lightColor = tint < 0.5
                ? mix(amber, warmWhite, tint * 2.0)
                : mix(warmWhite, paleYellow, tint * 2.0 - 1.0);
            emission = lightColor * (lit * 0.75);
        }
    }
    hit = HitData(true, t, p, normal, color, reflectivity, window ? 0.3 : 0.08, false, emission);
}

bool intersectCityTree(Ray local, float height, float radius, float limit,
                       out float t, out vec3 normal, out bool foliage) {
    vec3 canopy = vec3(0.0, height - radius, 0.0);
    t = limit;
    float partT;
    vec3 partNormal;
    foliage = intersectSphere(local, canopy, radius, partT, partNormal) && partT < t;
    if (foliage) {
        t = partT;
        normal = partNormal;
    }
    float halfTrunk = canopy.y * 0.5;
    if (intersectCylinder(local, vec3(0.0, halfTrunk, 0.0), radius * 0.13, halfTrunk,
                          partT, partNormal) && partT < t) {
        t = partT;
        normal = partNormal;
        foliage = false;
    }
    return t < limit;
}

void cityBuilding(Ray ray, int id, inout HitData hit) {
    ivec2 texel = cityBuildingTexel(id);
    vec4 b = texelFetch(cityBuildings, texel, 0);
    vec4 info = texelFetch(cityBuildings, texel + ivec2(1, 0), 0);
    vec3 stone = texelFetch(cityBuildings, texel + ivec2(2, 0), 0).rgb;
    Ray local = Ray(ray.origin - b.xyz, ray.direction);
    float t; vec3 n;
    if (info.z == CITY_TREE_STYLE) {
        bool foliage;
        if (intersectCityTree(local, b.w, info.x, hit.t, t, n, foliage)) {
            vec3 color = foliage ? stone : vec3(0.29, 0.18, 0.10);
            hit = HitData(true, t, local.origin + local.direction * t, n, color, 0.0, 0.04, false, vec3(0.0));
        }
        return;
    }
    if (!intersectBox(local, vec3(0.0, (b.w + 2.5) * 0.5, 0.0), vec3(info.x, (b.w + 2.5) * 0.5, info.y), t, n)) return;
    if (info.z == 2.0 && b.w > 22.0) {
        cityPart(local, vec3(0.0, b.w * 0.09, 0.0), vec3(info.x, b.w * 0.09, info.y), stone, info.z, info.w, hit);
        cityPart(local, vec3(0.0, b.w * 0.43, 0.0), vec3(info.x * 0.82, b.w * 0.25, info.y * 0.82), stone, info.z, info.w, hit);
        cityPart(local, vec3(0.0, b.w * 0.77, 0.0), vec3(info.x * 0.64, b.w * 0.09, info.y * 0.64), stone, info.z, info.w, hit);
        cityPart(local, vec3(0.0, b.w * 0.93, 0.0), vec3(info.x * 0.43, b.w * 0.07, info.y * 0.43), stone, info.z, info.w, hit);
        cityPart(local, vec3(0.0, b.w + 1.2, 0.0), vec3(0.10, 1.2, 0.10), vec3(0.43), 0.0, info.w, hit);
    } else {
        float setback = info.z == 0.0 && b.w > 16.0 ? 0.78 : 1.0;
        float podium = setback < 1.0 ? 0.22 : 1.0;
        cityPart(local, vec3(0.0, b.w * podium * 0.5, 0.0), vec3(info.x, b.w * podium * 0.5, info.y), stone, info.z, info.w, hit);
        if (setback < 1.0) cityPart(local, vec3(0.0, b.w * (1.0 + podium) * 0.5, 0.0), vec3(info.x * setback, b.w * (1.0 - podium) * 0.5, info.y * setback), stone, info.z, info.w, hit);
        // Small roof houses break up flat silhouettes without per-story geometry.
        cityPart(local, vec3(info.x * 0.25, b.w + 0.55, 0.0), vec3(info.x * 0.24, 0.55, info.y * 0.28), stone * 0.75, 0.0, info.w, hit);
    }
}

void intersectCity(Ray ray, inout HitData hit) {
    vec3 lower = vec3(cityOrigin.x, ${BASE_Y}, cityOrigin.y);
    vec3 upper = vec3(cityOrigin.x + citySize.x, cityMaxHeight, cityOrigin.y + citySize.y);
    float enter = 0.001, leave = hit.t;
    for (int axis = 0; axis < 3; axis++) {
        if (abs(ray.direction[axis]) < 1e-7) {
            if (ray.origin[axis] < lower[axis] || ray.origin[axis] > upper[axis]) return;
        } else {
            vec2 times = (vec2(lower[axis], upper[axis]) - ray.origin[axis]) / ray.direction[axis];
            enter = max(enter, min(times.x, times.y));
            leave = min(leave, max(times.x, times.y));
        }
    }
    if (enter >= leave) return;
    vec2 start = (ray.origin.xz + ray.direction.xz * (enter + 0.0001) - cityOrigin) / CITY_CELL;
    ivec2 cell = clamp(ivec2(floor(start)), ivec2(0), cityGridSize - 1);
    ivec2 stepTo = ivec2(sign(ray.direction.xz));
    vec2 next = vec2(1e20), delta = vec2(1e20);
    for (int axis = 0; axis < 2; axis++) {
        if (abs(ray.direction.xz[axis]) < 1e-7) continue;
        float boundary = cityOrigin[axis] + float(cell[axis] + max(stepTo[axis], 0)) * CITY_CELL;
        next[axis] = (boundary - ray.origin.xz[axis]) / ray.direction.xz[axis];
        delta[axis] = CITY_CELL / abs(ray.direction.xz[axis]);
    }
    int indexPerRow = textureSize(cityIndex, 0).x / cityCellCapacity;
    int maxSteps = min(cityGridSize.x + cityGridSize.y, 100);
    for (int step = 0; step < maxSteps; step++) {
        int row = cell.y * cityGridSize.x + cell.x;
        ivec2 cellTexel = ivec2((row % indexPerRow) * cityCellCapacity, row / indexPerRow);
        for (int slot = 0; slot < cityCellCapacity; slot++) {
            int id = texelFetch(cityIndex, cellTexel + ivec2(slot, 0), 0).r - 1;
            if (id < 0) break;
            cityBuilding(ray, id, hit);
        }
        float exitCell = min(next.x, next.y);
        if (hit.t <= exitCell || exitCell >= leave) break;
        if (next.x == exitCell) { cell.x += stepTo.x; next.x += delta.x; }
        if (next.y == exitCell) { cell.y += stepTo.y; next.y += delta.y; }
        if (any(lessThan(cell, ivec2(0))) || any(greaterThanEqual(cell, cityGridSize))) break;
    }
    if (hit.hit) hit.point = ray.origin + ray.direction * hit.t;
}

bool cityBuildingShadow(Ray ray, int id, float maxDist) {
    ivec2 texel = cityBuildingTexel(id);
    vec4 b = texelFetch(cityBuildings, texel, 0);
    vec4 info = texelFetch(cityBuildings, texel + ivec2(1, 0), 0);
    Ray local = Ray(ray.origin - b.xyz, ray.direction);
    float t; vec3 n;
    if (info.z == CITY_TREE_STYLE) {
        bool foliage;
        return intersectCityTree(local, b.w, info.x, maxDist, t, n, foliage);
    }
    if (!intersectBox(local, vec3(0.0, (b.w + 2.5) * 0.5, 0.0), vec3(info.x, (b.w + 2.5) * 0.5, info.y), t, n)) return false;
    if (info.z == 2.0 && b.w > 22.0) {
        if (intersectBox(local, vec3(0.0, b.w * 0.09, 0.0), vec3(info.x, b.w * 0.09, info.y), t, n) && t < maxDist) return true;
        if (intersectBox(local, vec3(0.0, b.w * 0.43, 0.0), vec3(info.x * 0.82, b.w * 0.25, info.y * 0.82), t, n) && t < maxDist) return true;
        if (intersectBox(local, vec3(0.0, b.w * 0.77, 0.0), vec3(info.x * 0.64, b.w * 0.09, info.y * 0.64), t, n) && t < maxDist) return true;
        if (intersectBox(local, vec3(0.0, b.w * 0.93, 0.0), vec3(info.x * 0.43, b.w * 0.07, info.y * 0.43), t, n) && t < maxDist) return true;
        if (intersectBox(local, vec3(0.0, b.w + 1.2, 0.0), vec3(0.10, 1.2, 0.10), t, n) && t < maxDist) return true;
    } else {
        float setback = info.z == 0.0 && b.w > 16.0 ? 0.78 : 1.0;
        float podium = setback < 1.0 ? 0.22 : 1.0;
        if (intersectBox(local, vec3(0.0, b.w * podium * 0.5, 0.0), vec3(info.x, b.w * podium * 0.5, info.y), t, n) && t < maxDist) return true;
        if (setback < 1.0) {
            if (intersectBox(local, vec3(0.0, b.w * (1.0 + podium) * 0.5, 0.0), vec3(info.x * setback, b.w * (1.0 - podium) * 0.5, info.y * setback), t, n) && t < maxDist) return true;
        }
        if (intersectBox(local, vec3(info.x * 0.25, b.w + 0.55, 0.0), vec3(info.x * 0.24, 0.55, info.y * 0.28), t, n) && t < maxDist) return true;
    }
    return false;
}

bool intersectCityShadow(Ray ray, float maxDist) {
    vec3 lower = vec3(cityOrigin.x, ${BASE_Y}, cityOrigin.y);
    vec3 upper = vec3(cityOrigin.x + citySize.x, cityMaxHeight, cityOrigin.y + citySize.y);
    float enter = 0.001, leave = maxDist;
    for (int axis = 0; axis < 3; axis++) {
        if (abs(ray.direction[axis]) < 1e-7) {
            if (ray.origin[axis] < lower[axis] || ray.origin[axis] > upper[axis]) return false;
        } else {
            vec2 times = (vec2(lower[axis], upper[axis]) - ray.origin[axis]) / ray.direction[axis];
            enter = max(enter, min(times.x, times.y));
            leave = min(leave, max(times.x, times.y));
        }
    }
    if (enter >= leave) return false;
    vec2 start = (ray.origin.xz + ray.direction.xz * (enter + 0.0001) - cityOrigin) / CITY_CELL;
    ivec2 cell = clamp(ivec2(floor(start)), ivec2(0), cityGridSize - 1);
    ivec2 stepTo = ivec2(sign(ray.direction.xz));
    vec2 next = vec2(1e20), delta = vec2(1e20);
    for (int axis = 0; axis < 2; axis++) {
        if (abs(ray.direction.xz[axis]) < 1e-7) continue;
        float boundary = cityOrigin[axis] + float(cell[axis] + max(stepTo[axis], 0)) * CITY_CELL;
        next[axis] = (boundary - ray.origin.xz[axis]) / ray.direction.xz[axis];
        delta[axis] = CITY_CELL / abs(ray.direction.xz[axis]);
    }
    int indexPerRow = textureSize(cityIndex, 0).x / cityCellCapacity;
    int maxSteps = min(cityGridSize.x + cityGridSize.y, 64);
    for (int step = 0; step < maxSteps; step++) {
        int row = cell.y * cityGridSize.x + cell.x;
        ivec2 cellTexel = ivec2((row % indexPerRow) * cityCellCapacity, row / indexPerRow);
        for (int slot = 0; slot < cityCellCapacity; slot++) {
            int id = texelFetch(cityIndex, cellTexel + ivec2(slot, 0), 0).r - 1;
            if (id < 0) break;
            if (cityBuildingShadow(ray, id, maxDist)) return true;
        }
        float exitCell = min(next.x, next.y);
        if (exitCell >= leave) break;
        if (next.x == exitCell) { cell.x += stepTo.x; next.x += delta.x; }
        if (next.y == exitCell) { cell.y += stepTo.y; next.y += delta.y; }
        if (any(lessThan(cell, ivec2(0))) || any(greaterThanEqual(cell, cityGridSize))) break;
    }
    return false;
}`;

    return Object.freeze({ generate, upload, shader, CONFIG,
        WIDTH: CONFIG.width, DEPTH: CONFIG.depth, GRID_CELL, CELL_CAPACITY });
})();
