#include <metal_stdlib>
using namespace metal;

struct SurfaceVertex {
    float4 position;
    float4 normal;
};

struct ColorUniforms {
    float4 red;
    float4 green;
    float4 blue;
    float3x3 sourceToSRGB;
    float4 transfer;
};

struct FrameUniforms {
    float4x4 viewProjection;
    float4 cameraPosition;
    float3x3 displayToImage;
    ColorUniforms color;
    float4 lightPosition;
    float4 lightColorIntensity;
    float4 options;
    float4x4 worldToCamera;
    float4 look; // TypeGPU enabled, reserved
};

// Six SIMD4 values, 96 bytes, matching Swift LightUniforms.
struct LightUniforms {
    float4 position;       // xyz, kind point=0 / spot=1 / area=2
    float4 colorIntensity;
    float4 direction;      // xyz local -Z, cone half-angle radians
    float4 right;          // xyz local +X, full area width
    float4 up;             // xyz local +Y, full area height
    float4 options;        // softness
};

struct PreprocessUniforms {
    float3x3 modelToImage;
    float2 imageSize;
    float2 padding;
    float4 contentRect;
    ColorUniforms color;
};

constexpr sampler linearClamp(coord::normalized, address::clamp_to_edge, filter::linear);

float3 decodeSRGB(float3 encoded) {
    return select(encoded / 12.92f, pow((encoded + 0.055f) / 1.055f, float3(2.4f)), encoded > 0.04045f);
}

float3 encodeSRGB(float3 linear) {
    linear = saturate(linear);
    return select(12.92f * linear, 1.055f * pow(linear, float3(1.0f / 2.4f)) - 0.055f,
                  linear > 0.0031308f);
}

float3 cameraLinear(texture2d<float> yTexture, texture2d<float> cbcrTexture,
                    float2 imageUV, constant ColorUniforms &color) {
    if (color.transfer.w > 0.5f) {
        // BGRA texture format exposes correctly ordered RGB encoded sRGB values.
        return decodeSRGB(yTexture.sample(linearClamp, imageUV).rgb);
    }
    float y = yTexture.sample(linearClamp, imageUV).r;
    float2 cbcr = cbcrTexture.sample(linearClamp, imageUV).rg;
    float4 sample = float4(y, cbcr, 1);
    float3 encoded = saturate(float3(dot(color.red, sample), dot(color.green, sample), dot(color.blue, sample)));
    float3 linear;
    if (color.transfer.x > 1.5f) {
        linear = encoded;
    } else if (color.transfer.x > 0.5f) {
        linear = select(encoded / 4.5f, pow((encoded + 0.099f) / 1.099f, float3(1.0f / 0.45f)),
                        encoded >= 0.081f);
    } else {
        linear = decodeSRGB(encoded);
    }
    return saturate(color.sourceToSRGB * linear);
}

kernel void relightPrepareCamera(texture2d<float> yTexture [[texture(0)]],
                                 texture2d<float> cbcrTexture [[texture(1)]],
                                 texture2d<float, access::write> output [[texture(2)]],
                                 constant PreprocessUniforms &uniforms [[buffer(0)]],
                                 uint2 gid [[thread_position_in_grid]]) {
    if (gid.x >= output.get_width() || gid.y >= output.get_height()) return;
    float2 modelUV = (float2(gid) + 0.5f) / float2(output.get_width(), output.get_height());
    float3 sourcePixel = uniforms.modelToImage * float3(float2(gid), 1);
    float2 imageUV = (sourcePixel.xy + 0.5f) / uniforms.imageSize;
    if (any(modelUV < uniforms.contentRect.xy) || any(modelUV >= uniforms.contentRect.zw) ||
        any(imageUV < 0) || any(imageUV >= 1)) {
        // Letterbox pixels normalize to approximately zero inside the model graph.
        output.write(float4(0.485f, 0.456f, 0.406f, 1), gid);
        return;
    }
    float3 rgb = encodeSRGB(cameraLinear(yTexture, cbcrTexture, imageUV, uniforms.color));
    // BGRA8Unorm stores 0...255 bytes. No mean/std, division by 255, or mirror here.
    output.write(float4(rgb, 1), gid);
}

