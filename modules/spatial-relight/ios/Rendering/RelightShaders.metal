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

// Dense reconstruction is shared by the IOSurface TypeGPU and Core ML paths.
// The source depth can be R16Float or R32Float; no CPU depth readback is required.
struct ReconstructDepthUniforms {
    uint2 size;
    uint2 origin;
    uint reset;
    uint3 validEnd;
};
struct ReconstructDrawUniforms {
    float3x3 displayToImage;
    float3x3 surfaceFromDisplay;
    ColorUniforms color;
    float2 aspect;
    uint mode;
    uint lightCount;
    uint hasDepth;
    uint showBulbs;
    float2 viewportSize;
    float4 look;    // ambient exposure, relief, specular, shadow
    float4 effects; // AO, exposure, reserved
    float4 contentRect;
    float4 tileRect;   // whole output UV origin and extent of this render tile
    float4 cameraRect; // whole image UV origin and extent of the color tile
    float3x3 cameraRayFromDisplay; // display UV -> camera ray, z=-1
    float3x3 displayFromCamera; // inverse ray matrix, homogeneous projection
    float4 depthMapping; // slope, intercept, fitted, product metric AR
};
struct ReconstructLampUniforms {
    float4 position; // product AR: camera metres; photo/demo: artistic viewport coordinates
    float4 direction;
    float4 right;
    float4 up;
    float4 colorIntensity;
    float4 options;
    float4 samples[9];
};
uint reconstructOrdered(float value) {
    uint bits = as_type<uint>(value);
    return (bits & 0x80000000u) != 0 ? bits ^ 0xffffffffu : bits ^ 0x80000000u;
}
float reconstructUnordered(uint value) {
    return as_type<float>((value & 0x80000000u) != 0 ? value ^ 0x80000000u : value ^ 0xffffffffu);
}
kernel void reconstructRangeReset(device atomic_uint *state [[buffer(1)]], uint tid [[thread_position_in_grid]]) {
    if (tid < 256) atomic_store_explicit(state + 3 + tid, 0u, memory_order_relaxed);
    if (tid == 0) {
        atomic_store_explicit(state, 0xffffffffu, memory_order_relaxed);
        atomic_store_explicit(state + 1, 0u, memory_order_relaxed);
        atomic_store_explicit(state + 2, 0u, memory_order_relaxed);
    }
}
kernel void reconstructRangeReduce(texture2d<float, access::read> raw [[texture(0)]],
                                    constant ReconstructDepthUniforms &params [[buffer(0)]],
                                    device atomic_uint *state [[buffer(1)]], uint2 gid [[thread_position_in_grid]]) {
    if (any(gid >= params.size) || any(gid < params.origin) || any(gid >= params.validEnd.xy)) return;
    float value = raw.read(gid).x;
    if (!isfinite(value)) return;
    uint ordered = reconstructOrdered(value);
    atomic_fetch_min_explicit(state, ordered, memory_order_relaxed);
    atomic_fetch_max_explicit(state + 1, ordered, memory_order_relaxed);
    atomic_fetch_add_explicit(state + 2, 1u, memory_order_relaxed);
}
kernel void reconstructHistogram(texture2d<float, access::read> raw [[texture(0)]],
                                  constant ReconstructDepthUniforms &params [[buffer(0)]],
                                  device atomic_uint *state [[buffer(1)]], uint2 gid [[thread_position_in_grid]]) {
    if (any(gid >= params.size) || any(gid < params.origin) || any(gid >= params.validEnd.xy)) return;
    float value = raw.read(gid).x;
    if (!isfinite(value)) return;
    float minimum = reconstructUnordered(atomic_load_explicit(state, memory_order_relaxed));
    float maximum = reconstructUnordered(atomic_load_explicit(state + 1, memory_order_relaxed));
    uint bin = maximum > minimum ? uint(clamp((value - minimum) / (maximum - minimum) * 256.0f, 0.0f, 255.0f)) : 0u;
    atomic_fetch_add_explicit(state + 3 + bin, 1u, memory_order_relaxed);
}
kernel void reconstructRangeFinalize(constant ReconstructDepthUniforms &params [[buffer(0)]],
                                      device atomic_uint *state [[buffer(1)]], device float2 *stable [[buffer(2)]]) {
    uint count = atomic_load_explicit(state + 2, memory_order_relaxed);
    float2 range = float2(0, 1);
    if (count > 0) {
        float minimum = reconstructUnordered(atomic_load_explicit(state, memory_order_relaxed));
        float maximum = reconstructUnordered(atomic_load_explicit(state + 1, memory_order_relaxed));
        float span = maximum - minimum;
        if (span <= 0) range = float2(minimum, minimum + max(0.001f, abs(minimum) * 0.001f));
        else {
            uint lowTarget = max(1u, uint(float(count) * 0.02f));
            uint highTarget = max(lowTarget, uint(float(count) * 0.98f));
            uint cumulative = 0, low = 0, high = 255;
            bool foundLow = false, foundHigh = false;
            for (uint bin = 0; bin < 256; ++bin) {
                cumulative += atomic_load_explicit(state + 3 + bin, memory_order_relaxed);
                if (!foundLow && cumulative >= lowTarget) { low = bin; foundLow = true; }
                if (!foundHigh && cumulative >= highTarget) { high = bin; foundHigh = true; }
            }
            range.x = minimum + float(low) / 256.0f * span;
            range.y = max(minimum + float(high + 1) / 256.0f * span, range.x + 0.001f);
        }
    }
    *stable = params.reset != 0 ? range : mix(*stable, range, 0.12f);
}
kernel void reconstructNormalize(texture2d<float, access::read> raw [[texture(0)]],
                                  texture2d<float, access::read_write> history [[texture(1)]],
                                  constant ReconstructDepthUniforms &params [[buffer(0)]],
                                  const device float2 *stable [[buffer(2)]], uint2 gid [[thread_position_in_grid]]) {
    if (any(gid >= params.size)) return;
    float value = raw.read(gid).x;
    if (any(gid < params.origin) || any(gid >= params.validEnd.xy) || !(abs(value) < FLT_MAX)) {
        history.write(float4(-1, 0, 0, 1), gid);
        return;
    }
    float normalized = saturate((value - stable->x) / max(stable->y - stable->x, 0.001f));
    float filtered = normalized;
    if (params.reset == 0) {
        float previous = history.read(gid).x;
        if (previous >= 0) {
            float motion = smoothstep(0.02f, 0.09f, abs(normalized - previous));
            filtered = mix(previous, normalized, mix(0.32f, 0.8f, motion));
        }
    }
    history.write(float4(filtered, 0, 0, 1), gid);
}
float reconstructDepthTexel(texture2d<float, access::read> history, int2 position, constant ReconstructDepthUniforms &params) {
    return history.read(uint2(clamp(position, int2(params.origin), int2(params.validEnd.xy) - 1))).x;
}
float reconstructDepthNeighbor(texture2d<float, access::read> history, int2 position, float center, constant ReconstructDepthUniforms &params) {
    float value = reconstructDepthTexel(history, position, params);
    return value >= 0 ? value : center;
}
float reconstructGentler(float backward, float forward) {
    float b = abs(backward), f = abs(forward);
    return (backward * f + forward * b) / max(b + f, 1.0e-9f);
}
kernel void reconstructSurface(texture2d<float, access::read> history [[texture(1)]],
                                texture2d<float, access::write> surface [[texture(2)]],
                                constant ReconstructDepthUniforms &params [[buffer(0)]], uint2 gid [[thread_position_in_grid]]) {
    if (any(gid >= params.size)) return;
    if (any(gid < params.origin) || any(gid >= params.validEnd.xy)) {
        surface.write(float4(0, 0, 1, -1), gid); return;
    }
    int2 p = int2(gid);
    float center = reconstructDepthTexel(history, p, params);
    if (center < 0) { surface.write(float4(0, 0, 1, -1), gid); return; }
    float left = reconstructDepthNeighbor(history, p + int2(-7, 0), center, params);
    float right = reconstructDepthNeighbor(history, p + int2(7, 0), center, params);
    float up = reconstructDepthNeighbor(history, p + int2(0, -7), center, params);
    float down = reconstructDepthNeighbor(history, p + int2(0, 7), center, params);
    float2 gradient = float2(reconstructGentler(center - left, right - center), reconstructGentler(center - up, down - center)) / 7.0f;
    float steepness = max(length(gradient), 1.0e-9f);
    float shrunk = sqrt(max(steepness * steepness - 0.0003f * 0.0003f, 0.0f));
    gradient *= 0.009f * tanh(shrunk / 0.009f) / steepness;
    float occlusion = 0;
    for (int radiusIndex = 0; radiusIndex < 2; ++radiusIndex) {
        int radius = radiusIndex == 0 ? 3 : 9;
        for (int y = -1; y <= 1; ++y) for (int x = -1; x <= 1; ++x) {
            if (x == 0 && y == 0) continue;
            float difference = reconstructDepthNeighbor(history, p + int2(x, y) * radius, center, params) - center;
            float contact = 1 - saturate(abs(difference) / 0.25f);
            occlusion += saturate(max(difference - 0.012f, 0.0f) / 0.07f) * contact;
        }
    }
    surface.write(float4(gradient, 1 - saturate(occlusion / 16.0f), center), gid);
}
float reconstructZ(float value) { return mix(-0.7f, 0.0f, value); }
float reconstructShadowZ(float value) { return mix(-1.25f, 0.0f, value); }
float reconstructSampleDepth(texture2d<float> surface, float2 position, constant ReconstructDrawUniforms &params) {
    float2 uv = (params.surfaceFromDisplay * float3(position / params.aspect + 0.5f, 1)).xy;
    if (any(uv < params.contentRect.xy) || any(uv >= params.contentRect.zw)) return -1;
    return surface.sample(linearClamp, uv).w;
}
// Product AR uses one camera space for receivers, emitters and shadow rays:
// x right, y down, z toward the viewer (axial depth is therefore -z).
float reconstructDistance(float disparity, constant ReconstructDrawUniforms &params) {
    if (params.depthMapping.z > 0)
        return clamp(params.depthMapping.x / max(disparity-params.depthMapping.y,params.depthMapping.x/30.0f),0.05f,30.0f);
    return clamp(exp2(2.0f-4.0f*disparity),0.05f,30.0f);
}
float reconstructDisplayDepth(texture2d<float> surface, float2 uv, constant ReconstructDrawUniforms &params) {
    float2 model = (params.surfaceFromDisplay*float3(uv,1)).xy;
    if (any(uv < 0) || any(uv > 1) || any(model < params.contentRect.xy) || any(model >= params.contentRect.zw)) return -1;
    return surface.sample(linearClamp,model).w;
}
float3 reconstructCameraPoint(float2 uv, float disparity, constant ReconstructDrawUniforms &params) {
    return (params.cameraRayFromDisplay*float3(uv,1))*reconstructDistance(disparity,params);
}
float3 reconstructProjectCamera(float3 point, constant ReconstructDrawUniforms &params) {
    float3 display = params.displayFromCamera*point;
    return float3((display.xy/max(display.z,0.00001f)-0.5f)*params.aspect,point.z);
}
float3 reconstructMetricNeighbor(texture2d<float> surface, float2 uv, float3 center, constant ReconstructDrawUniforms &params) {
    float value = reconstructDisplayDepth(surface,uv,params);
    return value < 0 ? center : reconstructCameraPoint(uv,value,params);
}
float3 reconstructMetricNormal(texture2d<float> surface, float2 uv, float3 center, constant ReconstructDrawUniforms &params) {
    float2 size = float2(surface.get_width(),surface.get_height());
    float2 step = 2.0f/max(float2(length(params.surfaceFromDisplay[0].xy*size),
                                 length(params.surfaceFromDisplay[1].xy*size)),float2(1));
    float3 left = center-reconstructMetricNeighbor(surface,uv-float2(step.x,0),center,params);
    float3 right = reconstructMetricNeighbor(surface,uv+float2(step.x,0),center,params)-center;
    float3 up = center-reconstructMetricNeighbor(surface,uv-float2(0,step.y),center,params);
    float3 down = reconstructMetricNeighbor(surface,uv+float2(0,step.y),center,params)-center;
    // Prefer the smaller depth change at silhouettes; no tangent crosses from
    // a foreground hand into the wall solely to fabricate a facing normal.
    float3 dx = abs(left.z) < abs(right.z) ? left : right;
    float3 dy = abs(up.z) < abs(down.z) ? up : down;
    float3 n = cross(dx,dy);
    if (dot(n,n) < 1.0e-12f) return normalize(-center);
    n = normalize(n);
    return dot(n,-center) < 0 ? -n : n;
}
float reconstructMetricShadow(texture2d<float> surface, float3 origin, float3 light,
                              constant ReconstructDrawUniforms &params, float jitter, float softness) {
    float3 delta = light-origin;
    float distance = length(delta);
    if (distance < 0.02f) return 1;
    float occlusion = 0;
    // Endpoints and depth probes share camera metres. Never trace beyond the
    // emitter or convert an artistic Z through a second depth mapping.
    for (int step = 0; step < 32; ++step) {
        float t = (float(step)+0.5f+jitter*0.5f)/32.0f;
        float travel = t*distance;
        if (travel < 0.02f) continue;
        float3 probe = origin+delta*t;
        if (probe.z >= -0.01f) continue;
        float3 projected = params.displayFromCamera*probe;
        float2 uv = projected.xy/projected.z;
        float disparity = reconstructDisplayDepth(surface,uv,params);
        if (disparity < 0) continue;
        float difference = -probe.z-reconstructDistance(disparity,params);
        float bias = 0.012f+travel*0.02f;
        if (difference > bias && difference < 0.7f) {
            occlusion += saturate((difference-bias)/(0.04f*max(softness,0.05f)));
            if (occlusion >= 12.8f) break;
        }
    }
    return 1-saturate(occlusion/32.0f*2.5f);
}
float reconstructDither(float2 uv) {
    float2 p = uv * 1024.0f;
    return fract(52.9829189f * fract(0.06711056f * p.x + 0.00583715f * p.y));
}
float reconstructShadow(texture2d<float> surface, float3 origin, float3 light, constant ReconstructDrawUniforms &params, float jitter, float softness) {
    float3 delta = light - origin;
    float distance = max(length(delta), 0.0001f);
    float3 direction = delta / distance;
    float reach = distance * (0.3f / max(length(delta.xy), 0.3f));
    float stride = reach / 32.0f;
    float baseline = reach * (0.005f / 0.3f);
    float3 trail = origin - direction * baseline;
    float trailDepth = reconstructSampleDepth(surface, trail.xy, params);
    float receiverRise = trailDepth >= 0 ? max(origin.z - reconstructShadowZ(trailDepth) - baseline * direction.z, 0.0f) : 0;
    float risePerTravel = receiverRise / max(baseline, 0.00001f);
    float occlusion = 0;
    // All 32 probes run for every light sample, including rectangular 9-sample lamps.
    for (int step = 0; step < 32; ++step) {
        float travel = (float(step) + jitter) * stride;
        float3 probe = origin + direction * travel;
        float sampleDepth = reconstructSampleDepth(surface, probe.xy, params);
        if (sampleDepth < 0) continue;
        float sampleZ = reconstructShadowZ(sampleDepth);
        float difference = sampleZ - probe.z;
        float bias = 0.014f + travel * (0.02f + risePerTravel);
        float thickness = 0.7f * (1 + travel / 0.3f * 2.6f);
        if (difference > bias && difference < thickness) {
            float behindLight = 1 - saturate((sampleZ - light.z) / 0.2f);
            occlusion += saturate((difference - bias) / (0.089f * max(softness, 0.05f))) * behindLight;
            // The remaining probes add nonnegative occlusion. Once saturated,
            // all remaining work is provably unable to change this result.
            if (occlusion >= 12.8f) break;
        }
    }
    return 1 - saturate(occlusion / 32.0f * 2.5f);
}
float3 reconstructTone(float3 color) {
    float luminance = max(dot(color, float3(0.2126f, 0.7152f, 0.0722f)), 0.0001f);
    float mapped = luminance * (luminance / (2.6f * 2.6f) + 1) / (luminance + 1);
    float3 channel = color * (color / (2.6f * 2.6f) + 1) / (color + 1);
    return saturate(mix(color * (mapped / luminance), channel, pow(saturate(mapped), 2.0f)));
}
float3 reconstructDepthRamp(float value) {
    if (value < 0.4f) return mix(float3(0.03f, 0.02f, 0.12f), float3(0.11f, 0.45f, 0.94f), value / 0.4f);
    if (value < 0.75f) return mix(float3(0.11f, 0.45f, 0.94f), float3(0.85f, 0.36f, 0.96f), (value - 0.4f) / 0.35f);
    return mix(float3(0.85f, 0.36f, 0.96f), float3(0.97f, 0.97f, 0.87f), (value - 0.75f) / 0.25f);
}
float3 reconstructBulb(texture2d<float> surface, float2 centered, float depth, constant ReconstructLampUniforms &lamp,
                        constant ReconstructDrawUniforms &params, float3 lit) {
    float radius = 0.05f * (2.0f - 0.42f) / max(0.1f, 2.0f - lamp.position.z);
    float spread = length(centered - lamp.position.xy) / radius;
    float limb = saturate(spread), dome = sqrt(max(1 - limb * limb, 0.0f)), facing = dome * dome;
    float visibilityZ = lamp.options.z > 0 ? lamp.options.y : lamp.position.z;
    bool clipGlow = lamp.options.z > 0 || params.effects.w > 0;
    float surfaceZ = reconstructZ(depth);
    float front = visibilityZ + 0.05f * dome;
    float solid = smoothstep(0.0f, 0.02f, front - surfaceZ);
    float2 delta = centered - lamp.position.xy;
    float2 radial = abs(delta) / max(length(delta), 0.00001f);
    float2 pixelSpan = params.aspect / params.viewportSize;
    float edge = clamp(dot(radial, pixelSpan) / radius * 0.75f, 0.004f, 0.3f);
    float coverage = (1 - smoothstep(1 - edge, 1 + edge, spread)) * solid;
    float presence = saturate(lamp.colorIntensity.w / 0.6f);
    float3 hue = mix(lamp.colorIntensity.rgb, float3(1), facing * facing);
    lit = mix(lit, hue * (8.0f * mix(0.28f, 1.0f, facing)) * presence, coverage * presence);
    float open = 0;
    for (int y = -1; y <= 1; ++y) for (int x = -1; x <= 1; ++x) {
        float2 probe = lamp.position.xy + float2(x, y) * (radius * 0.6f);
        float sampleDepth = reconstructSampleDepth(surface, probe, params);
        open += sampleDepth < 0 ? (clipGlow ? 0.0f : 1.0f) : smoothstep(0.0f, 0.08f, visibilityZ - reconstructZ(sampleDepth));
    }
    float halo = exp(-spread / 1.2f), veil = exp(-spread / 4.0f);
    // The nine probes describe the exposed source. The receiving pixel can
    // still be a foreground finger covering only part of that source.
    float visibleGlow = clipGlow ? smoothstep(0.0f, 0.02f, visibilityZ - surfaceZ) : 1.0f;
    return lit + lamp.colorIntensity.rgb * (halo * 1.6f + veil * 0.12f) * (open / 9.0f) * presence * visibleGlow;
}
float3 reconstructMetricBulb(texture2d<float> surface, float2 centered, float receiverZ,
                              constant ReconstructLampUniforms &lamp,
                              constant ReconstructDrawUniforms &params, float3 lit) {
    float3 projected = reconstructProjectCamera(lamp.position.xyz,params);
    float3 rim = reconstructProjectCamera(lamp.position.xyz+float3(0.05f,0,0),params);
    float radius = max(length(rim.xy-projected.xy),0.0001f);
    float spread = length(centered-projected.xy)/radius;
    float dome = sqrt(max(1-min(spread,1.0f)*min(spread,1.0f),0.0f));
    float facing = dome*dome;
    float front = lamp.position.z+0.05f*dome;
    float solid = smoothstep(0.0f,0.02f,front-receiverZ);
    float edge = clamp(max(params.aspect.x/params.viewportSize.x,params.aspect.y/params.viewportSize.y)/radius,0.004f,0.3f);
    float coverage = (1-smoothstep(1-edge,1+edge,spread))*solid;
    float presence = saturate(lamp.colorIntensity.w/0.6f);
    float3 hue = mix(lamp.colorIntensity.rgb,float3(1),facing*facing);
    lit = mix(lit,hue*(8*mix(0.28f,1.0f,facing))*presence,coverage*presence);
    float open = 0;
    for (int y=-1;y<=1;++y) for (int x=-1;x<=1;++x) {
        float2 uv = (projected.xy+float2(x,y)*radius*0.6f)/params.aspect+0.5f;
        float disparity = reconstructDisplayDepth(surface,uv,params);
        if (disparity >= 0) open += smoothstep(0.0f,0.08f,lamp.position.z+reconstructDistance(disparity,params));
    }
    float visible = smoothstep(0.0f,0.02f,lamp.position.z-receiverZ);
    return lit+lamp.colorIntensity.rgb*(exp(-spread/1.2f)*1.6f+exp(-spread/4)*0.12f)*(open/9)*presence*visible;
}
// Lightweight product editing strokes. This reuses the receiving pixel's already
// fetched surface Z; no depth probe, shadow trace or extra texture pass is needed.
float reconstructHintSegment(float2 point, float3 a, float3 b, float width, float surfaceZ) {
    float2 delta = b.xy - a.xy;
    float t = saturate(dot(point - a.xy, delta) / max(dot(delta, delta), 1.0e-10f));
    float distance = length(point - mix(a.xy, b.xy, t));
    float stroke = 1 - smoothstep(width * 0.5f, width * 1.5f, distance);
    return stroke * smoothstep(0.0f, 0.02f, mix(a.z, b.z, t) - surfaceZ);
}
float3 reconstructEditHint(float2 centered, float depth, constant ReconstructLampUniforms &lamp,
                                float2 pixelSpan, float3 lit) {
    bool selected = lamp.right.w > 1.5f;
    float width = max(pixelSpan.x, pixelSpan.y) * (selected ? 2.4f : 1.5f);
    float surfaceZ = reconstructZ(depth);
    float3 center = lamp.position.xyz;
    bool mappedAR = lamp.options.z > 0;
    float visibilityZ = mappedAR ? lamp.options.y : center.z;
    int kind = int(lamp.position.w + 0.5f);
    float coverage = 0;
    if (kind == 2) {
        // Samples are at +/- width/3 and height/3. Scale their four corners
        // to the actual +/- width/2 and height/2 emitter perimeter, retaining Z.
        float3 a = center + (lamp.samples[0].xyz - center) * 1.5f;
        float3 b = center + (lamp.samples[2].xyz - center) * 1.5f;
        float3 c = center + (lamp.samples[8].xyz - center) * 1.5f;
        float3 d = center + (lamp.samples[6].xyz - center) * 1.5f;
        if (lamp.up.w > 0) {
            a.xy=float2(lamp.samples[0].w,lamp.samples[1].w); b.xy=float2(lamp.samples[2].w,lamp.samples[3].w);
            c.xy=float2(lamp.samples[4].w,lamp.samples[5].w); d.xy=float2(lamp.samples[6].w,lamp.samples[7].w);
        }
        // AR's artistic projection Z is independent of source visibility Z.
        // Keep this glyph in the same fitted plane as its depth-clipped bulb.
        if (mappedAR) { a.z=visibilityZ; b.z=visibilityZ; c.z=visibilityZ; d.z=visibilityZ; }
        float2 lo = min(min(a.xy,b.xy),min(c.xy,d.xy)) - width * 2;
        float2 hi = max(max(a.xy,b.xy),max(c.xy,d.xy)) + width * 2;
        if (all(centered >= lo) && all(centered <= hi)) {
            coverage = max(max(reconstructHintSegment(centered,a,b,width,surfaceZ),reconstructHintSegment(centered,b,c,width,surfaceZ)),
                           max(reconstructHintSegment(centered,c,d,width,surfaceZ),reconstructHintSegment(centered,d,a,width,surfaceZ)));
        }
    } else if (kind == 1) {
        float3 tip = center + lamp.direction.xyz * 0.3f;
        if (mappedAR) { center.z=visibilityZ; tip.z=visibilityZ; }
        float2 direction = tip.xy - center.xy;
        // An emitter facing directly into the image has no projected direction;
        // draw a short glyph while retaining the tip's real depth for occlusion.
        if (dot(direction,direction) < 0.0001f) { direction=float2(0,0.1f); tip.xy=center.xy+direction; }
        float2 unit = normalize(direction), side = float2(-unit.y,unit.x) * 0.025f;
        float3 wing = float3(tip.xy-unit*0.045f,tip.z);
        float2 lo = min(center.xy,tip.xy) - 0.04f - width * 2;
        float2 hi = max(center.xy,tip.xy) + 0.04f + width * 2;
        if (all(centered >= lo) && all(centered <= hi)) {
            coverage = max(reconstructHintSegment(centered,center,tip,width,surfaceZ),
                max(reconstructHintSegment(centered,tip,wing+float3(side,0),width,surfaceZ),
                    reconstructHintSegment(centered,tip,wing-float3(side,0),width,surfaceZ)));
        }
    }
    float radius = 0.05f * (2.0f - 0.42f) / max(0.1f, 2.0f - lamp.position.z) + (selected ? 0.025f : 0.01f);
    if (selected || kind == 0) {
        float ring = 1 - smoothstep(width * 0.5f,width * 1.5f,abs(length(centered-center.xy)-radius));
        coverage = max(coverage,ring*smoothstep(0.0f,0.02f,visibilityZ-surfaceZ));
    }
    float3 color = selected ? float3(5) : mix(lamp.colorIntensity.rgb,float3(1),0.55f)*3;
    return mix(lit,color,coverage*(selected ? 1.0f : 0.8f));
}
float3 reconstructMetricEditHint(float2 centered, float receiverZ, constant ReconstructLampUniforms &lamp,
                                constant ReconstructDrawUniforms &params, float2 pixelSpan, float3 lit) {
    bool selected = lamp.right.w > 1.5f;
    float width = max(pixelSpan.x,pixelSpan.y)*(selected ? 2.4f : 1.5f);
    float3 center = reconstructProjectCamera(lamp.position.xyz,params);
    int kind = int(lamp.position.w+0.5f);
    float coverage = 0;
    if (kind == 2) {
        float3 a = reconstructProjectCamera(lamp.position.xyz+(lamp.samples[0].xyz-lamp.position.xyz)*1.5f,params);
        float3 b = reconstructProjectCamera(lamp.position.xyz+(lamp.samples[2].xyz-lamp.position.xyz)*1.5f,params);
        float3 c = reconstructProjectCamera(lamp.position.xyz+(lamp.samples[8].xyz-lamp.position.xyz)*1.5f,params);
        float3 d = reconstructProjectCamera(lamp.position.xyz+(lamp.samples[6].xyz-lamp.position.xyz)*1.5f,params);
        coverage = max(max(reconstructHintSegment(centered,a,b,width,receiverZ),reconstructHintSegment(centered,b,c,width,receiverZ)),
            max(reconstructHintSegment(centered,c,d,width,receiverZ),reconstructHintSegment(centered,d,a,width,receiverZ)));
    } else if (kind == 1) {
        float3 tipCamera = lamp.position.xyz+lamp.direction.xyz*0.3f;
        if (tipCamera.z < -0.01f) {
            float3 tip = reconstructProjectCamera(tipCamera,params);
            float2 direction = tip.xy-center.xy;
            if (dot(direction,direction) < 0.0001f) tip.xy = center.xy+float2(0,0.1f);
            float2 unit = normalize(tip.xy-center.xy), side = float2(-unit.y,unit.x)*0.025f;
            float3 wing = float3(tip.xy-unit*0.045f,tip.z);
            coverage = max(reconstructHintSegment(centered,center,tip,width,receiverZ),
                max(reconstructHintSegment(centered,tip,wing+float3(side,0),width,receiverZ),
                    reconstructHintSegment(centered,tip,wing-float3(side,0),width,receiverZ)));
        }
    }
    if (selected || kind == 0) {
        float radius = length(reconstructProjectCamera(lamp.position.xyz+float3(0.05f,0,0),params).xy-center.xy)+(selected ? 0.025f : 0.01f);
        float ring = 1-smoothstep(width*0.5f,width*1.5f,abs(length(centered-center.xy)-radius));
        coverage = max(coverage,ring*smoothstep(0.0f,0.02f,center.z-receiverZ));
    }
    float3 color = selected ? float3(5) : mix(lamp.colorIntensity.rgb,float3(1),0.55f)*3;
    return mix(lit,color,coverage*(selected ? 1.0f : 0.8f));
}
fragment float4 reconstructFragment(FullscreenVaryings input [[stage_in]],
                                     texture2d<float> cameraY [[texture(0)]], texture2d<float> cameraCbcr [[texture(1)]],
                                     texture2d<float> surface [[texture(2)]],
                                     constant ReconstructDrawUniforms &params [[buffer(0)]],
                                     constant ReconstructLampUniforms *lamps [[buffer(1)]]) {
    float2 uv = params.tileRect.xy + input.uv * params.tileRect.zw;
    float2 imageUV = (params.displayToImage * float3(uv, 1)).xy;
    if (any(imageUV < 0) || any(imageUV > 1)) return float4(0, 0, 0, 1);
    float3 camera = encodeSRGB(cameraLinear(cameraY, cameraCbcr, (imageUV - params.cameraRect.xy) / params.cameraRect.zw, params.color));
    if (params.mode == 0 || params.mode == 5 || params.hasDepth == 0 || (params.mode == 1 && params.lightCount == 0 && abs(params.look.x - 0.5f) < 0.000001f)) return float4(camera, 1);
    float2 coordinateUV = params.effects.w > 0 ? imageUV : uv;
    float2 modelUV = (params.surfaceFromDisplay * float3(coordinateUV, 1)).xy;
    if (any(modelUV < params.contentRect.xy) || any(modelUV >= params.contentRect.zw)) return float4(camera, 1);
    float4 field = surface.sample(linearClamp, modelUV);
    if (field.w < 0) return float4(camera, 1);
    if (params.mode == 2 || params.mode == 4) return float4(reconstructDepthRamp(saturate(field.w)), 1);
    float2 slopeModel = field.xy * (params.look.y * 200.0f);
    float2 slope = float2(dot(slopeModel, params.surfaceFromDisplay[0].xy) / params.aspect.x,
                         dot(slopeModel, params.surfaceFromDisplay[1].xy) / params.aspect.y);
    float2 tilt = -slope / (1 + length(slope) * 0.55f);
    bool metricAR = params.depthMapping.w > 0;
    float2 centered = (coordinateUV - 0.5f) * params.aspect;
    float3 position = metricAR ? reconstructCameraPoint(coordinateUV,field.w,params) : float3(centered,reconstructZ(field.w));
    float3 normal = metricAR ? reconstructMetricNormal(surface,coordinateUV,position,params) : normalize(float3(tilt,1));
    if (params.mode == 3) return float4(normal * 0.5f + 0.5f, 1);
    float3 shadowOrigin = metricAR ? position : float3(centered,reconstructShadowZ(field.w));
    float noise = reconstructDither(coordinateUV);
    float ao = mix(1.0f, field.z, params.effects.x);
    float3 albedo = pow(camera, float3(2.2f));
    float3 lit = albedo * float3(0.78f, 0.86f, 1) * (params.look.x * ao);
    for (uint lightIndex = 0; lightIndex < min(params.lightCount, 8u); ++lightIndex) {
        constant ReconstructLampUniforms &lamp = lamps[lightIndex];
        int kind = int(lamp.position.w + 0.5f);
        int count = kind == 2 ? 9 : 1;
        float3 sum = 0;
        for (int sample = 0; sample < count; ++sample) {
            float3 source = lamp.samples[sample].xyz;
            float3 delta = source - position;
            float distance = max(length(delta), 0.0001f);
            float3 direction = delta / distance;
            float falloff = 1 / (1 + distance * distance / (0.85f * 0.85f));
            float facingLight = dot(normal,direction);
            float wrapped = saturate((facingLight + 0.25f) / 1.25f);
            float lambert = metricAR ? max(facingLight,0.0f) : wrapped*wrapped;
            if (metricAR && facingLight <= 0) continue;
            float cone = 1;
            if (kind == 1) {
                float cosine = dot(lamp.direction.xyz, -direction);
                float outer = cos(lamp.direction.w);
                cone = smoothstep(outer, mix(outer, 1.0f, clamp(lamp.options.x, 0.001f, 1.0f)), cosine);
            }
            if (kind == 2) cone = max(dot(lamp.direction.xyz, -direction), 0.0f);
            // Emission is multiplied into every direct-light term. A closed
            // cone/back face contributes exactly zero regardless of tracing.
            if (cone <= 0) continue;
            float shadow = 1;
            if (params.look.w > 0) {
                float traced = metricAR ? reconstructMetricShadow(surface,shadowOrigin,source,params,noise,max(lamp.options.x*2,0.05f))
                    : reconstructShadow(surface,shadowOrigin,source,params,noise,max(lamp.options.x*2,0.05f));
                shadow = mix(1.0f, traced, params.look.w);
            }
            float3 viewDirection = metricAR ? normalize(-position) : float3(0,0,1);
            float3 halfVector = direction+viewDirection;
            float3 halfDirection = dot(halfVector,halfVector) > 1.0e-12f ? normalize(halfVector) : normal;
            float lobe = pow(saturate(dot(normal, halfDirection)), 36.0f);
            float grazing = pow(1-saturate(metricAR ? dot(normal,viewDirection) : normal.z),5.0f);
            float highlight = lobe * (0.06f + 0.94f * grazing);
            float energy = lamp.colorIntensity.w * falloff * shadow * cone;
            sum += lamp.colorIntensity.rgb * (albedo * lambert + highlight * ao * params.look.z) * energy;
        }
        lit += sum / float(count);
    }
    if (params.showBulbs != 0) {
        float2 hintPixelSpan = fwidth(centered);
        for (uint i = 0; i < min(params.lightCount, 8u); ++i) {
            if (metricAR) {
                if (lamps[i].position.z >= -0.01f) continue;
                lit = reconstructMetricBulb(surface,centered,position.z,lamps[i],params,lit);
                if (lamps[i].right.w > 0) lit = reconstructMetricEditHint(centered,position.z,lamps[i],params,hintPixelSpan,lit);
            } else {
                lit = reconstructBulb(surface,centered,field.w,lamps[i],params,lit);
                if (lamps[i].right.w > 0) lit = reconstructEditHint(centered,field.w,lamps[i],hintPixelSpan,lit);
            }
        }
    }
    return float4(pow(reconstructTone(lit * params.effects.y), float3(1 / 2.2f)) + (noise - 0.5f) / 255.0f, 1);
}
