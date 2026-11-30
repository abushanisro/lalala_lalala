"use client";

import { ContactShadows, OrbitControls } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";

import { Home, Loader2 } from "@/components/ui/icons";
import { fitCameraToBox, type Box3Like } from "@/lib/geometry/camera-fit";

/** A look is kept at up to 40 MB (backend look-models/look-model.ts); a file beyond that is not one we stored. */
const MAX_GLB_BYTES = 40 * 1024 * 1024;
/** A CAD preview's mesh is at most 100 MB (backend step-converter.service.ts MAX_MESH_BYTES). */
const MAX_STL_BYTES = 100 * 1024 * 1024;
/**
 * One matte grey clay for every look, whatever texture the model that made it painted: the look shows a shape, not a finish. A shiny
 * metal's reflections hide the form and make the soft bumps of a generated mesh read as real detail; clay shows the shape as it is.
 */
const CLAY = { color: "#a3aab3", metalness: 0.05, roughness: 0.7 } as const;
/** How much of its light the clay takes from the room around it: the rest comes from the studio lights, so each face keeps its own shade. */
const ROOM_LIGHT = 0.35;
/** The shared camera fit leaves room for labels around a model; a look has none, so the camera stands this much nearer. */
const NEARER = 0.62;

interface Loaded { object: THREE.Group | null; bounds: Box3Like | null; loading: boolean; error: string | null }

/**
 * A part's look: the mesh an open image-to-3D model made from the part's picture, shaded smooth in one matte clay on a soft shadow, to turn and
 * zoom. It is its own small viewer: the app's main viewer shows the costed solid and lights up its faces, which a look does not have.
 * Nothing is measured here.
 */
export function LookViewer({ url, format = 'glb', bytes }: {
  url: string; /** A look is a GLB; a CAD file's preview mesh is a binary STL (cad-previews), Z up. */ format?: 'glb' | 'stl';
  /** The mesh itself, when the page already holds it (a preview made in this tab): it is not fetched, and `url` only names it. */
  bytes?: ArrayBuffer;
}) {
  const look = useLook(url, format, bytes);
  const [nonce, setNonce] = useState(0);
  return (
    <div className="relative h-full w-full bg-linear-to-b from-[#eef0f3] to-[#c9ced6]" data-testid="look-viewer">
      <button type="button" title="Home: fit the whole part" aria-label="Home: fit the whole part" onClick={() => { setNonce(n => n + 1); }}
        className="absolute left-2 top-2 z-10 rounded border border-border bg-background/90 p-1.5 text-foreground shadow-xs hover:bg-accent">
        <Home className="h-4 w-4" />
      </button>
      {look.loading && <Status text="Loading the 3D look" busy />}
      {look.error && <Status text={look.error} />}
      {look.object && (
        <Canvas dpr={[1, 2]} camera={{ fov: 40 }} gl={{ antialias: true, alpha: true }}>
          <Surroundings />
          {/*
            A studio: the key light mostly overhead and off to one side (not behind the camera, where every face it sees would be lit
            alike), a low fill from the right, and a rim from behind: the top, the sides and the front each take their own shade.
          */}
          <directionalLight position={[1.2, 4, -1.2]} intensity={1.6} />
          <directionalLight position={[3, 0.6, 0.5]} intensity={0.45} />
          <directionalLight position={[-2, 1, -3]} intensity={0.2} />
          <primitive object={look.object} />
          {look.bounds && <Ground bounds={look.bounds} />}
          <CameraRig bounds={look.bounds} nonce={nonce} />
          <OrbitControls makeDefault enableDamping />
        </Canvas>
      )}
    </div>
  );
}

function Status({ text, busy = false }: { text: string; busy?: boolean }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
      {busy && <Loader2 className="h-5 w-5 animate-spin" />}
      <p>{text}</p>
    </div>
  );
}

/** A plain lit room for the clay to take its soft light from, made in the browser (no file is fetched for it). */
function Surroundings() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const maker = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const target = maker.fromScene(room, 0.04);
    scene.environment = target.texture;
    scene.environmentIntensity = ROOM_LIGHT;
    return () => {
      scene.environment = null;
      scene.environmentIntensity = 1;
      target.dispose();
      room.dispose();
      maker.dispose();
    };
  }, [gl, scene]);
  return null;
}