struct SurfaceVaryings {
    float4 position [[position]];
    float3 worldPosition;
    float3 worldNormal;
};

vertex SurfaceVaryings relightSurfaceVertex(uint vertexID [[vertex_id]],
                                            const device SurfaceVertex *vertices [[buffer(0)]],
                                            constant FrameUniforms &uniforms [[buffer(1)]]) {
    SurfaceVertex input = vertices[vertexID];
    SurfaceVaryings result;
    result.position = uniforms.viewProjection * float4(input.position.xyz, 1);
    result.worldPosition = input.position.xyz;
    result.worldNormal = input.normal.xyz;
    return result;
}

struct GBufferOutput {
    float4 position [[color(0)]];
    float4 normal [[color(1)]];
};

fragment GBufferOutput relightSurfaceFragment(SurfaceVaryings input [[stage_in]]) {
    GBufferOutput result;
    result.position = float4(input.worldPosition, 1);
    result.normal = float4(normalize(input.worldNormal), 1);
    return result;
}

kernel void relightCountCoverage(texture2d<float, access::read> positions [[texture(0)]],
                                 device atomic_uint *count [[buffer(0)]],
                                 constant uint &enabled [[buffer(1)]],
                                 uint2 gid [[thread_position_in_grid]],
                                 uint lid [[thread_index_in_threadgroup]]) {
    threadgroup atomic_uint localCount;
    if (lid == 0) atomic_store_explicit(&localCount, 0u, memory_order_relaxed);
    threadgroup_barrier(mem_flags::mem_threadgroup);
    if (enabled != 0 && gid.x < positions.get_width() && gid.y < positions.get_height()) {
        float2 uv = (float2(gid) + 0.5f) / float2(positions.get_width(), positions.get_height());
        if (all(uv >= 0.2f) && all(uv < 0.8f) && positions.read(gid).w > 0.5f)
            atomic_fetch_add_explicit(&localCount, 1u, memory_order_relaxed);
    }
    threadgroup_barrier(mem_flags::mem_threadgroup);
    if (lid == 0) {
        uint covered = atomic_load_explicit(&localCount, memory_order_relaxed);
        if (covered > 0) atomic_fetch_add_explicit(count, covered, memory_order_relaxed);
    }
}

struct FullscreenVaryings {
    float4 position [[position]];
    float2 uv;
};

vertex FullscreenVaryings relightFullscreenVertex(uint vertexID [[vertex_id]]) {
    float2 uv = float2((vertexID << 1) & 2, vertexID & 2);
    return {float4(uv * float2(2, -2) + float2(-1, 1), 0, 1), uv};
}

float3 pointContribution(float3 source, float3 position, float3 normal,
                         float3 color, float intensity, float softness) {
    float3 toLight = source - position;
    float distanceSquared = max(dot(toLight, toLight), 0.0001f);
    float3 direction = toLight * rsqrt(distanceSquared);
    float wrap = 0.05f + 0.4f * saturate(softness);
    float wrapped = saturate((dot(normal, direction) + wrap) / (1.0f + wrap));
    float falloff = 1.0f / (1.0f + distanceSquared / (0.85f * 0.85f));
    return color * (wrapped * wrapped * falloff * intensity);
}

