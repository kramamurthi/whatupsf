/**
 * Water — the bay and the ocean as translucent blue, over a faint seabed grid.
 *
 * Built from the cityscape's own terrain grid: wherever the ground is at sea level, there is
 * water. Shoreline cells fade out across the cell (each corner carries how wet it is), so the
 * coast is soft rather than stepped at the grid's 40m.
 *
 * Lit directly by the sun (sun.js), and nothing else: diffuse shading off moving ripples, a
 * lighter blue sheen at glancing angles, and a glint where the ripples catch the light. The
 * sheen and glint depend on the camera, so the water changes as a flight moves over it. The
 * seabed grid underneath is what makes the translucency read: visible through the water from
 * above, lost at a low angle.
 */

const SEABED_M = 14;          // seabed grid depth below the surface
const SEABED_STRIDE = 3;      // grid lines every third node (120m)

const VERTEX = `
    attribute float wet;
    varying vec3 vWorld;
    varying float vWet;
    varying float vDepth;
    void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        vWet = wet;
        vec4 mv = viewMatrix * world;
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
    }
`;

const FRAGMENT = `
    uniform vec3 uWater;
    uniform vec3 uSheen;
    uniform vec3 uLight;
    uniform vec3 uLightDir;
    uniform float uLightI;
    uniform float uTime;
    uniform float uOpacity;
    uniform float uFogNear;
    uniform float uFogFar;
    varying vec3 vWorld;
    varying float vWet;
    varying float vDepth;

    // Slope of a few travelling waves: enough to break up the glint, cheap enough for a phone.
    vec2 ripples(vec2 p, float t) {
        vec2 g = vec2(0.0);
        vec2 d1 = vec2(0.8, 0.6);    g += d1 * 0.07 * cos(dot(p, d1) * 0.085 + t * 1.1);
        vec2 d2 = vec2(-0.45, 0.9);  g += d2 * 0.05 * cos(dot(p, d2) * 0.16 + t * 1.7);
        vec2 d3 = vec2(0.97, -0.25); g += d3 * 0.035 * cos(dot(p, d3) * 0.37 + t * 2.4);
        vec2 d4 = vec2(-0.7, -0.7);  g += d4 * 0.02 * cos(dot(p, d4) * 0.9 + t * 3.1);
        return g;
    }

    void main() {
        vec3 n = normalize(vec3(-ripples(vWorld.xy, uTime), 1.0));
        vec3 v = normalize(cameraPosition - vWorld);
        float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
        float diffuse = max(dot(n, uLightDir), 0.0);
        float glint = pow(max(dot(reflect(-v, n), uLightDir), 0.0), 180.0) * uLightI;

        vec3 colour = uWater * (0.55 + 0.45 * diffuse * uLightI);
        colour = mix(colour, uSheen, fresnel * 0.8) + uLight * glint * 1.3;
        float alpha = clamp(mix(0.55, 0.95, fresnel) + glint, 0.0, 1.0);
        float fog = 1.0 - smoothstep(uFogNear, uFogFar, vDepth);
        gl_FragColor = vec4(colour, alpha * vWet * fog * uOpacity);
    }
`;

export class Water {
    /** @param {Cityscape} city */
    constructor(THREE, city) {
        this.THREE = THREE;
        this.city = city;
        this.uniforms = {
            uWater: { value: new THREE.Color() },
            uSheen: { value: new THREE.Color() },
            uLight: { value: new THREE.Color() },
            uLightDir: { value: new THREE.Vector3(0, 0, 1) },
            uLightI: { value: 0 },
            uTime: { value: 0 },
            uOpacity: { value: 0 },
            uFogNear: { value: 1e9 },
            uFogFar: { value: 2e9 },
        };
        const material = new THREE.ShaderMaterial({
            uniforms: this.uniforms,
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            transparent: true,
            depthWrite: false,
            fog: false,
        });
        this.mesh = new THREE.Mesh(this.surface(), material);
        // Under the line work, over the seabed.
        this.mesh.renderOrder = -1;
        this.mesh.frustumCulled = false;
    }

    wetAt(i, j) {
        return this.city.grid[j * this.city.nx + i] <= this.city.waterLevel;
    }

    /** Quads over every cell with any water in it; open water merged into long strips. */
    surface() {
        const { nx, ny, gx0, gy0, step } = this.city;
        const pos = [];
        const wet = [];
        const quad = (x0, y0, x1, y1, w00, w10, w11, w01) => {
            pos.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0);
            wet.push(w00, w10, w11, w00, w11, w01);
        };
        for (let j = 0; j + 1 < ny; j++) {
            const y0 = gy0 + j * step;
            const y1 = y0 + step;
            let i = 0;
            while (i + 1 < nx) {
                const c = [this.wetAt(i, j), this.wetAt(i + 1, j), this.wetAt(i + 1, j + 1), this.wetAt(i, j + 1)];
                if (c.every(Boolean)) {
                    let end = i + 1;
                    while (end + 1 < nx && this.wetAt(end + 1, j) && this.wetAt(end + 1, j + 1)) end++;
                    quad(gx0 + i * step, y0, gx0 + end * step, y1, 1, 1, 1, 1);
                    i = end;
                } else {
                    if (c.some(Boolean)) quad(gx0 + i * step, y0, gx0 + (i + 1) * step, y1, ...c.map(Number));
                    i++;
                }
            }
        }
        const T = this.THREE;
        const geometry = new T.BufferGeometry();
        geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
        geometry.setAttribute('wet', new T.Float32BufferAttribute(wet, 1));
        return geometry;
    }

    /**
     * The seabed as grid lines, in the same (position, base) format as the rest of the line
     * work so it can share its material.
     */
    seabedLines() {
        const { nx, ny, gx0, gy0, step } = this.city;
        const pos = [];
        const node = (i, j) => pos.push(gx0 + i * step, gy0 + j * step, -SEABED_M);
        const seg = (i0, j0, i1, j1) => {
            if (!this.wetAt(i0, j0) || !this.wetAt(i1, j1)) return;
            node(i0, j0);
            node(i1, j1);
        };
        for (let j = 0; j < ny; j += SEABED_STRIDE) for (let i = 0; i + 1 < nx; i++) seg(i, j, i + 1, j);
        for (let i = 0; i < nx; i += SEABED_STRIDE) for (let j = 0; j + 1 < ny; j++) seg(i, j, i, j + 1);
        return { position: Float32Array.from(pos), base: new Float32Array(pos.length / 3) };
    }

    /** Per-frame state: the sun's light, the clock for the ripples, opacity and haze. */
    update(light, { time, opacity, fogNear, fogFar }) {
        const u = this.uniforms;
        u.uWater.value.setRGB(...light.water);
        u.uSheen.value.setRGB(...light.sheen);
        u.uLight.value.setRGB(...light.color);
        u.uLightDir.value.set(...light.direction);
        u.uLightI.value = light.intensity;
        u.uTime.value = time;
        u.uOpacity.value = opacity;
        u.uFogNear.value = fogNear;
        u.uFogFar.value = fogFar;
    }
}
