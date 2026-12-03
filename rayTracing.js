const rayTracer = `#version 300 es
    precision highp float;
    precision highp int;
    uniform vec3 uSunDirection;
#ifdef PERFORMANCE_MODE
    const int MAX_BOUNCES = 8;
#else
    const int MAX_BOUNCES = 4;
#endif
    const float GLASS_IOR = 1.5;
    const float SCHLICK_THRESHOLD = 0.01;
    const float SHININESS = 64.0;

    struct Ray {
        vec3 origin;
        vec3 direction;
    };

    struct HitData {
        bool hit;
        float t;
        vec3 point;
        vec3 normal;
        vec3 color;
        float reflectivity;
        float specular;
        bool isGlass;
        vec3 emission;
    };

    float daylightAmount() {
        return smoothstep(-0.30, 0.32, uSunDirection.y);
    }

    vec3 horizonColor(float daylight) {
        return mix(vec3(0.035, 0.055, 0.11), vec3(0.85, 0.93, 1.0), daylight);
    }

    bool intersectBox(Ray ray, vec3 center, vec3 halfExtents, out float t, out vec3 normal) {
        vec3 t0s = (center - halfExtents - ray.origin) / ray.direction;
        vec3 t1s = (center + halfExtents - ray.origin) / ray.direction;
        vec3 tmin = min(t0s, t1s);
        vec3 tmax = max(t0s, t1s);
        float t0 = max(max(tmin.x, tmin.y), tmin.z);
        float t1 = min(min(tmax.x, tmax.y), tmax.z);
        if (t1 < 0.0 || t0 > t1) {
            return false;
        }

        t = t0 > 0.001 ? t0 : t1;
        if (t < 0.001) {
            return false;
        }

        vec3 local = (ray.origin + ray.direction * t - center) / halfExtents;
        vec3 a = abs(local);
        if (a.x > a.y && a.x > a.z) {
            normal = vec3(sign(local.x), 0.0, 0.0);
        } else if (a.y > a.z) {
            normal = vec3(0.0, sign(local.y), 0.0);
        } else {
            normal = vec3(0.0, 0.0, sign(local.z));
        }

        return true;
    }

    bool intersectSphere(Ray ray, vec3 center, float radius, out float t, out vec3 normal) {
        vec3 oc = ray.origin - center;
        float b = dot(oc, ray.direction);
        float d = b * b - dot(oc, oc) + radius * radius;
        if (d < 0.0) {
            return false;
        }

        t = -b - sqrt(d);
        if (t < 0.001) {
            t = -b + sqrt(d);
        }

        if (t < 0.001) {
            return false;
        }

        normal = (ray.origin + ray.direction * t - center) / radius;
        return true;
    }

    bool intersectCylinder(Ray ray, vec3 center, float radius, float halfHeight, out float t, out vec3 normal) {
        vec3 o = ray.origin - center;
        vec3 d = ray.direction;
        float best = 1e10;
        float a = dot(d.xz, d.xz);
        float b = dot(o.xz, d.xz);
        float c = dot(o.xz, o.xz) - radius * radius;
        float disc = b * b - a * c;
        if (a > 1e-6 && disc >= 0.0) {
            float s = sqrt(disc);
            for (int i = 0; i < 2; i++) {
                float ts = (-b + (i == 0 ? -s : s)) / a;
                float y = o.y + ts * d.y;
                if (ts > 0.001 && ts < best && abs(y) <= halfHeight) {
                    best = ts;
                    vec3 p = o + ts * d;
                    normal = normalize(vec3(p.x, 0.0, p.z));
                }
            }
        }

        if (abs(d.y) > 1e-6) {
            for (int i = 0; i < 2; i++) {
                float sgn = (i == 0) ? -1.0 : 1.0;
                float tc = (sgn * halfHeight - o.y) / d.y;
                vec2 p = o.xz + tc * d.xz;
                if (tc > 0.001 && tc < best && dot(p, p) <= radius * radius) {
                    best = tc;
                    normal = vec3(0.0, sgn, 0.0);
                }
            }
        }

        if (best > 1e9) {
            return false;
        }

        t = best;
        return true;
    }

    bool intersectCone(Ray ray, vec3 center, float radius, float halfHeight, out float t, out vec3 normal) {
        vec3 o = ray.origin - center;
        vec3 d = ray.direction;
        float best = 1e10;
        float k = radius / (2.0 * halfHeight);
        float k2 = k * k;
        float q = halfHeight - o.y;
        float a = dot(d.xz, d.xz) - k2 * d.y * d.y;
        float b = dot(o.xz, d.xz) + k2 * q * d.y;
        float c = dot(o.xz, o.xz) - k2 * q * q;
        float disc = b * b - a * c;
        if (abs(a) > 1e-6 && disc >= 0.0) {
            float s = sqrt(disc);
            for (int i = 0; i < 2; i++) {
                float ts = (-b + (i == 0 ? -s : s)) / a;
                float y = o.y + ts * d.y;
                if (ts > 0.001 && ts < best && y >= -halfHeight && y <= halfHeight) {
                    best = ts;
                    vec3 p = o + ts * d;
                    normal = normalize(vec3(p.x, k2 * (halfHeight - p.y), p.z));
                }
            }
        }

        if (abs(d.y) > 1e-6) {
            float tc = (-halfHeight - o.y) / d.y;
            vec2 p = o.xz + tc * d.xz;
            if (tc > 0.001 && tc < best && dot(p, p) <= radius * radius) {
                best = tc;
                normal = vec3(0.0, -1.0, 0.0);
            }
        }

        if (best > 1e9) {
            return false;
        }

        t = best;
        return true;
    }

    vec3 refraction(vec3 I, vec3 N, float eta) {
        float cosI = -dot(I, N);
        float k = 1.0 - eta * eta * (1.0 - cosI * cosI);
        if (k < 0.0) return vec3(0.0);
        float cosT = sqrt(k);
        return eta * I + (eta * cosI - cosT) * N;
    }

    float schlick(float cosine, float ref_idx) {
        float f0 = (1.0 - ref_idx) / (1.0 + ref_idx);
        f0 *= f0;
        return f0 + (1.0 - f0) * pow(1.0 - cosine, 5.0);
    }

    ${PLANE}
    ${SURFACE}
    ${CITY.shader}

    HitData traceScene(Ray ray) {
        HitData hit = intersectPlane(ray, planePos, planeRot);
        intersectCity(ray, hit);
        intersectSurface(ray, hit);
        return hit;
    }

    bool isShadowed(Ray ray, float maxDist) {
        if (intersectPlaneShadow(ray, planePos, planeRot, maxDist)) return true;
        if (intersectCityShadow(ray, maxDist)) return true;
        return false;
    }

    vec3 skyColor(vec3 dir) {
        float t = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
        float daylight = daylightAmount();
        vec3 horizon = horizonColor(daylight);
        vec3 zenith = mix(vec3(0.005, 0.01, 0.035), vec3(0.25, 0.55, 0.95), daylight);
        vec3 sky = mix(horizon, zenith, pow(t, 0.7));
        vec3 sunDir = uSunDirection;
        float s = max(dot(dir, sunDir), 0.0);
        vec3 sunColor = vec3(1.0, 0.92, 0.75);
        float disc = smoothstep(0.998, 0.999, s);
        float glow = pow(s, 64.0) * 0.5 + pow(s, 8.0) * 0.15;
        sky += sunColor * (glow + disc * 4.0) * smoothstep(-0.04, 0.04, sunDir.y);
        float twilight = 1.0 - smoothstep(0.0, 0.44, abs(sunDir.y));
        sky += vec3(0.38, 0.13, 0.045) * twilight * pow(s, 6.0)
            * (1.0 - smoothstep(0.0, 0.4, abs(dir.y)));

        if (dir.y > -0.02) {
            vec2 hd = normalize(dir.xz + vec2(1e-5));
            float farPeak = 0.03 + 0.07 * surfaceNoise(hd * 3.5) + 0.03 * surfaceNoise(hd * 8.0);
            float nearPeak = 0.015 + 0.035 * surfaceNoise(hd * 5.0 + 9.0) + 0.015 * surfaceNoise(hd * 12.0);
            float farMask = 1.0 - smoothstep(farPeak - 0.004, farPeak + 0.004, dir.y);
            float nearMask = 1.0 - smoothstep(nearPeak - 0.003, nearPeak + 0.003, dir.y);

            float sunLit = 0.5 + 0.5 * dot(vec3(hd.x, 0.2, hd.y), sunDir);
            vec3 farColor = mix(vec3(0.54, 0.65, 0.77), horizon, 1.0 - smoothstep(0.0, farPeak, dir.y) * 0.65);
            farColor *= 0.88 + 0.16 * sunLit;
            vec3 nearColor = mix(vec3(0.36, 0.46, 0.45), horizon, 1.0 - smoothstep(0.0, nearPeak, dir.y) * 0.55);
            nearColor *= 0.85 + 0.2 * sunLit;

            float hillLight = mix(0.18, 1.0, daylight);
            sky = mix(sky, farColor * hillLight, farMask);
            sky = mix(sky, nearColor * hillLight, nearMask);
        }

        float moon = max(dot(dir, -sunDir), 0.0);
        float moonDisc = smoothstep(0.99935, 0.99955, moon);
        sky += vec3(0.65, 0.79, 1.0) * (0.06 * pow(moon, 120.0) + moonDisc)
            * smoothstep(-0.01, 0.07, -sunDir.y) * smoothstep(0.0, 0.025, dir.y);
        return sky;
    }

    vec3 trace(Ray ray) {
        vec3 color = vec3(0.0);
        vec3 attenuation = vec3(1.0);
        Ray pendingRays[MAX_BOUNCES];
        vec3 pendingWeights[MAX_BOUNCES];
        int pendingDepths[MAX_BOUNCES];
        int pending = 0;
        int depth = 0;
#ifndef PERFORMANCE_MODE
        int primaryDepth = uFirstPerson ? 2 : 1;
#endif
        float firstHitDist = -1.0;
        float daylight = daylightAmount();
        bool sunAboveHorizon = uSunDirection.y >= 0.0;
        vec3 lightDirection = sunAboveHorizon ? uSunDirection : -uSunDirection;
        vec3 lightColor = sunAboveHorizon ? vec3(1.0, 0.95, 0.85) : vec3(0.46, 0.62, 1.0);
        float lightStrength = smoothstep(0.0, 0.32, lightDirection.y)
            * (sunAboveHorizon ? 0.85 : 0.14);

#ifdef PERFORMANCE_MODE
        for (int step = 0; step < 16; step++) {
#else
        for (int step = 0; step < 8; step++) {
#endif
            if (depth >= MAX_BOUNCES || max(attenuation.r, max(attenuation.g, attenuation.b)) < 0.01) {
                if (pending == 0) break;
                pending--;
                ray = pendingRays[pending];
                attenuation = pendingWeights[pending];
                depth = pendingDepths[pending];
            }
            HitData hit = traceScene(ray);
            depth++;
            if (!hit.hit) {
                color += attenuation * skyColor(ray.direction);
                depth = MAX_BOUNCES;
                continue;
            }
            if (firstHitDist < 0.0) {
                firstHitDist = hit.t;
            }

            if (hit.isGlass) {
                vec3 N = hit.normal;
                float glassIor = uFirstPerson ? 1.08 : GLASS_IOR;
                float n1 = 1.0, n2 = glassIor;
                if (dot(ray.direction, N) > 0.0) {
                    N = -N;
                    n1 = glassIor; n2 = 1.0;
                }

                float eta = n1 / n2;
                float cosI = -dot(ray.direction, N);
                float sin2T = eta * eta * (1.0 - cosI * cosI);
                bool total_internal_reflection = sin2T > 1.0;
                float schlick_value = 1.0;
                if (!total_internal_reflection) {
                    float cosT = sqrt(1.0 - sin2T);
                    float c = (n1 > n2) ? cosT : cosI;
                    schlick_value = schlick(c, n2 / n1);
                    if (uFirstPerson) schlick_value *= 0.15;
                }

                vec3 direction;
                if (total_internal_reflection) {
                    direction = reflect(ray.direction, N);
                } else {
                    if (schlick_value > SCHLICK_THRESHOLD && pending < MAX_BOUNCES && depth < MAX_BOUNCES) {
                        vec3 reflected = reflect(ray.direction, N);
                        pendingRays[pending] = Ray(hit.point + reflected * 0.001, reflected);
                        pendingWeights[pending] = attenuation * schlick_value;
                        pendingDepths[pending] = depth;
                        pending++;
                    }
                    attenuation *= 1.0 - schlick_value;
                    direction = refraction(ray.direction, N, eta);
                }

                ray = Ray(hit.point + direction * 0.001, direction);
                attenuation *= hit.color;
                continue;
            }

            vec3 shading = hit.color * mix(0.075, 0.22, daylight);
            float diffuse = dot(hit.normal, lightDirection);
#ifdef PERFORMANCE_MODE
            if (diffuse > 0.0 && lightStrength > 0.0) {
                Ray shadow = Ray(hit.point + hit.normal * 0.001, lightDirection);
                if (!isShadowed(shadow, 1e20)) {
                    vec3 reflectedLight = reflect(-lightDirection, hit.normal);
                    float specular = pow(max(dot(reflectedLight, -ray.direction), 0.0), SHININESS);
                    shading += lightColor * lightStrength
                        * (hit.color * diffuse + hit.specular * specular);
                }
            }
            color += attenuation * (shading * (1.0 - hit.reflectivity) + hit.emission);
            if (hit.reflectivity == 0.0) {
                depth = MAX_BOUNCES;
                continue;
            }

            attenuation *= hit.reflectivity * hit.color;
            ray = Ray(hit.point + hit.normal * 0.001, reflect(ray.direction, hit.normal));
#else
            if (diffuse > 0.0 && lightStrength > 0.0) {
                bool shadowed = false;
                if (depth <= primaryDepth && hit.t < 550.0) {
                    Ray shadow = Ray(hit.point + hit.normal * 0.001, lightDirection);
                    shadowed = isShadowed(shadow, 1e20);
                }
                if (!shadowed) {
                    vec3 reflectedLight = reflect(-lightDirection, hit.normal);
                    float specular = pow(max(dot(reflectedLight, -ray.direction), 0.0), SHININESS);
                    shading += lightColor * lightStrength
                        * (hit.color * diffuse + hit.specular * specular);
                }
            }
            bool canReflect = hit.reflectivity > 0.0 && depth <= primaryDepth && hit.t < 350.0;
            float refl = canReflect ? hit.reflectivity : 0.0;
            color += attenuation * (shading * (1.0 - refl) + hit.emission);
            if (!canReflect) {
                depth = MAX_BOUNCES;
                continue;
            }

            attenuation *= refl * hit.color;
            ray = Ray(hit.point + hit.normal * 0.001, reflect(ray.direction, hit.normal));
#endif
        }

        if (firstHitDist > 0.0) {
            float fog = 1.0 - exp(-firstHitDist * 0.0018);
            color = mix(color, horizonColor(daylight), clamp(fog, 0.0, 0.96));
        }

        return color;
    }`;