float3 lampContribution(constant LightUniforms &light, float3 position, float3 normal) {
    float intensity = max(0.0f, light.colorIntensity.w);
    if (intensity <= 0.0f) return float3(0);
    float softness = saturate(light.options.x);
    int kind = int(light.position.w + 0.5f);
    if (kind == 2) {
        // A finite rectangle is integrated at nine symmetric deterministic samples.
        // This is soft source shading, not an occlusion or cast-shadow approximation.
        float3 accumulated = float3(0);
        for (int y = -1; y <= 1; ++y) {
            for (int x = -1; x <= 1; ++x) {
                float3 source = light.position.xyz + light.right.xyz * (float(x) * light.right.w / 3.0f)
                               + light.up.xyz * (float(y) * light.up.w / 3.0f);
                float3 sourceToSurface = position - source;
                float sourceDistance = max(length(sourceToSurface), 0.0001f);
                float facing = max(0.0f, dot(light.direction.xyz, sourceToSurface / sourceDistance));
                float emission = pow(facing, 1.0f / (1.0f + 3.0f * softness));
                accumulated += pointContribution(source, position, normal, light.colorIntensity.rgb,
                                                  intensity * emission / 9.0f, softness);
            }
        }
        return accumulated;
    }
    float cone = 1.0f;
    if (kind == 1) {
        float3 toSurface = position - light.position.xyz;
        float directionCosine = dot(light.direction.xyz, toSurface / max(length(toSurface), 0.0001f));
        float halfAngle = clamp(light.direction.w, 0.0436332f, 1.0471976f); // full cone 5..120 degrees
        float outer = cos(halfAngle);
        float inner = cos(halfAngle * (1.0f - 0.75f * softness));
        cone = smoothstep(outer, max(outer + 0.00001f, inner), directionCosine);
    }
    // Point lights retain the original 0.25 wrapped-diffuse baseline. Softness
    // belongs to shaped sources and must not silently change point-light falloff.
    return pointContribution(light.position.xyz, position, normal, light.colorIntensity.rgb,
                             intensity * cone, kind == 0 ? 0.5f : softness);
}

// TypeGPU demo shaders.ts: gentlerDelta/surfaceSlope (185–199), surfaceKernel
// (201–243), shadowFactor (283–309), Blinn/Fresnel (453–466), tonemap (380–395).
// Here all positions/biases/ranges are world metres in AR; image mode keeps its
// existing relative preview units. No normalized depth is substituted into AR.
float viewDepth(float3 position, constant FrameUniforms &u) {
    return -(u.worldToCamera * float4(position, 1)).z;
}

bool surfaceAt(texture2d<float, access::read> positions, int2 pixel, thread float3 &p) {
    int2 size = int2(positions.get_width(), positions.get_height());
    if (any(pixel < 0) || any(pixel >= size)) return false;
    float4 sample = positions.read(uint2(pixel));
    p = sample.xyz;
    return sample.w > 0.5f && all(isfinite(p));
}

float3 gentlerTangent(float3 backward, float3 forward) {
    float back = length(backward), front = length(forward);
    return (backward * front + forward * back) / max(back + front, 1e-7f);
}

float3 lookNormal(texture2d<float, access::read> positions, int2 pixel,
                  float3 center, float3 fallback, constant FrameUniforms &u) {
    float3 left, right, up, down;
    // Multi-pixel derivatives avoid amplifying individual mesh/half-float texels.
    if (!surfaceAt(positions, pixel + int2(-7, 0), left) ||
        !surfaceAt(positions, pixel + int2(7, 0), right) ||
        !surfaceAt(positions, pixel + int2(0, -7), up) ||
        !surfaceAt(positions, pixel + int2(0, 7), down)) return fallback;
    float depth = viewDepth(center, u);
    float limit = max(0.08f, depth * 0.04f);
    if (abs(viewDepth(left, u) - depth) > limit || abs(viewDepth(right, u) - depth) > limit ||
        abs(viewDepth(up, u) - depth) > limit || abs(viewDepth(down, u) - depth) > limit) return fallback;
    float3 dx = gentlerTangent(center - left, right - center);
    float3 dy = gentlerTangent(center - up, down - center);
    float3 crossNormal = cross(dx, dy);
    if (dot(crossNormal, crossNormal) < 1e-12f) return fallback;
    float3 n = normalize(crossNormal);
    float3 view = normalize(u.cameraPosition.xyz - center);
    if (dot(n, view) < 0) n = -n;
    // Shrink sub-noise slope energy then compress steep relief, as in the demo.
    float3 facing = normalize(transpose(float3x3(u.worldToCamera[0].xyz,
        u.worldToCamera[1].xyz, u.worldToCamera[2].xyz)) * float3(0, 0, 1));
    float front = max(dot(n, facing), 0.15f);
    float3 slope = n / front - facing;
    float steepness = max(length(slope), 1e-7f);
    float noise = 0.02f;
    float shrunk = sqrt(max(0.0f, steepness * steepness - noise * noise));
    float compressed = 2.0f * tanh(shrunk / 2.0f);
    slope *= compressed / steepness;
    slope *= 0.85f / (1.0f + length(slope) * 0.55f);
    return normalize(facing + slope);
}

