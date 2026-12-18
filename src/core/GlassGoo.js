// Unified Liquid Glass smooth-union metaball renderer for GlFlip's Goo effect.
// Matches CSS backdrop-filter: blur(22px) saturate(190%) + translucent fill + 1px border +
// 1px directional inset highlights at rest (uMotion = 0) for pixel-seamless GPU <-> DOM handoff,
// while layering Snell bevel refraction, chromatic rim dispersion, and liquid specular sheen
// proportionally to uMotion (active during morph flights and across the stretched Goo neck).

export const glassGooSources = {
  vsSource: `#version 300 es
    uniform vec2 uResolution;
    uniform vec4 uRect;
    out vec2 vPoint;
    void main() {
      vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
      vPoint = uRect.xy + corner * uRect.zw;
      vec2 clip = vPoint / uResolution * 2.0 - 1.0;
      gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
    }
  `,
  fsSource: `#version 300 es
    precision highp float;
    in vec2 vPoint;

    uniform vec2 uResolution;
    uniform float uTime;
    uniform sampler2D uTexFrom;         // Blob A (trigger) transparent foreground
    uniform sampler2D uTexTo;           // Blob B (platter) transparent foreground
    uniform sampler2D uTexBackdrop;     // Sharp viewport backdrop
    uniform sampler2D uTexBackdropBlur; // 22px Gaussian-diffused viewport backdrop

    uniform vec4 uBoxA;        // cx, cy, halfW, halfH
    uniform vec4 uBoxB;        // cx, cy, halfW, halfH
    uniform vec4 uRadii;       // rA, rB, superellipseExp, hasBackdrop (0|1)
    uniform vec4 uBlend;       // gooDistance, activeA (0|1), activeB (0|1), groupOpacity
    uniform vec4 uGlass;       // tint (0 clear .. 0.5 default .. 1 tinted), darkMode (0|1), glassAlphaB, glassAlphaA
    uniform vec4 uContentB;    // opacity, blurPx (0..8), motionEnergyB (0..1), motionEnergyA (0..1)
    uniform vec4 uRestB;       // texCssW, texCssH, anchorY (0 top .. 1 bottom), contentScale
    uniform vec4 uRestA;       // texCssW, texCssH, contentOpacity, impactScale
    uniform vec4 uTexShift;    // shiftAx, shiftAy, shiftBx, shiftBy (subpixel grid alignment)
    uniform float uShadowScale;// 1.0 normally, 0.0 during DOM handoff dissolve (prevents 2x shadow flash!)

    out vec4 fragColor;

    const vec3 LUMA_W = vec3(0.2126, 0.7152, 0.0722);

    float sdSquircleBox(vec2 p, vec4 box, float r, float expN) {
      vec2 b = max(box.zw, vec2(0.5));
      float minSide = min(b.x, b.y);
      float rr = clamp(r, 0.0, minSide);
      vec2 d = abs(p - box.xy) - b + vec2(rr);
      float inside = min(max(d.x, d.y), 0.0);
      vec2 q = max(d, 0.0);
      if (rr <= 0.001) return inside + length(q);
      float pillRatio = clamp(rr / max(minSide, 0.001), 0.0, 1.0);
      float n = mix(expN, 2.0, smoothstep(0.82, 0.98, pillRatio));
      float corner = (q.x > 0.0 || q.y > 0.0)
        ? pow(pow(q.x, n) + pow(q.y, n), 1.0 / n)
        : 0.0;
      return inside + corner - rr;
    }

    vec2 boxNormal(vec2 p, vec4 box, float r, float expN) {
      const float e = 0.75;
      float dx = sdSquircleBox(p + vec2(e, 0.0), box, r, expN) - sdSquircleBox(p - vec2(e, 0.0), box, r, expN);
      float dy = sdSquircleBox(p + vec2(0.0, e), box, r, expN) - sdSquircleBox(p - vec2(0.0, e), box, r, expN);
      vec2 g = vec2(dx, dy);
      float len = length(g);
      return len > 1e-4 ? g / len : vec2(0.0, 1.0);
    }

    // Normal-weighted smooth union: both blobs honor continuous superellipse curvature (2.38),
    // automatically relaxing to circular (2.0) when pillRatio >= 0.82 (40px pills & inflating bubbles)
    // while keeping taller squircle triggers (.colorspace-select, .status-select) true superellipses.
    float evalUnion(vec2 p, out float outA, out float outB, out float outNeck) {
      float expN = uRadii.z;
      bool hasA = uBlend.y > 0.5;
      bool hasB = uBlend.z > 0.5;
      float a = hasA ? sdSquircleBox(p, uBoxA, uRadii.x, expN) : 1e5;
      float b = hasB ? sdSquircleBox(p, uBoxB, uRadii.y, expN) : 1e5;
      outA = a;
      outB = b;
      outNeck = 0.0;

      if (!hasA) return b;
      if (!hasB) return a;

      float dist = uBlend.x;
      if (dist <= 0.001) return min(a, b);

      vec2 nA = boxNormal(p, uBoxA, uRadii.x, expN);
      vec2 nB = boxNormal(p, uBoxB, uRadii.y, expN);
      float facing = mix(0.42, 1.0, 0.5 * (1.0 - dot(nA, nB)));
      float k = 2.0 * dist * facing;
      float h = max(k - abs(a - b), 0.0);
      outNeck = clamp(h / max(k, 0.001), 0.0, 1.0);
      return min(a, b) - h * h / (4.0 * k);
    }

    vec4 sampleContentBlur(sampler2D tex, vec2 uv, float blurPx, vec2 contentSize) {
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec4(0.0);
      if (blurPx <= 0.2) return texture(tex, uv);

      // 13-tap 2-ring Gaussian disk for smooth optical defocus
      vec2 px = (blurPx * 0.44) / max(contentSize, vec2(1.0));
      vec4 acc = texture(tex, uv) * 0.196;

      vec2 r1 = px * 0.55;
      acc += texture(tex, clamp(uv + vec2( r1.x,  r1.y), 0.0, 1.0)) * 0.105;
      acc += texture(tex, clamp(uv + vec2(-r1.x,  r1.y), 0.0, 1.0)) * 0.105;
      acc += texture(tex, clamp(uv + vec2( r1.x, -r1.y), 0.0, 1.0)) * 0.105;
      acc += texture(tex, clamp(uv + vec2(-r1.x, -r1.y), 0.0, 1.0)) * 0.105;

      vec2 r2 = px * 1.15;
      vec2 r2d = r2 * 0.7071;
      acc += texture(tex, clamp(uv + vec2( r2.x,  0.0), 0.0, 1.0)) * 0.048;
      acc += texture(tex, clamp(uv + vec2(-r2.x,  0.0), 0.0, 1.0)) * 0.048;
      acc += texture(tex, clamp(uv + vec2( 0.0,  r2.y), 0.0, 1.0)) * 0.048;
      acc += texture(tex, clamp(uv + vec2( 0.0, -r2.y), 0.0, 1.0)) * 0.048;
      acc += texture(tex, clamp(uv + vec2( r2d.x,  r2d.y), 0.0, 1.0)) * 0.048;
      acc += texture(tex, clamp(uv + vec2(-r2d.x,  r2d.y), 0.0, 1.0)) * 0.048;
      acc += texture(tex, clamp(uv + vec2( r2d.x, -r2d.y), 0.0, 1.0)) * 0.048;
      acc += texture(tex, clamp(uv + vec2(-r2d.x, -r2d.y), 0.0, 1.0)) * 0.048;
      return acc;
    }

    // Exact match to CSS: backdrop-filter: blur(22px) saturate(190%) + translucent background-color
    vec3 applyCssParityGlass(vec3 saturated, float tint, float isDark, float isPicker) {
      if (isDark < 0.5) {
        vec3 fillCol = mix(vec3(1.0), vec3(252.0, 253.0, 255.0) / 255.0, isPicker);
        float fillAlpha = mix(0.34, 0.38, isPicker) + 0.46 * tint;
        return mix(saturated, fillCol, fillAlpha);
      } else {
        vec3 fillCol = mix(vec3(26.0, 28.0, 36.0), vec3(22.0, 24.0, 32.0), isPicker) / 255.0;
        float fillAlpha = mix(0.32, 0.38, isPicker) + 0.46 * tint;
        return mix(saturated, fillCol, fillAlpha);
      }
    }

    void main() {
      float a, b, neck;
      float d = evalUnion(vPoint, a, b, neck);
      float groupOpacity = uBlend.w;
      if (groupOpacity <= 0.001) discard;

      float aa = max(fwidth(d) * 0.65, 0.3);
      float glassMask = 1.0 - smoothstep(-aa, aa, d);

      // Weight 0 on Blob A (trigger pill), 1 on Blob B (menu platter)
      float weightB = smoothstep(-6.0, 6.0, a - b);
      if (uBlend.y < 0.5) weightB = 1.0;
      if (uBlend.z < 0.5) weightB = 0.0;

      // Presence union: a fading Blob B retracting inside solid Blob A must NEVER punch
      // a semi-transparent circle hole out of Blob A.
      float insideA = 1.0 - smoothstep(-aa, aa, a);
      float presA = uBlend.y > 0.5 ? uGlass.w : 0.0;
      float presB = uBlend.z > 0.5 ? uGlass.z : 0.0;
      float localGlassPresence = max(insideA * presA, mix(presA, presB, weightB));
      float effectiveGlassMask = glassMask * localGlassPresence;

      vec4 glassOut = vec4(0.0);
      if (effectiveGlassMask > 0.001) {
        // Saddle-safe SDF gradient
        const float ge = 1.0;
        float a1, b1, n1, a2, b2, n2, a3, b3, n3, a4, b4, n4;
        float gx = evalUnion(vPoint + vec2(ge, 0.0), a1, b1, n1) - evalUnion(vPoint - vec2(ge, 0.0), a2, b2, n2);
        float gy = evalUnion(vPoint + vec2(0.0, ge), a3, b3, n3) - evalUnion(vPoint - vec2(0.0, ge), a4, b4, n4);
        vec2 rawGrad = vec2(gx, gy) / (2.0 * ge);
        float gradLen = length(rawGrad);
        vec2 grad = gradLen > 1e-4 ? rawGrad / max(gradLen, 0.55) : vec2(0.0);
        vec2 rimDir = gradLen > 1e-4 ? rawGrad / gradLen : vec2(0.0, -1.0);

        float tint = uGlass.x;
        float isDark = uGlass.y;
        float depth = max(0.0, -d);

        // Dynamic Liquid Glass optical energy: 0 at exact rest endpoints (100% CSS parity),
        // smoothly active during flight and across the stretched Goo bridge neck!
        float energyB = uContentB.z;
        float energyA = uContentB.w;
        float localEnergy = clamp(mix(energyA, energyB, weightB) + neck * 0.75 * max(energyB, energyA), 0.0, 1.0);

        float activeMinSide = uBlend.z > 0.5
          ? min(min(uBoxB.z, uBoxB.w), uBlend.y > 0.5 ? min(uBoxA.z, uBoxA.w) : 1e4) * 2.0
          : min(uBoxA.z, uBoxA.w) * 2.0;
        float bevelW = clamp(activeMinSide * 0.34, 9.0, 20.0);
        float bevelT = 1.0 - smoothstep(0.0, bevelW, depth);
        float lensCurve = bevelT * bevelT * (2.0 - bevelT);

        vec2 bgUv = vPoint / uResolution;
        vec3 sampledBg;

        if (uRadii.w > 0.5) {
          if (localEnergy > 0.002) {
            // Live curved-bevel Snell refraction + subtle chromatic rim dispersion in motion
            float refractPx = mix(18.0, 9.0, tint) * lensCurve * localEnergy;
            vec2 refractUv = -grad * refractPx / uResolution;
            float chromaPx = mix(2.2, 0.8, tint) * bevelT * bevelT * localEnergy;
            vec2 chromaUv = -grad * chromaPx / uResolution;

            vec3 blurRef = vec3(
              texture(uTexBackdropBlur, clamp(bgUv + refractUv * 0.65 - chromaUv, 0.001, 0.999)).r,
              texture(uTexBackdropBlur, clamp(bgUv + refractUv * 0.65,            0.001, 0.999)).g,
              texture(uTexBackdropBlur, clamp(bgUv + refractUv * 0.65 + chromaUv, 0.001, 0.999)).b
            );
            vec3 sharpRef = vec3(
              texture(uTexBackdrop, clamp(bgUv + refractUv - chromaUv, 0.001, 0.999)).r,
              texture(uTexBackdrop, clamp(bgUv + refractUv,            0.001, 0.999)).g,
              texture(uTexBackdrop, clamp(bgUv + refractUv + chromaUv, 0.001, 0.999)).b
            );
            // Only let crisp refracted detail gleam right along the curved bevel during flight
            float bevelSharp = bevelT * bevelT * mix(0.32, 0.12, tint) * localEnergy;
            sampledBg = mix(blurRef, sharpRef, bevelSharp);
          } else {
            // Exact CSS rest parity: pure 22px Gaussian-diffused backdrop at exact bgUv
            sampledBg = texture(uTexBackdropBlur, clamp(bgUv, 0.001, 0.999)).rgb;
          }
        } else {
          sampledBg = isDark > 0.5 ? vec3(0.08, 0.10, 0.16) : vec3(0.92, 0.94, 0.97);
        }

        // Exact W3C CSS saturate(190%) applied to backdrop before fill & padding-box border
        float bgL = dot(sampledBg, LUMA_W);
        vec3 saturatedBg = clamp(vec3(bgL) + (sampledBg - vec3(bgL)) * 1.90, 0.0, 1.0);
        vec3 rgb = applyCssParityGlass(saturatedBg, tint, isDark, weightB);

        // Dynamic caustic rim shimmer only while moving / bridging goo
        if (localEnergy > 0.002) {
          float causticBand = smoothstep(0.0, 3.5, depth) * (1.0 - smoothstep(3.0, bevelW * 0.75, depth));
          vec3 causticTint = sampledBg - vec3(bgL);
          rgb += causticTint * causticBand * mix(0.22, 0.08, tint) * localEnergy;
        }

        // Exact 1px directional inset specular rim matching CSS box-shadow inside padding-box
        // (depth in 1.0 .. 2.0px, strictly inside the 1px border).
        float insetBand = smoothstep(0.85, 1.15, depth) * (1.0 - smoothstep(1.85, 2.15, depth));
        float topRimA = (isDark > 0.5 ? (0.42 - 0.14 * tint) : (0.88 - 0.22 * tint)) * smoothstep(0.2, 0.85, -rimDir.y);
        float leftRimA = (isDark > 0.5 ? 0.18 : 0.44) * smoothstep(0.2, 0.85, -rimDir.x);
        float botRimA = (isDark > 0.5 ? 0.14 : 0.32) * smoothstep(0.2, 0.85, rimDir.y);
        float restInset = max(topRimA, max(leftRimA, botRimA)) * insetBand;

        // Subtle liquid Fresnel sheen strictly along the stretched Goo neck while bridging
        // so the button and popover rims keep identical translucency from frame 0 to rest.
        float liquidSheen = 0.0;
        if (localEnergy > 0.002 && neck > 0.01) {
          float moveBand = smoothstep(0.65, 1.3, depth) * (1.0 - smoothstep(1.3, 3.2, depth));
          liquidSheen = neck * 0.28 * moveBand * localEnergy * (isDark > 0.5 ? 0.30 : 0.36);
        }
        rgb = mix(rgb, vec3(1.0), clamp(restInset + liquidSheen, 0.0, 0.90));

        // Exact 1px outer border with background-clip: padding-box:
        // Border composites over the blurred/saturated backdrop (NOT over fillCol).
        float outerBorder = 1.0 - smoothstep(0.75, 1.2, depth);
        vec3 borderCol = isDark > 0.5 ? vec3(0.0) : vec3(10.0, 16.0, 32.0) / 255.0;
        float borderAlpha = isDark > 0.5 ? 0.52 : (0.18 - 0.05 * tint);
        vec3 borderRgb = mix(saturatedBg, borderCol, borderAlpha);
        rgb = mix(rgb, borderRgb, outerBorder);

        // Foreground Content B (Menu Platter rows) aligned to physical pixel grid
        if (uBlend.z > 0.5 && uContentB.x > 0.001) {
          float cScale = max(uRestB.w, 0.12);
          vec2 contentSizeB = uRestB.xy * cScale;
          vec2 boxTopLeft = uBoxB.xy - uBoxB.zw;
          vec2 boxSize = uBoxB.zw * 2.0;
          vec2 originB = boxTopLeft + (boxSize - contentSizeB) * vec2(0.5, uRestB.z) - uTexShift.zw * cScale;
          vec2 uvB = (vPoint - originB) / max(contentSizeB, vec2(1.0));

          vec4 colB = sampleContentBlur(uTexTo, uvB, uContentB.y, contentSizeB);
          float clipB = (1.0 - smoothstep(-1.0, 0.4, b)) * smoothstep(0.5, 1.5, depth);
          if (uBlend.y > 0.5 && uRestA.z > 0.5) {
            clipB *= smoothstep(-2.0, 2.5, a);
          }
          float alphaB = colB.a * uContentB.x * clipB;
          vec3 premulB = colB.rgb * uContentB.x * clipB;
          rgb = premulB + rgb * (1.0 - alphaB);
        }

        // Foreground Content A (Trigger button icon + selected label + spinning chevron)
        if (uBlend.y > 0.5 && uRestA.z > 0.001) {
          vec2 sizeA = uRestA.xy * uRestA.w;
          vec2 originA = uBoxA.xy - sizeA * 0.5 - uTexShift.xy * uRestA.w;
          vec2 uvA = (vPoint - originA) / max(sizeA, vec2(1.0));
          if (uvA.x >= 0.0 && uvA.x <= 1.0 && uvA.y >= 0.0 && uvA.y <= 1.0) {
            vec4 colA = texture(uTexFrom, uvA);
            float clipA = (1.0 - smoothstep(-1.0, 0.5, a)) * smoothstep(0.5, 1.5, depth);
            float alphaA = colA.a * uRestA.z * clipA;
            vec3 premulA = colA.rgb * uRestA.z * clipA;
            rgb = premulA + rgb * (1.0 - alphaA);
          }
        }

        // Cast Blob B's downward dual elevation shadow onto Blob A ONLY when Blob B is
        // genuinely floating above Blob A (upward-flipped popover), never when overlapping/closing into A.
        if (uBlend.y > 0.5 && uBlend.z > 0.5 && weightB < 0.5 && uGlass.z > 0.01) {
          float aboveGap = (uBoxA.y - uBoxA.w) - (uBoxB.y + uBoxB.w);
          float aboveA = smoothstep(-2.0, 10.0, aboveGap);
          float detach = aboveA * (1.0 - neck) * (1.0 - weightB) * uGlass.z;
          if (detach > 0.001) {
            float sdB1 = sdSquircleBox(vPoint - vec2(0.0, 18.0), uBoxB, uRadii.y, uRadii.z) + 8.0;
            float sdB2 = sdSquircleBox(vPoint - vec2(0.0, 6.0),  uBoxB, uRadii.y, uRadii.z) + 4.0;
            float c1 = 1.0 / (1.0 + exp(1.702 * clamp(sdB1 / 22.0, -8.0, 8.0)));
            float c2 = 1.0 / (1.0 + exp(1.702 * clamp(sdB2 / 8.0,  -8.0, 8.0)));
            float aLg = (isDark > 0.5 ? 0.48 : 0.15) * c1 * (1.0 - smoothstep(48.0, 74.0, sdB1));
            float aSm = (isDark > 0.5 ? 0.32 : 0.08) * c2 * (1.0 - smoothstep(18.0, 28.0, sdB2));
            float castA = (1.0 - (1.0 - aLg) * (1.0 - aSm)) * detach;
            vec3 shColB = isDark > 0.5 ? vec3(0.0) : vec3(10.0, 15.0, 30.0) / 255.0;
            rgb = mix(rgb, shColB, castA);
          }
        }

        glassOut = vec4(rgb * effectiveGlassMask, effectiveGlassMask);
      }

      // Exact two-layer analytical CSS box-shadow parity with C1-continuous transition
      // between unified Goo shadow and independent detached shadows (zero mid-flight pop!).
      // Disabled during handoff dissolve because the live DOM shadow is already painted at 100%.
      vec4 shadowOut = vec4(0.0);
      if (uShadowScale > 0.001 && effectiveGlassMask < 0.999) {
        float aLgMax = uGlass.y > 0.5 ? 0.48 : 0.15;
        float aSmMax = uGlass.y > 0.5 ? 0.32 : 0.08;
        float bridgeT = (uBlend.y > 0.5 && uBlend.z > 0.5) ? smoothstep(0.0, 12.0, uBlend.x) : 0.0;

        // Detached independent CSS dual shadows (evaluated whenever bridgeT < 1)
        float saDetached = 0.0;
        if (bridgeT < 0.999) {
          float saA = 0.0;
          if (uBlend.y > 0.5 && presA > 0.001) {
            float sdA1 = sdSquircleBox(vPoint - vec2(0.0, 8.0), uBoxA, uRadii.x, uRadii.z) + 6.0;
            float sdA2 = sdSquircleBox(vPoint - vec2(0.0, 2.0), uBoxA, uRadii.x, uRadii.z) + 2.0;
            float c1 = 1.0 / (1.0 + exp(1.702 * clamp(sdA1 / 11.0, -8.0, 8.0)));
            float c2 = 1.0 / (1.0 + exp(1.702 * clamp(sdA2 / 3.0,  -8.0, 8.0)));
            float s1 = aLgMax * c1 * (1.0 - smoothstep(24.0, 38.0, sdA1));
            float s2 = aSmMax * c2 * (1.0 - smoothstep(7.0, 12.0, sdA2));
            saA = (1.0 - (1.0 - s1) * (1.0 - s2)) * presA;
          }
          float saB = 0.0;
          if (uBlend.z > 0.5 && presB > 0.001) {
            float sizeFadeB = smoothstep(22.0, 52.0, max(uBoxB.z, uBoxB.w) * 2.0);
            float sdB1 = sdSquircleBox(vPoint - vec2(0.0, 18.0), uBoxB, uRadii.y, uRadii.z) + 8.0;
            float sdB2 = sdSquircleBox(vPoint - vec2(0.0, 6.0),  uBoxB, uRadii.y, uRadii.z) + 4.0;
            float c1 = 1.0 / (1.0 + exp(1.702 * clamp(sdB1 / 22.0, -8.0, 8.0)));
            float c2 = 1.0 / (1.0 + exp(1.702 * clamp(sdB2 / 8.0,  -8.0, 8.0)));
            float s1 = aLgMax * c1 * (1.0 - smoothstep(48.0, 74.0, sdB1));
            float s2 = aSmMax * c2 * (1.0 - smoothstep(18.0, 28.0, sdB2));
            saB = (1.0 - (1.0 - s1) * (1.0 - s2)) * presB * sizeFadeB;
          }
          saDetached = 1.0 - (1.0 - saA) * (1.0 - saB);
        }

        // Unified Goo metaball dual shadow (evaluated whenever bridgeT > 0)
        float saUnified = 0.0;
        if (bridgeT > 0.001) {
          float offY1 = mix(8.0, 18.0, weightB);
          float spr1  = mix(6.0, 8.0, weightB);
          float sig1  = mix(11.0, 22.0, weightB);
          float offY2 = mix(2.0, 6.0, weightB);
          float spr2  = mix(2.0, 4.0, weightB);
          float sig2  = mix(3.0, 8.0, weightB);
          float t1, t2, t3;
          float sd1 = evalUnion(vPoint - vec2(0.0, offY1), t1, t2, t3) + spr1;
          float sd2 = evalUnion(vPoint - vec2(0.0, offY2), t1, t2, t3) + spr2;
          float c1 = 1.0 / (1.0 + exp(1.702 * clamp(sd1 / sig1, -8.0, 8.0)));
          float c2 = 1.0 / (1.0 + exp(1.702 * clamp(sd2 / sig2, -8.0, 8.0)));
          float sa1 = aLgMax * c1 * (1.0 - smoothstep(sig1 * 2.2, sig1 * 3.3, sd1));
          float sa2 = aSmMax * c2 * (1.0 - smoothstep(sig2 * 2.2, sig2 * 3.3, sd2));
          saUnified = (1.0 - (1.0 - sa1) * (1.0 - sa2)) * max(presA, presB);
        }

        float sa = mix(saDetached, saUnified, bridgeT) * (1.0 - effectiveGlassMask) * uShadowScale;
        vec3 shCol = uGlass.y > 0.5 ? vec3(0.0) : vec3(10.0, 15.0, 30.0) / 255.0;
        shadowOut = vec4(shCol * sa, sa);
      }

      vec4 finalCol = (glassOut + shadowOut) * groupOpacity;
      if (finalCol.a <= 0.001) discard;
      fragColor = finalCol;
    }
  `,
};

