const SURFACE = `
uniform highp usampler2D streetLayout;
uniform vec2 streetOrigin;

const float GROUND_Y = -0.75;
const float CURB_Y = GROUND_Y + 0.09;
const float STREET_CELL = ${STREET.CELL_SIZE.toFixed(2)};
const float STREET_TILE = ${STREET.TILE_SIZE.toFixed(2)};
const uint GRASS = ${STREET.MATERIAL.grass}u;
const uint CONCRETE = ${STREET.MATERIAL.concrete}u;
const uint STRIPE_X = ${STREET.MATERIAL.stripeX}u;
const uint STRIPE_Z = ${STREET.MATERIAL.stripeZ}u;
const float CORN_ROW_SPACING = 1.5;
const float CORN_ROW_INSET = 0.31;
const float CORN_HEIGHT = 1.55;
const vec2 CORNFIELD_SIZE = vec2(432.0, 468.0);

vec2 cornfieldStart() {
    return vec2(-CORNFIELD_SIZE.x * 0.5, streetOrigin.y - 12.0 - CORNFIELD_SIZE.y);
}

bool inStreetGrid(ivec2 cell, ivec2 size) {
    return all(greaterThanEqual(cell, ivec2(0))) && all(lessThan(cell, size));
}

uint streetMaterial(vec2 point) {
    ivec2 cell = ivec2(floor((point - streetOrigin) / STREET_CELL));
    if (!inStreetGrid(cell, textureSize(streetLayout, 0))) return GRASS;
    return texelFetch(streetLayout, cell, 0).r;
}

bool intersectSidewalk(Ray ray, float limit, out float t, out vec3 normal) {
    ivec2 size = textureSize(streetLayout, 0);
    vec2 farEdge = streetOrigin + vec2(size) * STREET_CELL;
    vec3 lower = vec3(streetOrigin.x, GROUND_Y, streetOrigin.y);
    vec3 upper = vec3(farEdge.x, CURB_Y, farEdge.y);
    float enter = 0.001;
    float leave = limit;
    normal = vec3(0.0, 1.0, 0.0);
    for (int axis = 0; axis < 3; axis++) {
        float direction = ray.direction[axis];
        float origin = ray.origin[axis];
        if (abs(direction) < 1e-6) {
            if (origin < lower[axis] || origin >= upper[axis]) return false;
            continue;
        }
        float a = (lower[axis] - origin) / direction;
        float b = (upper[axis] - origin) / direction;
        float near = min(a, b);
        if (near > enter) {
            enter = near;
            normal = vec3(0.0);
            normal[axis] = -sign(direction);
        }
        leave = min(leave, max(a, b));
    }
    if (enter >= leave) return false;

    vec2 direction = ray.direction.xz;
    vec2 origin = ray.origin.xz - streetOrigin;
    vec2 start = (origin + direction * (enter + min(0.00001, (leave - enter) * 0.5))) / STREET_CELL;
    ivec2 cell = clamp(ivec2(floor(start)), ivec2(0), size - 1);
    ivec2 stepTo = ivec2(sign(direction));
    vec2 next = vec2(1e10);
    vec2 delta = vec2(1e10);
    for (int axis = 0; axis < 2; axis++) {
        if (abs(direction[axis]) < 1e-6) continue;
        float boundary = float(cell[axis] + max(stepTo[axis], 0)) * STREET_CELL;
        next[axis] = (boundary - origin[axis]) / direction[axis];
        delta[axis] = STREET_CELL / abs(direction[axis]);
    }

    t = enter;
    for (int i = 0; i < 64; i++) {
        if (texelFetch(streetLayout, cell, 0).r == CONCRETE) return true;

        t = min(next.x, next.y);
        if (t >= leave) break;
        normal = vec3(0.0);
        if (next.x == t) {
            cell.x += stepTo.x;
            next.x += delta.x;
            normal.x = -float(stepTo.x);
        }
        if (next.y == t) {
            cell.y += stepTo.y;
            next.y += delta.y;
            normal.z = -float(stepTo.y);
        }
        if (!inStreetGrid(cell, size)) break;
        normal = normalize(normal);
    }
    return false;
}

float surfaceHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}

float surfaceNoise(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(surfaceHash(cell), surfaceHash(cell + vec2(1, 0)), f.x),
               mix(surfaceHash(cell + vec2(0, 1)), surfaceHash(cell + vec2(1, 1)), f.x), f.y);
}

bool intersectCornRows(Ray ray, float limit, out float t, out vec3 normal) {
    vec2 start = cornfieldStart();
    vec2 end = start + CORNFIELD_SIZE;
    vec3 low = vec3(start.x, GROUND_Y, start.y);
    vec3 high = vec3(end.x, GROUND_Y + CORN_HEIGHT, end.y);
    float enter = 0.001;
    float leave = limit;
    vec3 enterNormal = vec3(0.0);
    vec3 leaveNormal = vec3(0.0);
    for (int axis = 0; axis < 3; axis++) {
        float d = ray.direction[axis];
        float o = ray.origin[axis];
        if (abs(d) < 1e-6) {
            if (o < low[axis] || o > high[axis]) return false;
            continue;
        }
        float a = (low[axis] - o) / d;
        float b = (high[axis] - o) / d;
        if (min(a, b) > enter) {
            enter = min(a, b);
            enterNormal = vec3(0.0);
            enterNormal[axis] = -sign(d);
        }
        if (max(a, b) < leave) {
            leave = max(a, b);
            leaveNormal = vec3(0.0);
            leaveNormal[axis] = sign(d);
        }
        if (enter >= leave) return false;
    }

    float x = ray.origin.x + enter * ray.direction.x - start.x;
    float row = floor(x / CORN_ROW_SPACING);
    float left = row * CORN_ROW_SPACING + CORN_ROW_INSET;
    float right = left + CORN_ROW_SPACING - 2.0 * CORN_ROW_INSET;
    float dx = ray.direction.x;
    bool insideRow = x >= left && x <= right;
    // Within the field bounds, the first periodic row boundary is sufficient.
    if (!insideRow) {
        if (abs(dx) < 1e-6) return false;
        float boundary = dx > 0.0
            ? left + (x > right ? CORN_ROW_SPACING : 0.0)
            : right - (x < left ? CORN_ROW_SPACING : 0.0);
        t = enter + (boundary - x) / dx;
        normal = vec3(-sign(dx), 0.0, 0.0);
        return t < leave;
    }

    if (enter > 0.001) {
        t = enter;
        normal = enterNormal;
        return true;
    }
    float sideExit = abs(dx) > 1e-6 ? enter + ((dx > 0.0 ? right : left) - x) / dx : 1e10;
    t = min(sideExit, leave);
    normal = sideExit < leave ? vec3(sign(dx), 0.0, 0.0) : leaveNormal;
    return t > 0.001 && t < limit;
}

vec3 cornColor(vec3 point, vec3 normal, float distanceToHit) {
    float detail = 1.0 - smoothstep(18.0, 85.0, distanceToHit);
    float leaves = mix(0.5, surfaceNoise(point.xz * vec2(7.0, 4.0) + point.y * 3.0), detail);
    float stand = surfaceNoise(point.xz * vec2(0.38, 0.15));
    vec3 green = mix(vec3(0.14, 0.24, 0.045), vec3(0.35, 0.40, 0.09), leaves);
    vec3 gold = mix(vec3(0.32, 0.34, 0.08), vec3(0.60, 0.51, 0.16), leaves);
    float tops = clamp((point.y - GROUND_Y) / CORN_HEIGHT, 0.0, 1.0);
    return mix(green, gold, tops * (0.5 + 0.5 * stand)) * (0.72 + 0.28 * max(normal.y, 0.0));
}

vec3 surfaceColor(uint material, vec3 point, vec3 normal, float distanceToHit) {
    vec2 p = point.xz;
    float detail = 1.0 - smoothstep(6.0, 30.0, distanceToHit);
    float grain = (surfaceNoise(p * 36.0) - 0.5) * detail;
    if (material == GRASS) {
        vec2 field = p - cornfieldStart();
        if (all(greaterThanEqual(field, vec2(0.0))) && all(lessThan(field, CORNFIELD_SIZE))) {
            return vec3(0.30, 0.21, 0.105) + grain * 0.14;
        }
        float patches = 0.65 * surfaceNoise(p * 0.7) + 0.35 * surfaceNoise(p * 4.0);
        vec3 grass = mix(vec3(0.11, 0.23, 0.055), vec3(0.38, 0.48, 0.14), patches);

        vec2 cityHalfSize = vec2(textureSize(streetLayout, 0)) * STREET_CELL * 0.5;
        vec2 cityCenter = streetOrigin + cityHalfSize;
        float outOfCity = smoothstep(0.75, 0.92, length((p - cityCenter) / cityHalfSize));
        if (outOfCity > 0.0) {
            vec2 plot = floor(p / 28.0);
            vec2 plotUV = fract(p / 28.0);
            float plotRand = surfaceHash(plot);
            vec2 edge = min(plotUV, 1.0 - plotUV);
            float border = smoothstep(0.03, 0.08, min(edge.x, edge.y));
            if (plotRand > 0.58) {
                float rows = 0.035 * sin((plotRand > 0.79 ? p.x : p.y) * 2.2) * detail;
                vec3 dirt = mix(vec3(0.31, 0.20, 0.11), vec3(0.42, 0.29, 0.17), surfaceHash(plot + 7.1)) + rows;
                grass = mix(grass, dirt, border * outOfCity);
            } else if (plotRand > 0.36) {
                vec3 crop = mix(vec3(0.28, 0.37, 0.12), vec3(0.44, 0.43, 0.17), surfaceHash(plot + 3.3));
                grass = mix(grass, crop, border * outOfCity * 0.8);
            }
        }

        return grass + grain * 0.12;
    }
    if (material == CONCRETE) {
        vec2 slab = (p - streetOrigin) / STREET_CELL;
        vec2 edge = abs(fract(slab - 0.5) - 0.5);
        float joint = 1.0 - smoothstep(0.008, 0.035, min(edge.x, edge.y));
        vec3 color = vec3(0.69, 0.67, 0.61) + grain * 0.08;
        return color * (normal.y > 0.5 ? 1.0 - 0.32 * joint * detail : 0.75);
    }

    vec3 asphalt = vec3(0.19, 0.20, 0.22) + grain * 0.085;
    if (material == STRIPE_X || material == STRIPE_Z) {
        vec2 lane = p - streetOrigin;
        if (material == STRIPE_Z) lane = lane.yx;
        float center = abs(fract(lane.y / STREET_CELL) - 0.5) * STREET_CELL;
        float dash = abs(fract(lane.x / (STREET_TILE * 0.5)) - 0.5);
        float paint = (1.0 - smoothstep(0.018, 0.035, center)) * (1.0 - smoothstep(0.22, 0.27, dash));
        return mix(asphalt, vec3(0.94, 0.77, 0.34), paint);
    }
    return asphalt;
}

void intersectSurface(Ray ray, inout HitData hit) {
    float ground = abs(ray.direction.y) > 1e-6 ? (GROUND_Y - ray.origin.y) / ray.direction.y : -1.0;
    float limit = ground > 0.001 ? min(hit.t, ground) : hit.t;
    float t;
    vec3 normal;
    if (intersectCornRows(ray, limit, t, normal)) {
        vec3 point = ray.origin + ray.direction * t;
        hit = HitData(true, t, point, normal, cornColor(point, normal, t), 0.0, 0.0, false, vec3(0.0));
        return;
    }
    uint material;
    if (intersectSidewalk(ray, limit, t, normal)) {
        material = CONCRETE;
    } else {
        if (ground <= 0.001 || ground >= hit.t) return;
        t = ground;
        normal = vec3(0.0, -sign(ray.direction.y), 0.0);
        material = streetMaterial((ray.origin + ray.direction * t).xz);
    }

    vec3 point = ray.origin + ray.direction * t;
    hit = HitData(true, t, point, normal, surfaceColor(material, point, normal, t), 0.0, 0.0, false, vec3(0.0));
}`;