float contactVisibility(texture2d<float, access::read> positions, int2 pixel,
                        float3 center, float3 normal) {
    float occlusion = 0;
    // 16 fixed taps; missing/outside geometry contributes no occlusion, never
    // clamped edge geometry. Signed normal separation keeps flat planes clear.
    for (int ring = 0; ring < 2; ++ring) {
        int radius = ring == 0 ? 3 : 9;
        for (int y = -1; y <= 1; ++y) for (int x = -1; x <= 1; ++x) {
            if (x == 0 && y == 0) continue;
            float3 neighbor;
            if (!surfaceAt(positions, pixel + int2(x, y) * radius, neighbor)) continue;
            float3 delta = neighbor - center;
            float separation = dot(delta, normal);
            float contact = 1.0f - saturate(length(delta) / 0.25f);
            occlusion += saturate((separation - 0.012f) / 0.07f) * contact;
        }
    }
    return 1.0f - saturate(occlusion / 16.0f);
}

float projectedShadow(texture2d<float, access::read> positions, float3 position,
                       float3 normal, float3 source, float softness, uint steps,
                       float jitter, constant FrameUniforms &u) {
    float3 ray = source - position;
    float distanceToLight = length(ray);
    if (distanceToLight < 0.025f) return 1;
    ray /= distanceToLight;
    // Finite screen-space trace. Off-screen/unseen geometry remains unknown/lit.
    float reach = min(distanceToLight, 1.8f);
    float blocked = 0;
    float bias = 0.012f + (1.0f - abs(dot(normal, ray))) * 0.014f;
    float3 origin = position + normal * 0.008f;
    for (uint step = 0; step < steps; ++step) {
        float travel = (float(step) + 0.6f + 0.4f * jitter) / float(steps) * reach;
        if (travel >= distanceToLight - 0.012f) break;
        float3 probe = origin + ray * travel;
        float4 clip = u.viewProjection * float4(probe, 1);
        if (clip.w <= 0 || clip.z < 0 || clip.z > clip.w) continue;
        float2 uv = clip.xy / clip.w * float2(0.5f, -0.5f) + 0.5f;
        if (any(uv < 0) || any(uv >= 1)) continue;
        float3 sample;
        if (!surfaceAt(positions, int2(uv * float2(positions.get_width(), positions.get_height())), sample)) continue;
        float difference = viewDepth(probe, u) - viewDepth(sample, u);
        // Reject unrelated foreground layers, self intersections and geometry
        // beyond either end of the receiver-light segment.
        float alongRay = dot(sample - origin, ray);
        float thickness = 0.12f + 0.12f * travel;
        if (difference > bias && difference < thickness && alongRay > bias &&
            alongRay < distanceToLight - bias) {
            blocked += saturate((difference - bias) / (0.035f + softness * 0.07f));
        }
    }
    return 1.0f - saturate(blocked / float(steps) * 2.5f);
}