const SHADOW_PAD = 80;

export class GlassGooRenderer {
  constructor(pipeline) {
    this.pipeline = pipeline;
    this.program = null;
    this.loc = null;
    this.items = [];
    this.count = 0;
  }

  _ensureProgram() {
    if (this.program) return;
    const gl = this.pipeline.gl;
    const entry = this.pipeline._link("glassGoo", glassGooSources);
    this.pipeline._finalizeEntry(entry, false);
    this.program = entry.program;
    this.loc = {
      uResolution: gl.getUniformLocation(this.program, "uResolution"),
      uTime: gl.getUniformLocation(this.program, "uTime"),
      uRect: gl.getUniformLocation(this.program, "uRect"),
      uTexFrom: gl.getUniformLocation(this.program, "uTexFrom"),
      uTexTo: gl.getUniformLocation(this.program, "uTexTo"),
      uTexBackdrop: gl.getUniformLocation(this.program, "uTexBackdrop"),
      uTexBackdropBlur: gl.getUniformLocation(this.program, "uTexBackdropBlur"),
      uBoxA: gl.getUniformLocation(this.program, "uBoxA"),
      uBoxB: gl.getUniformLocation(this.program, "uBoxB"),
      uRadii: gl.getUniformLocation(this.program, "uRadii"),
      uBlend: gl.getUniformLocation(this.program, "uBlend"),
      uGlass: gl.getUniformLocation(this.program, "uGlass"),
      uContentB: gl.getUniformLocation(this.program, "uContentB"),
      uRestB: gl.getUniformLocation(this.program, "uRestB"),
      uRestA: gl.getUniformLocation(this.program, "uRestA"),
      uTexShift: gl.getUniformLocation(this.program, "uTexShift"),
      uShadowScale: gl.getUniformLocation(this.program, "uShadowScale"),
    };
    gl.useProgram(this.program);
    gl.uniform1i(this.loc.uTexFrom, 0);
    gl.uniform1i(this.loc.uTexTo, 1);
    gl.uniform1i(this.loc.uTexBackdrop, 2);
    gl.uniform1i(this.loc.uTexBackdropBlur, 3);
  }

