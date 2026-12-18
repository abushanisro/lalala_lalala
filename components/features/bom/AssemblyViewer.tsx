'use client';

import { OrbitControls } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type ComponentRef } from 'react';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';

import { Button } from '@/components/ui/button';
import {
  Box,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Layers3,
  Loader2,
  RotateCcw,
} from '@/components/ui/icons';
import { apiClient } from '@/lib/api/client';
import { useBOMItems, type BOMItem } from '@/lib/api/hooks/useBOMItems';
import { explodeOffsets, type Vec3 } from '@/lib/bom/assembly-explode';
import { instanceMatrices, type Matrix16 } from '@/lib/bom/assembly-placements';
import {
  ancestorChain,
  buildTree,
  groupedParts,
  modelIdsUnder,
  selectionFor,
  type TreeNode,
} from '@/lib/bom/assembly-tree';

import { AssemblySpecifications } from './AssemblySpecifications';

type Node = TreeNode<BOMItem>;

interface Models {
  status: 'loading' | 'ready';
  geometries: ReadonlyMap<string, THREE.BufferGeometry>;
  failed: number;
}

function useModels(parts: readonly Node[]): Models {
  const key = parts.map((part) => `${part.id}=${part.file3dPath ?? ''}`).join(',');
  const [models, setModels] = useState<Models>({
    status: 'loading',
    geometries: new Map(),
    failed: 0,
  });

  useEffect(() => {
    let cancelled = false;
    const loader = new STLLoader();
    setModels({ status: 'loading', geometries: new Map(), failed: 0 });
    void Promise.all(
      parts.map(async (part) => {
        try {
          if (!/\.stl$/i.test(part.file3dPath ?? '')) return null;
          const signed = await apiClient.get<{ url: string }>(
            `/bom-items/${part.id}/file-url/3d`,
            { silent: true },
          );
          if (!signed) return null;
          const geometry = await loader.loadAsync(signed.url);
          geometry.computeVertexNormals();
          geometry.computeBoundingBox();
          return [part.id, geometry] as const;
        } catch {
          return null;
        }
      }),
    ).then((loaded) => {
      const found = loaded.flatMap((entry) => (entry ? [entry] : []));
      if (cancelled) {
        found.forEach(([, geometry]) => {
          geometry.dispose();
        });
        return;
      }
      setModels({
        status: 'ready',
        geometries: new Map(found),
        failed: parts.length - found.length,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () => () => {
      models.geometries.forEach((geometry) => {
        geometry.dispose();
      });
    },
    [models],
  );
  return models;
}

const colourOf = (group: number, partInGroup: number): THREE.Color =>
  new THREE.Color().setHSL(
    ((group * 67) % 360) / 360,
    0.38,
    0.6 + ((partInGroup % 3) - 1) * 0.07,
  );

interface PartViewProps {
  geometry: THREE.BufferGeometry;
  colour: THREE.Color;
  placement: THREE.Matrix4;
  offset: Vec3;
  state: 'normal' | 'selected' | 'dimmed';
  onPick: () => void;
}

function PartView({ geometry, colour, placement, offset, state, onPick }: PartViewProps) {
  const matrix = useMemo(
    () =>
      new THREE.Matrix4()
        .makeTranslation(offset[0], offset[1], offset[2])
        .multiply(placement),
    [placement, offset],
  );
  return (
    <mesh
      geometry={geometry}
      matrixAutoUpdate={false}
      matrix={matrix}
      onClick={(e) => {
        e.stopPropagation();
        onPick();
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={() => {
        document.body.style.cursor = '';
      }}
    >
      <meshStandardMaterial
        color={colour}
        metalness={0.2}
        roughness={0.45}
        side={THREE.DoubleSide}
        transparent={state === 'dimmed'}
        opacity={state === 'dimmed' ? 0.16 : 1}
        depthWrite={state !== 'dimmed'}
        emissive={state === 'selected' ? colour : '#000000'}
        emissiveIntensity={state === 'selected' ? 0.18 : 0}
      />
    </mesh>
  );
}

interface Focus {
  centre: THREE.Vector3;
  size: number;
}

function FocusRig({ focus, home }: { focus: Focus | null; home: Focus }) {
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls) as ComponentRef<
    typeof OrbitControls
  > | null;
  useEffect(() => {
    if (!controls) return;
    const to = focus ?? home;
    const direction = camera.position.clone().sub(controls.target);
    if (direction.lengthSq() === 0) direction.set(1, 0.7, 1.2);
    direction.normalize();
    const distance = Math.max(to.size, 1e-3) * (focus ? 2.6 : 1);
    controls.target.copy(to.centre);
    camera.position.copy(to.centre).addScaledVector(direction, distance);
    controls.update();
  }, [focus, home, camera, controls]);
  return null;
}

export interface AssemblyViewerProps {
  bomId: string;
  assemblyId: string;
  highlightedIds?: readonly string[] | undefined;
  onPickPart?: ((itemIds: readonly string[]) => void) | undefined;
}

export function AssemblyViewer({
  bomId,
  assemblyId,
  highlightedIds,
  onPickPart,
}: AssemblyViewerProps) {
  const router = useRouter();
  const { id: projectId } = useParams<{ id: string }>();
  const { data } = useBOMItems(bomId);
  const tree = useMemo(
    () =>
      buildTree(
        (data?.items ?? []).filter((i) => i.itemType !== 'specification'),
        assemblyId,
      ),
    [data, assemblyId],
  );
  const specs = useMemo(
    () =>
      (data?.items ?? []).filter(
        (i) => i.itemType === 'specification' && i.parentItemId === assemblyId,
      ),
    [data, assemblyId],
  );
  const grouped = useMemo(() => (tree ? groupedParts(tree) : []), [tree]);
  const models = useModels(useMemo(() => grouped.map((g) => g.part), [grouped]));
  const [explode, setExplode] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => {
    setClosed((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const drawn = useMemo(() => {
    const groups = new Map<string, number>();
    const inGroup = new Map<string, number>();
    return grouped.flatMap((g) => {
      const geometry = models.geometries.get(g.part.id);
      if (!geometry || !tree) return [];
      const group = groups.get(g.groupId) ?? groups.size;
      groups.set(g.groupId, group);
      const n = inGroup.get(g.groupId) ?? 0;
      inGroup.set(g.groupId, n + 1);
      const colour = colourOf(group, n);
      return instanceMatrices(tree, g.part.id).map((m: Matrix16, i) => {
        const placement = new THREE.Matrix4().set(
          ...(m as [
            number,
            number,
            number,
            number,
            number,
            number,
            number,
            number,
            number,
            number,
            number,
            number,
            number,
            number,
            number,
            number,
          ]),
        );
        const box = (geometry.boundingBox ?? new THREE.Box3())
          .clone()
          .applyMatrix4(placement);
        const c = box.getCenter(new THREE.Vector3());
        return {
          id: g.part.id,
          key: `${g.part.id}#${i.toString()}`,
          groupId: g.groupId,
          geometry,
          placement,
          box,
          centre: [c.x, c.y, c.z] as Vec3,
          colour,
        };
      });
    });
  }, [grouped, models, tree]);
  const offsets = useMemo(
    () =>
      explodeOffsets(
        drawn.map((d) => ({ id: d.key, groupId: d.groupId, center: d.centre })),
        explode,
      ),
    [drawn, explode],
  );
  const partCount = useMemo(() => new Set(drawn.map((d) => d.id)).size, [drawn]);

  const frame = useMemo(() => {
    const box = new THREE.Box3();
    drawn.forEach((d) => {
      box.union(d.box);
    });
    return {
      centre: box.getCenter(new THREE.Vector3()),
      diagonal: box.isEmpty() ? 1 : box.getSize(new THREE.Vector3()).length(),
    };
  }, [drawn]);

  const toScene = (v: THREE.Vector3) =>
    new THREE.Vector3(
      v.x - frame.centre.x,
      v.z - frame.centre.z,
      -(v.y - frame.centre.y),
    );
  const home = useMemo<Focus>(
    () => ({ centre: new THREE.Vector3(), size: frame.diagonal * 1.05 }),
    [frame],
  );
  const focus = useMemo<Focus | null>(() => {
    if (selected.size === 0) return null;
    const box = new THREE.Box3();
    drawn.forEach((d) => {
      if (!selected.has(d.id)) return;
      const [x, y, z] = offsets.get(d.key) ?? [0, 0, 0];
      box.union(d.box.clone().translate(new THREE.Vector3(x, y, z)));
    });
    if (box.isEmpty()) return null;
    return {
      centre: toScene(box.getCenter(new THREE.Vector3())),
      size: box.getSize(new THREE.Vector3()).length(),
    };
  }, [selected, drawn, offsets, frame]); // eslint-disable-line react-hooks/exhaustive-deps

  const highlightKey = highlightedIds?.join(',');
  useEffect(() => {
    if (highlightedIds === undefined || !tree) return;
    setSelected(new Set(selectionFor(tree, highlightedIds)));
  }, [highlightKey, tree]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (ids: readonly string[]) => {
    setSelected(new Set(ids));
  };
  const stateOf = (id: string): PartViewProps['state'] =>
    selected.size === 0 ? 'normal' : selected.has(id) ? 'selected' : 'dimmed';
  const [soleId] = selected.size === 1 ? [...selected] : [];
  const only = tree && soleId ? findNode(tree, soleId) : null;

  const specPanel = (
    <AssemblySpecifications
      specs={specs}
      onOpenSpecification={(id) => {
        router.push(
          `/projects/${projectId}/bom/${bomId}/items/${id}/manufacturing-intelligence`,
        );
      }}
    />
  );
  const withSpecs = (message: React.ReactNode) => (
    <div className="relative h-full w-full">
      {message}
      {specs.length > 0 && <div className="absolute left-2 top-2 w-56">{specPanel}</div>}
    </div>
  );
  if (!tree)
    return withSpecs(
      <Message
        icon={<Loader2 className="h-5 w-5 animate-spin" />}
        text="Loading assembly…"
      />,
    );
  if (grouped.length === 0)
    return withSpecs(
      <Message
        icon={<Box className="h-8 w-8 opacity-30" />}
        text="No part below this assembly has a 3D model."
      />,
    );
  if (models.status === 'loading')
    return withSpecs(
      <Message
        icon={<Loader2 className="h-5 w-5 animate-spin" />}
        text={`Loading ${grouped.length} models…`}
      />,
    );
  if (drawn.length === 0)
    return withSpecs(
      <Message
        icon={<Box className="h-8 w-8 opacity-30" />}
        text="The models below this assembly could not be loaded."
      />,
    );

  return (
    <div className="relative h-full min-h-[360px] w-full overflow-hidden rounded-lg">
      <Canvas
        camera={{
          position: [frame.diagonal * 0.6, frame.diagonal * 0.4, frame.diagonal * 0.75],
          fov: 35,
          near: frame.diagonal / 20000,
          far: frame.diagonal * 50,
        }}
        gl={{ antialias: true, alpha: true }}
        onPointerMissed={() => {
          choose([]);
        }}
      >
        <ambientLight intensity={0.6} />
        <directionalLight
          position={[frame.diagonal, frame.diagonal, frame.diagonal * 0.5]}
          intensity={1.2}
        />
        <directionalLight
          position={[-frame.diagonal, -frame.diagonal * 0.5, -frame.diagonal]}
          intensity={0.4}
        />
        <hemisphereLight args={['#ffffff', '#444444', 0.6]} />
        <group rotation={[-Math.PI / 2, 0, 0]}>
          <group position={[-frame.centre.x, -frame.centre.y, -frame.centre.z]}>
            {drawn.map((d) => (
              <PartView
                key={d.key}
                geometry={d.geometry}
                colour={d.colour}
                placement={d.placement}
                offset={offsets.get(d.key) ?? [0, 0, 0]}
                state={stateOf(d.id)}
                onPick={() => {
                  choose([d.id]);
                  onPickPart?.(ancestorChain(tree, d.id));
                }}
              />
            ))}
          </group>
        </group>
        <OrbitControls makeDefault enableDamping />
        <FocusRig focus={focus} home={home} />
      </Canvas>

      <div className="absolute left-2 top-2 flex max-h-[calc(100%-4.5rem)] w-56 flex-col gap-1.5">
        <div className="min-h-0 overflow-y-auto rounded-md border bg-background/90 p-1 text-xs shadow-sm backdrop-blur">
          <StructureRow
            node={tree}
            depth={0}
            selected={selected}
            closed={closed}
            drawn={models.geometries}
            onChoose={choose}
            onToggle={toggle}
            root
          />
        </div>
        {specPanel}
      </div>

      <div className="absolute inset-x-2 bottom-2 flex flex-wrap items-center gap-3 rounded-md border bg-background/90 px-3 py-2 text-xs shadow-sm backdrop-blur">
        <label className="flex min-w-48 flex-1 items-center gap-2">
          <span className="shrink-0 font-medium">Explode</span>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.01}
            value={explode}
            aria-label="Explode"
            onChange={(e) => {
              setExplode(Number(e.target.value));
            }}
            className="h-1 w-full cursor-pointer accent-primary"
          />
        </label>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2"
          onClick={() => {
            setExplode(0);
            choose([]);
          }}
          title="Assemble and clear the selection"
        >
          <RotateCcw className="h-3.5 w-3.5" /> Reset
        </Button>
        <span className="truncate text-muted-foreground" aria-live="polite">
          {selected.size === 0
            ? `${partCount.toString()} parts${drawn.length > partCount ? ` · ${drawn.length.toString()} placed` : ''}${models.failed > 0 ? ` · ${models.failed} without a loadable model` : ''}`
            : only
              ? only.name
              : `${selected.size} parts selected`}
        </span>
        {only?.itemType === 'child_part' && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2"
            onClick={() => {
              router.push(
                `/projects/${projectId}/bom/${bomId}/items/${only.id}/manufacturing-intelligence`,
              );
            }}
          >
            <ExternalLink className="h-3.5 w-3.5" /> Open part
          </Button>
        )}
      </div>
    </div>
  );
}

function findNode(node: Node, id: string): Node | null {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function Message({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="flex h-full min-h-[360px] flex-col items-center justify-center gap-2 text-muted-foreground">
      {icon}
      <span className="text-sm">{text}</span>
    </div>
  );
}

interface StructureRowProps {
  node: Node;
  depth: number;
  selected: ReadonlySet<string>;
  closed: ReadonlySet<string>;
  drawn: ReadonlyMap<string, unknown>;
  onChoose: (ids: readonly string[]) => void;
  onToggle: (id: string) => void;
  root?: boolean;
}

function StructureRow({
  node,
  depth,
  selected,
  closed,
  drawn,
  onChoose,
  onToggle,
  root,
}: StructureRowProps) {
  const ids = modelIdsUnder(node).filter((id) => drawn.has(id));
  const active =
    !root &&
    ids.length > 0 &&
    ids.every((id) => selected.has(id)) &&
    ids.length === selected.size;
  const isGroup = node.children.length > 0;
  const open = !closed.has(node.id);
  const Icon = isGroup ? Layers3 : Box;
  return (
    <>
      <div
        className={`flex items-center rounded hover:bg-accent ${active ? 'bg-accent font-medium' : ''}`}
        style={{ paddingLeft: 2 + depth * 12 }}
      >
        {isGroup ? (
          <button
            type="button"
            onClick={() => {
              onToggle(node.id);
            }}
            aria-expanded={open}
            aria-label={`${open ? 'Close' : 'Open'} ${node.name}`}
            className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
          >
            {open ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
        ) : (
          <span className="w-5 shrink-0" aria-hidden="true" />
        )}
        <button
          type="button"
          disabled={ids.length === 0}
          onClick={() => {
            onChoose(root ? [] : ids);
            if (isGroup) onToggle(node.id);
          }}
          className="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-1 text-left disabled:opacity-40"
          title={
            root
              ? 'Show all'
              : ids.length === 1
                ? node.name
                : `${node.name} (${ids.length} parts)`
          }
        >
          <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{node.name}</span>
          {isGroup && (
            <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
              {ids.length}
            </span>
          )}
        </button>
      </div>
      {isGroup &&
        open &&
        node.children.map((child) => (
          <StructureRow
            key={child.id}
            node={child}
            depth={depth + 1}
            selected={selected}
            closed={closed}
            drawn={drawn}
            onChoose={onChoose}
            onToggle={onToggle}
          />
        ))}
    </>
  );
}