void lookPoint(float3 source, float3 tint, float intensity, float softness,
               float3 position, float3 normal, float3 view, float shadow,
               thread float3 &diffuse, thread float3 &specular) {
    float3 delta = source - position;
    float distanceSquared = max(dot(delta, delta), 0.0001f);
    float3 direction = delta * rsqrt(distanceSquared);
    float wrap = 0.05f + 0.4f * softness;
    float lambert = saturate((dot(normal, direction) + wrap) / (1.0f + wrap));
    float falloff = 1.0f / (1.0f + distanceSquared / (0.85f * 0.85f));
    float3 halfVector = direction + view;
    float lobe = dot(halfVector, halfVector) > 1e-8f
        ? pow(saturate(dot(normal, normalize(halfVector))), 36.0f) : 0;
    float fresnel = 0.06f + 0.94f * pow(1.0f - saturate(dot(normal, view)), 5.0f);
    diffuse += tint * (lambert * lambert * falloff * intensity * shadow);
    specular += tint * (lobe * fresnel * falloff * intensity * shadow);
}

struct LookLighting {
    float4 surface; // enhanced normal and contact visibility
    float3 diffuse;
    float3 specular;
};

LookLighting shadeLookPixel(texture2d<float, access::read> positions, int2 pixel,
                            float3 position, float3 baseNormal, constant FrameUniforms &u,
                            constant LightUniforms *lights) {
    float3 normal = lookNormal(positions, pixel, position, baseNormal, u);
    // AO uses the original geometric normal so enhanced relief cannot shadow a plane.
    float ao = contactVisibility(positions, pixel, position, baseNormal);
    float3 diffuse = 0, specular = 0;
    uint count = min(8u, uint(max(0.0f, u.options.z)));
    float jitter = fract(52.9829189f * fract(dot(float2(pixel / 2), float2(0.06711056f, 0.00583715f))));
    float3 view = normalize(u.cameraPosition.xyz - position);
    for (uint index = 0; index < count; ++index) {
        constant LightUniforms &light = lights[index];
        int kind = int(light.position.w + 0.5f);
        uint samples = kind == 2 ? 9u : 1u;
        // Bound shadow reads across all lights. Area sources
        // retain the classic 3x3 symmetric source integration and independent visibility.
        uint steps = max(4u, 32u / max(1u, count * samples));
        float softness = kind == 0 ? 0.5f : saturate(light.options.x);
        for (uint sample = 0; sample < samples; ++sample) {
            float2 offset = float2(float(sample % 3) - 1.0f, float(sample / 3) - 1.0f);
            float3 source = light.position.xyz;
            if (kind == 2) source += (offset.x * light.right.xyz * light.right.w + offset.y * light.up.xyz * light.up.w) / 3.0f;
            float intensity = max(0.0f, light.colorIntensity.w) / float(samples);
            float3 toSurface = position - source;
            float directionCosine = dot(light.direction.xyz, toSurface / max(length(toSurface), 1e-4f));
            if (kind == 2) intensity *= pow(max(0.0f, directionCosine), 1.0f / (1.0f + 3.0f * softness));
            if (kind == 1) {
                float halfAngle = clamp(light.direction.w, 0.0436332f, 1.0471976f);
                float outer = cos(halfAngle);
                intensity *= smoothstep(outer, max(outer + 1e-5f, cos(halfAngle * (1.0f - 0.75f * softness))), directionCosine);
            }
            if (intensity <= 0) continue;
            float visibility = mix(1.0f, projectedShadow(positions, position, baseNormal, source, softness, steps, jitter, u), 0.7f);
            lookPoint(source, light.colorIntensity.rgb, intensity, softness, position, normal, view,
                      visibility, diffuse, specular);
        }
    }
    return {float4(normal, ao), diffuse, specular};
}

