import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const IVORY_GLAZE = new THREE.Color('#EFE9DA');
const SAGE_GLAZE = new THREE.Color('#6E8671');

/** Bowl wall profile, outside then inside (x = radius, y = height). Index RIM splits the glazes. */
const BOWL: [number, number][] = [
  [0, 0], [0.5, 0], [0.56, 0.02], [0.57, 0.06], [0.74, 0.13], [0.98, 0.34], [1.1, 0.58], [1.15, 0.72],
  [1.14, 0.755], [1.1, 0.75],
  [1.06, 0.68], [0.95, 0.42], [0.7, 0.21], [0.32, 0.13], [0, 0.12],
];
const RIM = 8;
const PLATE: [number, number][] = [
  [0, 0], [1.05, 0], [1.1, 0.035], [1.18, 0.06], [1.7, 0.13], [1.96, 0.21], [2.0, 0.235], [1.97, 0.25], [1.68, 0.165], [1.16, 0.1], [0, 0.09],
];

function lathe(profile: [number, number][], segments = 112) {
  return new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), segments);
}

function curryLeaf() {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(0.07, 0.06, 0.08, 0.2, 0, 0.32);
  s.bezierCurveTo(-0.08, 0.2, -0.07, 0.06, 0, 0);
  const g = new THREE.ShapeGeometry(s, 16);
  g.rotateX(-Math.PI / 2);
  return g;
}

/**
 * A glazed stoneware bowl of curry on a plate, lit like a studio food shot. Turns slowly and
 * leans a little toward the pointer. Renders only while on screen; one still frame for reduced motion.
 */
export default function PlateScene({ still = false, onReady }: { still?: boolean; onReady?: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.setAttribute('aria-hidden', 'true');
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.55;

    const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 50);
    camera.position.set(0, 4.6, 5.9);
    camera.lookAt(0, 0.3, 0);

    scene.add(new THREE.HemisphereLight('#fffdf5', '#b8c2ad', 0.55));
    const sun = new THREE.DirectionalLight('#fff1dc', 2.4);
    sun.position.set(3.2, 5.5, 2.4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -3; sun.shadow.camera.right = 3; sun.shadow.camera.top = 3; sun.shadow.camera.bottom = -3;
    sun.shadow.bias = -0.0004;
    sun.shadow.radius = 4;
    scene.add(sun);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.ShadowMaterial({ opacity: 0.14 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const group = new THREE.Group();
    scene.add(group);

    const plate = new THREE.Mesh(
      lathe(PLATE),
      new THREE.MeshPhysicalMaterial({ color: '#F2EFE6', roughness: 0.34, clearcoat: 0.55, clearcoatRoughness: 0.28, side: THREE.DoubleSide }),
    );
    plate.castShadow = plate.receiveShadow = true;
    group.add(plate);

    const bowlGeo = lathe(BOWL);
    // Sage glaze outside, ivory inside: colour per profile point, repeated around the lathe.
    const vertexCount = bowlGeo.getAttribute('position').count;
    const colors = new Float32Array(vertexCount * 3);
    for (let v = 0; v < vertexCount; v++) {
      const c = v % BOWL.length <= RIM ? SAGE_GLAZE : IVORY_GLAZE;
      colors.set([c.r, c.g, c.b], v * 3);
    }
    bowlGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const bowl = new THREE.Mesh(
      bowlGeo,
      new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.4, clearcoat: 0.7, clearcoatRoughness: 0.22, side: THREE.DoubleSide }),
    );
    bowl.position.y = 0.09;
    bowl.castShadow = bowl.receiveShadow = true;
    group.add(bowl);

    const texture = new THREE.TextureLoader().load('/media/curry-surface.jpg', () => {
      draw();
      readyRef.current?.();
    });
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const curry = new THREE.Mesh(
      new THREE.CircleGeometry(1.0, 96),
      new THREE.MeshPhysicalMaterial({ map: texture, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.18 }),
    );
    curry.rotation.x = -Math.PI / 2;
    curry.position.y = 0.09 + 0.5;
    curry.receiveShadow = true;
    group.add(curry);

    const leafGeo = curryLeaf();
    const leafMat = new THREE.MeshStandardMaterial({ color: '#3F5A3B', roughness: 0.5, side: THREE.DoubleSide });
    for (const [x, z, r] of [[1.45, 0.55, 0.4], [1.55, 0.2, 1.1], [-1.35, -0.9, 2.6]] as const) {
      const leaf = new THREE.Mesh(leafGeo, leafMat);
      leaf.position.set(x, 0.11 + Math.hypot(x, z) * 0.035, z);
      leaf.rotation.set(0.12, r, 0);
      leaf.castShadow = true;
      group.add(leaf);
    }
    const podGeo = new THREE.SphereGeometry(1, 20, 14);
    const podMat = new THREE.MeshStandardMaterial({ color: '#8C9A5E', roughness: 0.75 });
    for (const [x, z, r] of [[-1.5, 0.45, 0.3], [-1.38, 0.72, 1.4], [1.2, -1.2, 2.2]] as const) {
      const pod = new THREE.Mesh(podGeo, podMat);
      pod.scale.set(0.085, 0.05, 0.05);
      pod.position.set(x, 0.12 + Math.hypot(x, z) * 0.035, z);
      pod.rotation.y = r;
      pod.castShadow = true;
      group.add(pod);
    }
    group.rotation.y = -0.5;

    const resize = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      draw();
    };
    function draw() {
      renderer.render(scene, camera);
    }

    const pointer = { x: 0, y: 0 };
    const onPointer = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
      pointer.y = ((e.clientY - r.top) / r.height) * 2 - 1;
    };
    const onLeave = () => { pointer.x = 0; pointer.y = 0; };

    let raf = 0;
    let running = false;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      group.rotation.y += dt * 0.07;
      group.rotation.x += (pointer.y * 0.07 - group.rotation.x) * 0.06;
      group.rotation.z += (-pointer.x * 0.05 - group.rotation.z) * 0.06;
      draw();
      raf = requestAnimationFrame(tick);
    };
    const start = () => {
      if (running || still || document.hidden) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const stop = () => { running = false; cancelAnimationFrame(raf); };

    const ro = new ResizeObserver(resize);
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => (e?.isIntersecting ? start() : stop()), { threshold: 0.01 });
    io.observe(el);
    const onVis = () => (document.hidden ? stop() : start());
    document.addEventListener('visibilitychange', onVis);
    if (!still) {
      el.addEventListener('pointermove', onPointer);
      el.addEventListener('pointerleave', onLeave);
    }
    resize();

    return () => {
      stop();
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      el.removeEventListener('pointermove', onPointer);
      el.removeEventListener('pointerleave', onLeave);
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          for (const m of [o.material].flat()) m.dispose();
        }
      });
      texture.dispose();
      env.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [still]);

  return <div ref={host} className="absolute inset-0" />;
}