  add(x, y, w, h, radius, texture, distance, opts) {
    const slot = (this.items[this.count] ??= {});
    this.count++;
    slot.x = x + w * 0.5;
    slot.y = y + h * 0.5;
    slot.w = w * 0.5;
    slot.h = h * 0.5;
    slot.r = Math.max(0, Math.min(radius, slot.w, slot.h));
    slot.texture = texture;
    slot.distance = Math.max(0, Number.isFinite(distance) ? distance : 0);
    slot.opts = opts;
  }

  draw(width, height, timeSec) {
    if (this.count === 0) return 0;
    this._ensureProgram();

    const groups = new Map();
    for (let i = 0; i < this.count; i++) {
      const it = this.items[i];
      const key = it.opts.group ?? 0;
      let pair = groups.get(key);
      if (!pair) {
        pair = { a: null, b: null };
        groups.set(key, pair);
      }
      if (it.opts.role === "trigger" || (!it.opts.role && !pair.a)) pair.a = it;
      else pair.b = it;
    }

    const gl = this.pipeline.gl;
    const loc = this.loc;
    gl.useProgram(this.program);
    gl.bindVertexArray(null);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform2f(loc.uResolution, width, height);
    gl.uniform1f(loc.uTime, timeSec);

    let draws = 0;
    for (const { a, b } of groups.values()) {
      const hasA = Boolean(a && a.w > 0.5 && a.h > 0.5 && (a.opts.glassAlpha ?? 1) > 0.001);
      const hasB = Boolean(b && b.w > 0.5 && b.h > 0.5 && (b.opts.glassAlpha ?? 1) > 0.001);
      if (!hasA && !hasB) continue;

      const meta = (b?.opts) || (a?.opts);
      const reach = hasA && hasB ? Math.min(a.distance, b.distance) : 0;
      const pad = Math.max(SHADOW_PAD, 2 * reach + 8);

      const minX = hasA && hasB ? Math.min(a.x - a.w, b.x - b.w) : (hasA ? a.x - a.w : b.x - b.w);
      const minY = hasA && hasB ? Math.min(a.y - a.h, b.y - b.h) : (hasA ? a.y - a.h : b.y - b.h);
      const maxX = hasA && hasB ? Math.max(a.x + a.w, b.x + b.w) : (hasA ? a.x + a.w : b.x + b.w);
      const maxY = hasA && hasB ? Math.max(a.y + a.h, b.y + b.h) : (hasA ? a.y + a.h : b.y + b.h);

      const rx = Math.max(0, minX - pad);
      const ry = Math.max(0, minY - pad);
      const rw = Math.min(width, maxX + pad) - rx;
      const rh = Math.min(height, maxY + pad + 18) - ry;
      if (rw <= 0 || rh <= 0) continue;

      gl.uniform4f(loc.uRect, rx, ry, rw, rh);
      gl.uniform4f(loc.uBoxA, hasA ? a.x : 0, hasA ? a.y : 0, hasA ? a.w : 1, hasA ? a.h : 1);
      gl.uniform4f(loc.uBoxB, hasB ? b.x : 0, hasB ? b.y : 0, hasB ? b.w : 1, hasB ? b.h : 1);

      const hasBackdrop = Boolean(meta.backdropTex && meta.backdropBlurTex);
      gl.uniform4f(
        loc.uRadii,
        hasA ? a.r : 0,
        hasB ? b.r : 0,
        meta.superellipse ?? 2.38,
        hasBackdrop ? 1 : 0,
      );
      gl.uniform4f(
        loc.uBlend,
        reach,
        hasA ? 1 : 0,
        hasB ? 1 : 0,
        meta.groupOpacity ?? 1,
      );
      gl.uniform4f(
        loc.uGlass,
        meta.tint ?? 0.5,
        meta.darkMode ? 1 : 0,
        hasB ? (b.opts.glassAlpha ?? 1) : 0,
        hasA ? (a.opts.glassAlpha ?? 1) : 0,
      );
      gl.uniform4f(
        loc.uContentB,
        hasB ? (b.opts.contentOpacity ?? 1) : 0,
        hasB ? (b.opts.contentBlur ?? 0) : 0,
        hasB ? (b.opts.motionEnergy ?? 0) : 0,
        hasA ? (a.opts.motionEnergy ?? 0) : 0,
      );
      gl.uniform4f(
        loc.uRestB,
        hasB ? (b.opts.restW ?? b.w * 2) : 1,
        hasB ? (b.opts.restH ?? b.h * 2) : 1,
        hasB ? (b.opts.anchorY ?? 0) : 0,
        hasB ? (b.opts.contentScale ?? 1) : 1,
      );
      gl.uniform4f(
        loc.uRestA,
        hasA ? (a.opts.restW ?? a.w * 2) : 1,
        hasA ? (a.opts.restH ?? a.h * 2) : 1,
        hasA ? (a.opts.contentOpacity ?? 1) : 0,
        hasA ? (a.opts.impactScale ?? 1) : 1,
      );
      gl.uniform4f(
        loc.uTexShift,
        hasA ? (a.opts.texShiftX ?? 0) : 0,
        hasA ? (a.opts.texShiftY ?? 0) : 0,
        hasB ? (b.opts.texShiftX ?? 0) : 0,
        hasB ? (b.opts.texShiftY ?? 0) : 0,
      );
      gl.uniform1f(loc.uShadowScale, meta.shadowScale ?? 1);

      const fallbackTex = hasA ? a.texture : b.texture;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, hasA ? a.texture : b.texture);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, hasB ? b.texture : a.texture);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, hasBackdrop ? meta.backdropTex : fallbackTex);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, hasBackdrop ? meta.backdropBlurTex : fallbackTex);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      draws++;
    }

    gl.activeTexture(gl.TEXTURE0);
    while (this.count) {
      const slot = this.items[--this.count];
      slot.texture = null;
      slot.opts = null;
    }
    return draws;
  }
}