kernel void relightTypeGPULook(texture2d<float, access::read> positions [[texture(0)]],
                               texture2d<float, access::read> normals [[texture(1)]],
                               texture2d<float, access::write> surfaceOut [[texture(2)]],
                               texture2d<float, access::write> diffuseOut [[texture(3)]],
                               texture2d<float, access::write> specularOut [[texture(4)]],
                               constant FrameUniforms &u [[buffer(0)]],
                               constant LightUniforms *lights [[buffer(1)]],
                               uint2 gid [[thread_position_in_grid]]) {
    if (gid.x >= surfaceOut.get_width() || gid.y >= surfaceOut.get_height()) return;
    int2 pixel = min(int2(gid * 2 + 1), int2(positions.get_width() - 1, positions.get_height() - 1));
    float3 position;
    if (!surfaceAt(positions, pixel, position)) {
        surfaceOut.write(float4(0), gid); diffuseOut.write(float4(0), gid); specularOut.write(float4(0), gid);
        return;
    }
    float3 baseNormal = normalize(normals.read(uint2(pixel)).xyz);
    LookLighting look = shadeLookPixel(positions, pixel, position, baseNormal, u, lights);
    surfaceOut.write(look.surface, gid);
    diffuseOut.write(float4(look.diffuse, viewDepth(position, u)), gid);
    specularOut.write(float4(look.specular, 1), gid);
}

float3 typeGPUTonemap(float3 color) {
    const float whiteSquared = 2.6f * 2.6f;
    float luminance = max(dot(color, float3(0.2126f, 0.7152f, 0.0722f)), 0.0001f);
    float mapped = luminance * (luminance / whiteSquared + 1.0f) / (luminance + 1.0f);
    float3 perChannel = color * (color / whiteSquared + 1.0f) / (color + 1.0f);
    return saturate(mix(color * (mapped / luminance), perChannel, pow(saturate(mapped), 2.0f)));
}

// A half-resolution texel represents the odd full-resolution pixel of its 2x2 block.
// A zero stored depth is the compute pass's explicit hole marker.
bool matchesLookDepth(float sampleDepth, float receiverDepth) {
    return sampleDepth > 0 && abs(sampleDepth - receiverDepth) < max(0.025f, sampleDepth * 0.015f);
}

// The compute pass samples full-resolution texels (2i+1, 2j+1), clamping
// the final representative when the drawable has an odd dimension.
bool sampleReceiverLighting(uint2 pixel, uint2 size, float depth,
                            texture2d<float, access::read> surfaces, texture2d<float, access::read> diffuse,
                            texture2d<float, access::read> specular, thread LookLighting &look) {
    int2 home = int2(pixel / 2);
    bool2 between = ((pixel & 1u) == 0u) & (pixel > 0u) & (pixel + 1u < size);
    float total = 0;
    look = {float4(0), float3(0), float3(0)};
    // Each in-between pixel is exactly halfway between its representatives.
    // Renormalize bilinear weights after excluding taps on other depth layers.
    for (int dy = 0; dy <= int(between.y); ++dy) {
        for (int dx = 0; dx <= int(between.x); ++dx) {
            uint2 tap = uint2(home - int2(dx, dy));
            float4 light = diffuse.read(tap);
            if (!matchesLookDepth(light.w, depth)) continue;
            look.surface += surfaces.read(tap);
            look.diffuse += light.rgb;
            look.specular += specular.read(tap).rgb;
            total += 1;
        }
    }
    if (total == 0) return false;
    look.surface /= total;
    look.diffuse /= total;
    look.specular /= total;
    return true;
}