/** A soft shadow under the part, on the plane it stands on, so it reads as an object on a surface and not one floating in space. */
function Ground({ bounds }: { bounds: Box3Like }) {
  const [minX, minY, minZ] = bounds.min, [maxX, , maxZ] = bounds.max;
  const span = Math.max(maxX - minX, maxZ - minZ) * 1.6;
  return <ContactShadows position={[(minX + maxX) / 2, minY - span * 0.002, (minZ + maxZ) / 2]} scale={span} far={span * 0.5} blur={2.4} opacity={0.38} resolution={512} frames={1} />;
}

function CameraRig({ bounds, nonce }: { bounds: Box3Like | null; nonce: number }) {
  const camera = useThree(state => state.camera);
  const controls = useThree(state => state.controls) as { target: THREE.Vector3; update: () => void } | null;
  useEffect(() => {
    if (!bounds || !(camera instanceof THREE.PerspectiveCamera)) return;
    const fit = fitCameraToBox(bounds, camera.fov);
    if (!fit) return;
    camera.position.set(fit.center[0] + (fit.position[0] - fit.center[0]) * NEARER, fit.center[1] + (fit.position[1] - fit.center[1]) * NEARER, fit.center[2] + (fit.position[2] - fit.center[2]) * NEARER);
    camera.near = fit.near;
    camera.far = fit.far;
    camera.updateProjectionMatrix();
    controls?.target.set(...fit.center);
    controls?.update();
  }, [bounds, nonce, camera, controls]);
  return null;
}

function dispose(root: THREE.Object3D): void {
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    node.geometry.dispose();
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) material.dispose();
  });
}

/** A binary STL as a scene: CAD is Z up and the viewer Y up, so the part is turned to stand as it was drawn. */
function stlScene(buffer: ArrayBuffer): THREE.Group {
  const geometry = new STLLoader().parse(buffer);
  geometry.computeVertexNormals();
  const scene = new THREE.Group();
  const holder = new THREE.Group();
  holder.rotation.x = -Math.PI / 2;
  holder.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
  scene.add(holder);
  return scene;
}

/** The mesh at the link, read once per file: the link's own address names the file, so a fresh signature of it loads nothing again. */
function useLook(url: string, format: 'glb' | 'stl', bytes?: ArrayBuffer): Loaded {
  const [state, setState] = useState<Loaded>({ object: null, bounds: null, loading: true, error: null });
  const file = useMemo(() => { try { return new URL(url, "http://local").pathname; } catch { return url; } }, [url]);
  useEffect(() => {
    let cancelled = false;
    let loaded: THREE.Group | null = null;
    setState({ object: null, bounds: null, loading: true, error: null });
    void (async () => {
      try {
        let buffer = bytes;
        if (!buffer) {
          const response = await fetch(url);
          if (!response.ok) throw new Error(`The 3D look could not be fetched (${response.status}).`);
          buffer = await response.arrayBuffer();
        }
        if (buffer.byteLength > (format === 'stl' ? MAX_STL_BYTES : MAX_GLB_BYTES)) throw new Error("The 3D model is larger than expected.");
        const gltf = format === 'stl' ? { scene: stlScene(buffer) } : await new GLTFLoader().parseAsync(buffer, "");
        const clay = new THREE.MeshStandardMaterial(CLAY);
        gltf.scene.traverse(node => {
          if (!(node instanceof THREE.Mesh)) return;
          const geometry = node.geometry as THREE.BufferGeometry;
          if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
          for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
            for (const value of Object.values(material as unknown as Record<string, unknown>)) if (value instanceof THREE.Texture) value.dispose();
            (material as THREE.Material).dispose();
          }
          node.material = clay;
        });
        gltf.scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(gltf.scene);
        if (cancelled) {
          dispose(gltf.scene);
          return;
        }
        if (box.isEmpty()) throw new Error("The 3D look has no shape to show.");
        loaded = gltf.scene;
        setState({ object: gltf.scene, bounds: { min: box.min.toArray(), max: box.max.toArray() }, loading: false, error: null });
      } catch (error) {
        if (!cancelled) setState({ object: null, bounds: null, loading: false, error: error instanceof Error ? error.message : "The 3D look could not be loaded." });
      }
    })();
    return () => {
      cancelled = true;
      if (loaded) dispose(loaded);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the file, not the link: a new signature of the same file is the same mesh
  }, [file, bytes]);
  return state;
}
