import * as THREE from 'three';

/** Poly Haven CC0 PBR textures (public/textures/city, 512 px WebP; see public/models/city/manifest.json). */
const BASE = `${import.meta.env.BASE_URL}textures/city/`;
const loader = new THREE.TextureLoader();
const cache = new Map<string, THREE.Texture>();

function tex(name: string, srgb: boolean, anisotropy: number): THREE.Texture {
  const key = `${name}|${anisotropy}`;
  let t = cache.get(key);
  if (!t) {
    t = loader.load(BASE + name);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = anisotropy;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    cache.set(key, t);
  }
  return t;
}

export interface PbrOptions {
  color?: THREE.ColorRepresentation;
  normalScale?: number;
  roughness?: number;
  vertexColors?: boolean;
  polygonOffset?: number;
}

/** A physically based material from one Poly Haven texture set (colour, OpenGL normal, roughness). */
export function pbr(id: string, anisotropy: number, o: PbrOptions = {}): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    map: tex(`${id}_diff.webp`, true, anisotropy),
    normalMap: tex(`${id}_nor.webp`, false, anisotropy),
    roughnessMap: tex(`${id}_rough.webp`, false, anisotropy),
    roughness: o.roughness ?? 1,
    metalness: 0,
    color: o.color ?? 0xffffff,
    vertexColors: o.vertexColors ?? false,
  });
  const ns = o.normalScale ?? 1;
  m.normalScale.set(ns, ns);
  if (o.polygonOffset) {
    m.polygonOffset = true;
    m.polygonOffsetFactor = o.polygonOffset;
    m.polygonOffsetUnits = o.polygonOffset;
  }
  return m;
}

export function disposeTextures() {
  for (const t of cache.values()) t.dispose();
  cache.clear();
}