// Reprojection leaves a strip of uncovered pixels between foreground and background
// meshes. Resolve only its lighting; the camera colour and the geometry mask stay sharp.
float resolveGapLighting(uint2 pixel, float3 camera, texture2d<float> yTexture,
                         texture2d<float> cbcrTexture, texture2d<float, access::read> positions,
                         texture2d<float, access::read> surfaces, texture2d<float, access::read> diffuse,
                         texture2d<float, access::read> specular, constant FrameUniforms &u,
                         thread LookLighting &look) {
    int2 size = int2(positions.get_width(), positions.get_height());
    int2 halfSize = int2(diffuse.get_width(), diffuse.get_height());
    int spacing = clamp(int(round(float(max(size.x, size.y)) / 480.0f)), 1, 4);
    float radius = 7.0f * float(spacing);
    float nearest[4] = {radius, radius, radius, radius};
    int2 donors[4];
    float weightSum = 0;
    look = {float4(0), float3(0), float3(0)};
    float3 guide = sqrt(camera);
    // Sample a fixed lattice so adjacent hole pixels interpolate the same receivers.
    int2 center = (int2(pixel / 2) + spacing / 2) / spacing;
    for (int y = -3; y <= 3; ++y) {
        for (int x = -3; x <= 3; ++x) {
            int2 tap = (center + int2(x, y)) * spacing;
            if (any(tap < 0) || any(tap >= halfSize)) continue;
            int2 receiver = min(tap * 2 + 1, size - 1);
            float distanceToTap = length(float2(receiver - int2(pixel)));
            if (distanceToTap >= radius || positions.read(uint2(receiver)).w <= 0.5f) continue;

            int quadrant = int(receiver.x >= int(pixel.x)) + 2 * int(receiver.y >= int(pixel.y));
            if (distanceToTap < nearest[quadrant]) {
                donors[quadrant] = tap;
                nearest[quadrant] = distanceToTap;
            }
        }
    }
    float closest = radius;
    for (int q = 0; q < 4; ++q) {
        float distanceToTap = nearest[q];
        if (distanceToTap >= radius) continue;
        uint2 tap = uint2(donors[q]);
        int2 receiver = min(int2(tap) * 2 + 1, size - 1);
        float2 uv = (float2(receiver) + 0.5f) / float2(size);
        float2 imageUV = (u.displayToImage * float3(uv, 1)).xy;
        float3 difference = guide - sqrt(cameraLinear(yTexture, cbcrTexture, imageUV, u.color));
        float similarity = 1.0f / (1.0f + 64.0f * dot(difference, difference));
        float radial = 1.0f - distanceToTap / radius;
        float weight = radial * radial * similarity * similarity / max(1.0f, distanceToTap * distanceToTap);
        look.surface.w += weight * surfaces.read(tap).w;
        look.diffuse += weight * diffuse.read(tap).rgb;
        look.specular += weight * specular.read(tap).rgb;
        weightSum += weight;
        closest = min(closest, distanceToTap);
    }
    if (weightSum <= 0) return 0;
    look.surface.w /= weightSum;
    look.diffuse /= weightSum;
    look.specular /= weightSum;
    return 1.0f - smoothstep(0.5f * radius, radius, closest);
}

