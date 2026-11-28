const PLANE = `
uniform vec3 planePos;
uniform mat3 planeRot;
uniform sampler2D planeTex;
uniform sampler2D planeBump;
uniform float planeExhaustPower;
uniform bool uFirstPerson;
const float exhaustZ = 2.6;
const float exhaustRadius = 0.16;

vec3 planeExhaustGlow(Ray ray) {
    vec3 aft = planeRot[2];
    float rearView = -dot(ray.direction, aft);
    if (rearView <= 0.2) return vec3(0.0);

    // Sample a thin glow just behind the tail, in the plane of the exhaust rim.
    vec3 center = planePos + aft * (exhaustZ + 0.002);
    float t = dot(ray.origin - center, aft) / rearView;
    if (t <= 0.0) return vec3(0.0);
    vec3 offset = (ray.origin - center) + ray.direction * t;
    if (dot(offset, offset) >= 0.28 * 0.28) return vec3(0.0);

    float radius = length(offset);
    float rim = 1.0 - smoothstep(0.01, 0.055, abs(radius - exhaustRadius));
    float halo = 1.0 - smoothstep(0.05, 0.28, radius);
    float glow = (0.7 * rim + 0.3 * halo) * planeExhaustPower;
    return vec3(0.18, 0.55, 1.0) * glow * smoothstep(0.2, 0.6, rearView);
}

vec3 triplanar(sampler2D s, vec3 p, vec3 n, float scale) {
    vec3 w = pow(abs(n), vec3(4.0));
    w /= (w.x + w.y + w.z);
    vec3 cx = textureLod(s, p.yz * scale, 0.0).rgb;
    vec3 cy = textureLod(s, p.xz * scale, 0.0).rgb;
    vec3 cz = textureLod(s, p.xy * scale, 0.0).rgb;
    return cx * w.x + cy * w.y + cz * w.z;
}

float heightAt(vec3 p, vec3 n, float scale) {
    return triplanar(planeBump, p, n, scale).r;
}

vec3 bumpNormal(vec3 p, vec3 n, float scale, float strength) {
    float e = 0.01;
    float h0 = heightAt(p, n, scale);
    vec3 g = vec3(
        heightAt(p + vec3(e, 0.0, 0.0), n, scale) - h0,
        heightAt(p + vec3(0.0, e, 0.0), n, scale) - h0,
        heightAt(p + vec3(0.0, 0.0, e), n, scale) - h0
    ) / e;

    vec3 gt = g - n * dot(g, n);
    return normalize(n - strength * gt);
}

bool planeBody(Ray r, vec3 c, float radius, float halfLen, out float t, out vec3 n) {
    vec3 o = r.origin - c;
    vec3 nn = vec3(0.0);
    bool h = intersectCylinder(Ray(o.xzy, r.direction.xzy), vec3(0.0), radius, halfLen, t, nn);
    n = nn.xzy;
    return h;
}

bool planeNose(Ray r, vec3 c, float radius, float halfLen, out float t, out vec3 n) {
    vec3 o = r.origin - c;
    vec3 d = r.direction;
    vec3 nn = vec3(0.0);
    bool h = intersectCone(Ray(vec3(o.x, -o.z, o.y), vec3(d.x, -d.z, d.y)), vec3(0.0), radius, halfLen, t, nn);
    n = vec3(nn.x, nn.z, -nn.y);
    return h;
}

bool planeTail(Ray r, out float t, out vec3 n) {
    const float baseZ = 1.399;
    const float baseRadius = 0.35;
    const float halfLen = (exhaustZ - baseZ) * baseRadius / (2.0 * (baseRadius - exhaustRadius));
    vec3 o = r.origin - vec3(0.0, 0.0, baseZ + halfLen);
    vec3 nn = vec3(0.0);
    bool h = intersectCone(Ray(o.xzy, r.direction.xzy), vec3(0.0), baseRadius, halfLen, t, nn);
    n = nn.xzy;
    h = h && r.origin.z + t * r.direction.z <= exhaustZ;

    if (abs(r.direction.z) > 1e-6) {
        float capT = (exhaustZ - r.origin.z) / r.direction.z;
        vec2 capPoint = r.origin.xy + capT * r.direction.xy;
        if (capT > 0.001 && (!h || capT < t) && dot(capPoint, capPoint) <= exhaustRadius * exhaustRadius) {
            t = capT;
            n = vec3(0.0, 0.0, 1.0);
            return true;
        }
    }
    return h;
}

// Clip the ray against six planes. X runs along the span and Z along the chord.
bool planePrism(Ray r, float span, float halfThickness, vec2 root, vec2 tip, out float t, out vec3 n) {
    vec2 slope = (tip - root) / span;
    vec4 faces[6] = vec4[6](
        vec4(-1.0, 0.0, 0.0, 0.0), vec4(1.0, 0.0, 0.0, span),
        vec4(0.0, -1.0, 0.0, halfThickness), vec4(0.0, 1.0, 0.0, halfThickness),
        vec4(slope.x, 0.0, -1.0, -root.x), vec4(-slope.y, 0.0, 1.0, root.y)
    );
    float entry = -1e10;
    float exitT = 1e10;
    vec3 entryNormal = vec3(0.0);
    vec3 exitNormal = vec3(0.0);
    t = 1e10;
    n = vec3(0.0);
    for (int i = 0; i < 6; i++) {
        vec3 normal = faces[i].xyz;
        float distance = faces[i].w - dot(normal, r.origin);
        float direction = dot(normal, r.direction);
        if (abs(direction) < 1e-6) {
            if (distance < 0.0) return false;
        } else {
            float hitT = distance / direction;
            if (direction < 0.0 && hitT > entry) {
                entry = hitT;
                entryNormal = normal;
            }
            if (direction > 0.0 && hitT < exitT) {
                exitT = hitT;
                exitNormal = normal;
            }
        }
    }
    if (entry > exitT || exitT <= 0.001) return false;
    t = entry > 0.001 ? entry : exitT;
    n = normalize(entry > 0.001 ? entryNormal : exitNormal);
    return true;
}

bool planeWing(Ray r, float side, bool tail, out float t, out vec3 n) {
    vec3 mirror = vec3(side, 1.0, 1.0);
    Ray wing = Ray((r.origin - vec3(0.0, -0.05, 0.0)) * mirror, r.direction * mirror);
    bool h = tail
        ? planePrism(wing, 0.9, 0.035, vec2(1.68, 2.28), vec2(2.03, 2.24), t, n)
        : planePrism(wing, 1.8, 0.05, vec2(-0.42, 0.59), vec2(0.31, 0.61), t, n);
    n *= mirror;
    return h;
}

bool planeFin(Ray r, out float t, out vec3 n) {
    Ray fin = Ray(r.origin.yxz - vec3(0.22, 0.0, 0.0), r.direction.yxz);
    bool h = planePrism(fin, 0.63, 0.035, vec2(1.46, 2.31), vec2(2.08, 2.24), t, n);
    n = n.yxz;
    return h;
}

bool planeCanopy(Ray r, out float t, out vec3 n) {
    vec3 radii = vec3(0.26, 0.23, 0.62);
    vec3 direction = r.direction / radii;
    float directionLength = length(direction);
    Ray scaled = Ray((r.origin - vec3(0.0, 0.28, -0.54)) / radii, direction / directionLength);
    bool h = intersectSphere(scaled, vec3(0.0), 1.0, t, n);
    if (h) {
        t /= directionLength;
        n = normalize(n / radii);
    }
    return h;
}

void testHit(bool didHit, float t, vec3 n, vec3 color, bool glass, inout HitData best) {
    if (didHit && t < best.t) {
      best.hit = true;
      best.t = t;
      best.normal = n;
      best.color = color;
      best.isGlass = glass;
    }
}

HitData intersectPlane(Ray ray, vec3 pos, mat3 rot) {
    HitData best;
    best.hit = false;
    best.t = 1e10;
    best.point = vec3(0.0);
    best.normal = vec3(0.0, 1.0, 0.0);
    best.color = vec3(0.0);
    best.reflectivity = 0.0;
    best.specular = 0.9;
    best.isGlass = false;
    best.emission = vec3(0.0);

    mat3 inv = transpose(rot);
    Ray local = Ray(inv * (ray.origin - pos), inv * ray.direction);

    float t;
    vec3 n;
    bool h;

    if (!intersectSphere(local, vec3(0.0, 0.0, 0.3), 2.6, t, n)) {
        return best;
    }

    vec3 body  = vec3(0.7);
    vec3 glass = uFirstPerson ? vec3(0.96, 0.98, 1.0) : vec3(0.42, 0.64, 0.86);

    h = planeBody(local, vec3(0.0, 0.0, 0.2), 0.35, 1.2, t, n);
    testHit(h, t, n, body, false, best);

    h = planeNose(local, vec3(0.0, 0.0, -1.5), 0.35, 0.5, t, n);
    testHit(h, t, n, body, false, best);

    h = planeTail(local, t, n);
    testHit(h, t, n, body, false, best);

    for (int i = -1; i <= 1; i += 2) {
        h = planeWing(local, float(i), false, t, n);
        testHit(h, t, n, body, false, best);
        h = planeWing(local, float(i), true, t, n);
        testHit(h, t, n, body, false, best);
    }

    h = planeFin(local, t, n);
    testHit(h, t, n, body, false, best);

    h = planeCanopy(local, t, n);
    testHit(h, t, n, glass, true, best);

    if (best.hit) {
        vec3 localP = local.origin + local.direction * best.t;
        if (localP.z > exhaustZ - 0.001 && best.normal.z > 0.999) {
            best.color = vec3(0.035, 0.045, 0.055);
            best.specular = 0.15;
        } else if (!best.isGlass) {
            float scale = 1.0;
            best.color = triplanar(planeTex, localP, best.normal, scale);
            best.normal = bumpNormal(localP, best.normal, scale, 0.01);
            best.reflectivity = 0.5;
        }
    
        best.point = ray.origin + ray.direction * best.t;
        best.normal = normalize(rot * best.normal);
    }

    return best;
}

bool intersectPlaneShadow(Ray ray, vec3 pos, mat3 rot, float maxDist) {
    mat3 inv = transpose(rot);
    Ray local = Ray(inv * (ray.origin - pos), inv * ray.direction);

    float t;
    vec3 n;
    if (!intersectSphere(local, vec3(0.0, 0.0, 0.3), 2.6, t, n)) {
        return false;
    }

    if (planeBody(local, vec3(0.0, 0.0, 0.2), 0.35, 1.2, t, n) && t < maxDist) return true;
    if (planeNose(local, vec3(0.0, 0.0, -1.5), 0.35, 0.5, t, n) && t < maxDist) return true;
    if (planeTail(local, t, n) && t < maxDist) return true;
    for (int i = -1; i <= 1; i += 2) {
        if (planeWing(local, float(i), false, t, n) && t < maxDist) return true;
        if (planeWing(local, float(i), true, t, n) && t < maxDist) return true;
    }
    if (planeFin(local, t, n) && t < maxDist) return true;

    return false;
}`;
