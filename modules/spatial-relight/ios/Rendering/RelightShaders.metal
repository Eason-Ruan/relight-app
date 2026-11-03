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

fragment float4 relightCompositeFragment(FullscreenVaryings input [[stage_in]],
                                         constant FrameUniforms &uniforms [[buffer(0)]],
                                         texture2d<float> yTexture [[texture(0)]],
                                         texture2d<float> cbcrTexture [[texture(1)]],
                                         texture2d<float, access::read> positions [[texture(2)]],
                                         texture2d<float, access::read> normals [[texture(3)]]) {
    float2 cameraUV = (uniforms.displayToImage * float3(input.uv, 1)).xy;
    float3 baseline = cameraLinear(yTexture, cbcrTexture, cameraUV, uniforms.color);
    int mode = int(uniforms.options.y);
    uint2 pixel = min(uint2(input.position.xy), uint2(positions.get_width() - 1, positions.get_height() - 1));
    float4 surface = positions.read(pixel);
    float freshness = uniforms.options.x;
    bool valid = surface.w > 0.5f && freshness > 0;
    if (mode == 0) return float4(encodeSRGB(baseline), 1);
    if (mode == 2) {
        if (!valid) return float4(0, 0, 0, 1);
        float meters = distance(surface.xyz, uniforms.cameraPosition.xyz);
        float depth = saturate((meters - 0.25f) / 4.75f);
        float3 ramp = mix(float3(0.95f, 0.55f, 0.15f), float3(0.05f, 0.2f, 0.7f), depth);
        return float4(ramp * freshness, 1);
    }
    float3 normal = valid ? normalize(normals.read(pixel).xyz) : float3(0, 0, 1);
    if (mode == 3) return valid ? float4((normal * 0.5f + 0.5f) * freshness, 1) : float4(0, 0, 0, 1);
    float intensity = uniforms.lightColorIntensity.w * freshness;
    // Ambient is exactly one. Zero intensity and invalid depth share the camera branch.
    if (!valid || intensity <= 0) return float4(encodeSRGB(baseline), 1);
    float3 toLight = uniforms.lightPosition.xyz - surface.xyz;
    float distanceSquared = max(dot(toLight, toLight), 0.0001f);
    float3 direction = toLight * rsqrt(distanceSquared);
    float wrapped = saturate((dot(normal, direction) + 0.25f) / 1.25f);
    float falloff = 1.0f / (1.0f + distanceSquared / (0.85f * 0.85f));
    float3 contribution = baseline * uniforms.lightColorIntensity.rgb * (wrapped * wrapped * falloff * intensity);
    // Compress only the added contribution. Existing camera exposure and black levels are preserved.
    float3 lit = baseline + (1.0f - baseline) * (contribution / (1.0f + contribution));
    return float4(encodeSRGB(lit), 1);
}