fragment float4 relightCompositeFragment(FullscreenVaryings input [[stage_in]],
                                         constant FrameUniforms &uniforms [[buffer(0)]],
                                         constant LightUniforms *lights [[buffer(1)]],
                                         texture2d<float> yTexture [[texture(0)]],
                                         texture2d<float> cbcrTexture [[texture(1)]],
                                         texture2d<float, access::read> positions [[texture(2)]],
                                         texture2d<float, access::read> normals [[texture(3)]],
                                         texture2d<float, access::read> lookSurface [[texture(4)]],
                                         texture2d<float, access::read> lookDiffuse [[texture(5)]],
                                         texture2d<float, access::read> lookSpecular [[texture(6)]]) {
    float2 cameraUV = (uniforms.displayToImage * float3(input.uv, 1)).xy;
    // Image previews are aspect fitted. Their letterbox is not stretched edge texels.
    if (uniforms.options.w > 0.5f && (any(cameraUV < 0.0f) || any(cameraUV >= 1.0f)))
        return float4(0, 0, 0, 1);
    float3 baseline = cameraLinear(yTexture, cbcrTexture, cameraUV, uniforms.color);
    int mode = int(uniforms.options.y);
    uint2 pixel = min(uint2(input.position.xy), uint2(positions.get_width() - 1, positions.get_height() - 1));
    float4 surface = positions.read(pixel);
    float freshness = uniforms.options.x;
    bool valid = surface.w > 0.5f && freshness > 0;
    if (mode == 0) return float4(encodeSRGB(baseline), 1);
    if (mode == 2) {
        if (!valid) return float4(0, 0, 0, 1);
        float meters = uniforms.options.w > 0.5f ? -surface.z : distance(surface.xyz, uniforms.cameraPosition.xyz);
        float depth = uniforms.options.w > 0.5f ? saturate(meters - 0.5f) : saturate((meters - 0.25f) / 4.75f);
        float3 ramp = mix(float3(0.95f, 0.55f, 0.15f), float3(0.05f, 0.2f, 0.7f), depth);
        return float4(ramp * freshness, 1);
    }
    float3 normal = valid ? normalize(normals.read(pixel).xyz) : float3(0, 0, 1);
    uint lightCount = min(8u, uint(max(0.0f, uniforms.options.z)));
    if (uniforms.look.x > 0.5f && freshness > 0 && ((valid && mode == 3) || (mode == 1 && lightCount > 0))) {
        LookLighting look;
        if (!valid) {
            float coverage = resolveGapLighting(pixel, baseline, yTexture, cbcrTexture, positions, lookSurface,
                                               lookDiffuse, lookSpecular, uniforms, look);
            if (coverage <= 0) return float4(encodeSRGB(baseline), 1);
            freshness *= coverage;
        } else {
            bool cached = sampleReceiverLighting(pixel, uint2(positions.get_width(), positions.get_height()),
                                                 viewDepth(surface.xyz, uniforms), lookSurface, lookDiffuse,
                                                 lookSpecular, look);
            if (mode == 3) {
                normal = cached && dot(look.surface.xyz, look.surface.xyz) > 1e-6f
                    ? normalize(look.surface.xyz) : lookNormal(positions, int2(pixel), surface.xyz, normal, uniforms);
                return float4((normal * 0.5f + 0.5f) * freshness, 1);
            }
            if (!cached) {
                look = shadeLookPixel(positions, int2(pixel), surface.xyz, normal, uniforms, lights);
            }
        }
        float ao = mix(1.0f, look.surface.w, 0.55f);
        float3 ambient = baseline * float3(0.78f, 0.86f, 1.0f) * (0.5f * ao);
        float3 lit = ambient + baseline * look.diffuse + look.specular * (0.22f * ao);
        // Fade the complete look as geometry expires. Zero lamps bypass all tone/
        // ambient changes, preserving camera colour exactly like classic mode.
        float noise = fract(52.9829189f * fract(dot(float2(pixel), float2(0.06711056f, 0.00583715f))));
        return float4(saturate(encodeSRGB(mix(baseline, typeGPUTonemap(lit), freshness)) + (noise - 0.5f) / 255.0f * freshness), 1);
    }
    if (mode == 3) return valid ? float4((normal * 0.5f + 0.5f) * freshness, 1) : float4(0, 0, 0, 1);
    if (!valid) return float4(encodeSRGB(baseline), 1);
    float3 illumination = float3(0);
    for (uint i = 0; i < lightCount; ++i)
        illumination += lampContribution(lights[i], surface.xyz, normal);
    // Compatibility with the original one-light diagnostic uniform layout.
    // Production always clears this legacy slot and supplies the explicit light array.
    if (lightCount == 0 && uniforms.lightColorIntensity.w > 0) {
        illumination = pointContribution(uniforms.lightPosition.xyz, surface.xyz, normal,
                                         uniforms.lightColorIntensity.rgb, uniforms.lightColorIntensity.w, 0.5f);
    }
    float3 contribution = baseline * illumination * freshness;
    // Compress only the added contribution. Existing camera exposure and black levels are preserved.
    float3 lit = baseline + (1.0f - baseline) * (contribution / (1.0f + contribution));
    return float4(encodeSRGB(lit), 1);
}
