import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import type { FlatProject, FurnitureItem, Opening, Point, Room } from '../types/plan.ts';
import { DEFAULT_CEILING_HEIGHT_MM, getDefaultHeightForType } from '../lib/catalog.ts';
import {
  getClearInteriorPolygon,
  getOpeningGeometry,
  getOuterWallPolygon,
  polygonBounds,
  signedPolygonAreaMm2,
} from '../lib/geometry.ts';
import type { ScanOverlayData } from '../lib/scan-types.ts';

interface Scan3DViewerProps {
  flat: FlatProject;
  activeRoomId: string;
  itemsByRoom: Record<string, FurnitureItem[]>;
  scanOverlay: ScanOverlayData | null;
  className?: string;
}

type CameraPreset = 'iso' | 'top' | 'inside';

const DOOR_HEIGHT_M = 2.1;
const WINDOW_SILL_M = 0.9;
const WINDOW_HEAD_M = 2.15;

// Reusable scratch math objects (zero GC in render/transition loop)
const _targetPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function getFurnitureColorHex(type: string, zLayer: FurnitureItem['zLayer']): number {
  if (zLayer === 'floor_rug') return 0xe8dfd1;
  switch (type) {
    case 'sofa':
    case 'armchair':
    case 'ottoman':
      return 0xdcd2c3;
    case 'bed':
      return 0xe5dcd0;
    case 'floor_plant':
      return 0x6f8b67;
    case 'coffee_table':
    case 'dining_table':
    case 'desk':
    case 'side_table':
    case 'nightstand':
    case 'tv_stand':
    case 'bookshelf':
    case 'wardrobe':
      return 0xc6ab88;
    default:
      return 0xc9b8a3;
  }
}

function disposeGroup(group: THREE.Group) {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh | THREE.Points | THREE.LineSegments;
    if (mesh.geometry) mesh.geometry.dispose();
    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else {
        mesh.material.dispose();
      }
    }
  });
  group.clear();
}

interface WallSegmentInterval {
  start: number;
  end: number;
  opening?: Opening;
}

function buildWallSegmentsWithOpenings(
  room: Room,
  wallIndex: number,
  wallLenMm: number,
): WallSegmentInterval[] {
  const ops = room.openings
    .filter((o) => o.wallIndex === wallIndex)
    .map((o) => {
      const center = o.offsetRatio * wallLenMm;
      const half = Math.min(o.widthMm, wallLenMm * 0.92) / 2;
      return {
        start: Math.max(0, center - half),
        end: Math.min(wallLenMm, center + half),
        opening: o,
      };
    })
    .sort((a, b) => a.start - b.start);

  const out: WallSegmentInterval[] = [];
  let cursor = 0;
  for (const op of ops) {
    if (op.start > cursor + 20) {
      out.push({ start: cursor, end: op.start });
    }
    const clampedStart = Math.max(cursor, op.start);
    if (op.end > clampedStart + 20) {
      out.push({ start: clampedStart, end: op.end, opening: op.opening });
      cursor = op.end;
    }
  }
  if (wallLenMm > cursor + 20) {
    out.push({ start: cursor, end: wallLenMm });
  }
  return out;
}

export function Scan3DViewer({
  flat,
  activeRoomId,
  itemsByRoom,
  scanOverlay,
  className = '',
}: Scan3DViewerProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [dockOpen, setDockOpen] = useState(true);
  const [showScan, setShowScan] = useState(true);
  const [showWalls, setShowWalls] = useState(true);
  const [showFurniture, setShowFurniture] = useState(true);
  const [cutawayWalls, setCutawayWalls] = useState(false);
  const [scanOpacity, setScanOpacity] = useState(0.75);
  const [activePreset, setActivePreset] = useState<CameraPreset>('iso');

  const controlsStateRef = useRef({
    showScan: true,
    showWalls: true,
    showFurniture: true,
    cutawayWalls: false,
    scanOpacity: 0.75,
  });

  const sceneApiRef = useRef<{
    rebuild: () => void;
    applyVisibility: () => void;
    moveCameraTo: (preset: CameraPreset) => void;
  } | null>(null);

  const latestDataRef = useRef({ flat, activeRoomId, itemsByRoom, scanOverlay });
  latestDataRef.current = { flat, activeRoomId, itemsByRoom, scanOverlay };

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const isSoftwareGl = detectSoftwareGl();
    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(mount.clientWidth || 640, mount.clientHeight || 480);
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xfbf8f3);
    scene.fog = new THREE.Fog(0xfbf8f3, 18, 46);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(
      42,
      Math.max(1, mount.clientWidth) / Math.max(1, mount.clientHeight),
      0.08,
      120,
    );
    camera.position.set(6.5, 6.2, 7.2);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.maxPolarAngle = Math.PI / 2 - 0.03;
    controls.minDistance = 1.0;
    controls.maxDistance = 30;
    controls.target.set(0, 0.8, 0);

    // Warm studio 3-point lighting rig
    const hemi = new THREE.HemisphereLight(0xeef3f8, 0xd8cec0, 0.95);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff4e4, 1.35);
    keyLight.position.set(7, 12, 6);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 36;
    const d = 9;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xdce6f2, 0.45);
    rimLight.position.set(-6, 5, -7);
    scene.add(rimLight);

    // Subtle warm architectural grid floor
    const grid = new THREE.GridHelper(28, 28, 0xd5cab8, 0xe8dfd2);
    grid.position.y = -0.008;
    const gridMats = Array.isArray(grid.material) ? grid.material : [grid.material];
    gridMats.forEach((m) => {
      m.transparent = true;
      m.opacity = 0.65;
    });
    scene.add(grid);

    const wallsGroup = new THREE.Group();
    const furnitureGroup = new THREE.Group();
    const scanGroup = new THREE.Group();
    scene.add(wallsGroup);
    scene.add(furnitureGroup);
    scene.add(scanGroup);

    // Transition animation & coalesced on-demand renderer
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let animatingCamera = false;
    let lastTime = performance.now();
    let flatSpanM = 6;
    let flatCenterY = 0.9;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function requestRender() {
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        renderDirty = false;
        const now = performance.now();
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;

        if (animatingCamera) {
          camera.position.x = THREE.MathUtils.damp(camera.position.x, _targetPos.x, 7, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, _targetPos.y, 7, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, _targetPos.z, 7, dt);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, _targetLook.x, 7, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, _targetLook.y, 7, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, _targetLook.z, 7, dt);
          if (
            camera.position.distanceTo(_targetPos) < 0.03 &&
            controls.target.distanceTo(_targetLook) < 0.02
          ) {
            camera.position.copy(_targetPos);
            controls.target.copy(_targetLook);
            animatingCamera = false;
          } else {
            renderDirty = true;
          }
        }

        controls.update();
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    controls.addEventListener('change', requestRender);
    controls.addEventListener('start', () => {
      animatingCamera = false;
    });

    function moveCameraTo(preset: CameraPreset) {
      const dist = Math.max(4.5, flatSpanM * 1.45);
      if (preset === 'iso') {
        _targetPos.set(dist * 0.72, dist * 0.68, dist * 0.78);
        _targetLook.set(0, flatCenterY * 0.65, 0);
      } else if (preset === 'top') {
        _targetPos.set(0.01, dist * 1.45, 0.01);
        _targetLook.set(0, 0, 0);
      } else {
        // Inside eye-level perspective looking across the room
        _targetPos.set(-flatSpanM * 0.28, 1.55, flatSpanM * 0.28);
        _targetLook.set(flatSpanM * 0.16, 1.15, -flatSpanM * 0.16);
      }
      if (isSoftwareGl) {
        camera.position.copy(_targetPos);
        controls.target.copy(_targetLook);
        animatingCamera = false;
      } else {
        animatingCamera = true;
      }
      requestRender();
    }

    function applyVisibility() {
      const s = controlsStateRef.current;
      wallsGroup.visible = s.showWalls;
      furnitureGroup.visible = s.showFurniture;
      scanGroup.visible = s.showScan;
      wallsGroup.scale.y = s.cutawayWalls ? 0.42 : 1;
      scanGroup.traverse((obj) => {
        const m = (obj as THREE.Points | THREE.Mesh).material;
        if (m && !Array.isArray(m) && 'opacity' in m) {
          m.opacity = s.scanOpacity;
          m.transparent = s.scanOpacity < 0.99;
          m.needsUpdate = true;
        }
      });
      requestRender();
    }

    function rebuild() {
      const { flat: curFlat, itemsByRoom: curItems, scanOverlay: curScan } = latestDataRef.current;
      disposeGroup(wallsGroup);
      disposeGroup(furnitureGroup);
      disposeGroup(scanGroup);

      // Compute combined flat center in mm to keep OrbitControls centered around (0, 0, 0)
      const allPts: Point[] = [];
      for (const room of curFlat.rooms) {
        const outer = getOuterWallPolygon(room, curFlat.exteriorWallMm, curFlat.interiorWallMm);
        for (const p of outer) {
          allPts.push({ x: p.x + room.originXMm, y: p.y + room.originYMm });
        }
      }
      const b = polygonBounds(
        allPts.length > 0 ? allPts : [{ x: 0, y: 0 }, { x: 4000, y: 3500 }],
      );
      const centerXMm = (b.minX + b.maxX) / 2;
      const centerYMm = (b.minY + b.maxY) / 2;
      flatSpanM = Math.max(3.5, Math.max(b.width, b.height) / 1000);
      const maxCeilM =
        Math.max(...curFlat.rooms.map((r) => r.ceilingHeightMm ?? DEFAULT_CEILING_HEIGHT_MM)) /
        1000;
      flatCenterY = maxCeilM * 0.5;

      const wallMat = new THREE.MeshStandardMaterial({
        color: 0xe6ded2,
        roughness: 0.88,
        metalness: 0.02,
      });
      const wallCapMat = new THREE.MeshStandardMaterial({
        color: 0x3a342f,
        roughness: 0.72,
        metalness: 0.05,
      });
      const floorMat = new THREE.MeshStandardMaterial({
        color: 0xf7f2ea,
        roughness: 0.92,
        metalness: 0.0,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      const glassMat = new THREE.MeshPhysicalMaterial({
        color: 0xc2d5e0,
        roughness: 0.08,
        metalness: 0.05,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      });
      const frameMat = new THREE.MeshStandardMaterial({
        color: 0x6b5c4d,
        roughness: 0.65,
        metalness: 0.1,
      });
      const doorMat = new THREE.MeshStandardMaterial({
        color: 0xc49f77,
        roughness: 0.68,
        metalness: 0.05,
      });

      const addWallBox = (
        midX: number,
        midZ: number,
        lenM: number,
        heightM: number,
        thickM: number,
        yBottomM: number,
        angleRad: number,
        isTopFace: boolean,
      ) => {
        if (lenM < 0.02 || heightM < 0.02) return;
        const geo = new THREE.BoxGeometry(lenM, heightM, thickM);
        const mesh = new THREE.Mesh(geo, wallMat);
        mesh.position.set(midX, yBottomM + heightM / 2, midZ);
        mesh.rotation.y = -angleRad;
        mesh.castShadow = !isSoftwareGl;
        mesh.receiveShadow = true;
        wallsGroup.add(mesh);

        if (isTopFace) {
          const capGeo = new THREE.BoxGeometry(lenM + 0.002, 0.025, thickM + 0.002);
          const cap = new THREE.Mesh(capGeo, wallCapMat);
          cap.position.set(midX, yBottomM + heightM + 0.012, midZ);
          cap.rotation.y = -angleRad;
          wallsGroup.add(cap);
        }
      };

      for (const room of curFlat.rooms) {
        const wallH = (room.ceilingHeightMm ?? DEFAULT_CEILING_HEIGHT_MM) / 1000;
        const clearPoly = getClearInteriorPolygon(
          room,
          curFlat.exteriorWallMm,
          curFlat.interiorWallMm,
        );

        // Floor slab matching clear interior polygon
        if (clearPoly.length >= 3) {
          const shape = new THREE.Shape();
          clearPoly.forEach((p, idx) => {
            const x = (p.x + room.originXMm - centerXMm) / 1000;
            const z = (p.y + room.originYMm - centerYMm) / 1000;
            // Shape resides in XY before rotateX(-PI/2), mapping Y -> -Z
            if (idx === 0) shape.moveTo(x, -z);
            else shape.lineTo(x, -z);
          });
          shape.closePath();
          const fGeo = new THREE.ShapeGeometry(shape);
          fGeo.rotateX(-Math.PI / 2);
          const fMesh = new THREE.Mesh(fGeo, floorMat);
          fMesh.position.y = 0;
          fMesh.receiveShadow = true;
          wallsGroup.add(fMesh);
        }

        // Walls with real door & window cutouts
        const n = room.polygon.length;
        const ccw = signedPolygonAreaMm2(room.polygon) > 0;
        for (let i = 0; i < n; i++) {
          const a = room.polygon[i];
          const b2 = room.polygon[(i + 1) % n];
          const dx = b2.x - a.x;
          const dy = b2.y - a.y;
          const lenMm = Math.hypot(dx, dy);
          if (lenMm < 50) continue;
          const angle = Math.atan2(dy, dx);
          const tx = dx / lenMm;
          const ty = dy / lenMm;
          const nx = ccw ? -ty : ty;
          const ny = ccw ? tx : -tx;
          const thickM =
            ((room.wallIsExterior[i] ?? true)
              ? curFlat.exteriorWallMm
              : curFlat.interiorWallMm) / 1000;

          const segments = buildWallSegmentsWithOpenings(room, i, lenMm);
          for (const seg of segments) {
            const segMidMm = (seg.start + seg.end) / 2;
            const segLenM = (seg.end - seg.start) / 1000;
            const mx = (a.x + tx * segMidMm + room.originXMm - centerXMm) / 1000;
            const mz = (a.y + ty * segMidMm + room.originYMm - centerYMm) / 1000;

            if (!seg.opening) {
              addWallBox(mx, mz, segLenM, wallH, thickM, 0, angle, true);
            } else if (seg.opening.type === 'window') {
              const sill = Math.min(WINDOW_SILL_M, wallH * 0.45);
              const head = Math.min(WINDOW_HEAD_M, wallH - 0.15);
              // Sill block & header lintel
              addWallBox(mx, mz, segLenM, sill, thickM, 0, angle, false);
              if (wallH - head > 0.05) {
                addWallBox(mx, mz, segLenM, wallH - head, thickM, head, angle, true);
              }
              // Window glazing & thin frame
              const glassH = Math.max(0.2, head - sill);
              const gGeo = new THREE.BoxGeometry(segLenM, glassH, 0.02);
              const gMesh = new THREE.Mesh(gGeo, glassMat);
              gMesh.position.set(mx, sill + glassH / 2, mz);
              gMesh.rotation.y = -angle;
              gMesh.renderOrder = 3;
              wallsGroup.add(gMesh);

              const mullion = new THREE.Mesh(
                new THREE.BoxGeometry(0.035, glassH, thickM * 0.3),
                frameMat,
              );
              mullion.position.set(mx, sill + glassH / 2, mz);
              mullion.rotation.y = -angle;
              wallsGroup.add(mullion);
            } else {
              // Doorway cutout with lintel above 2.1m + angled door leaf
              const head = Math.min(DOOR_HEIGHT_M, wallH - 0.1);
              if (wallH - head > 0.05) {
                addWallBox(mx, mz, segLenM, wallH - head, thickM, head, angle, true);
              }
              if (seg.opening.type === 'door_single') {
                const og = getOpeningGeometry(room.polygon, seg.opening);
                const doorW = segLenM;
                const dir = seg.opening.swingInward ? 1 : -1;
                const hingeOffset = seg.opening.hingeSide === 'start' ? -doorW / 2 : doorW / 2;
                const swingAngle = (seg.opening.hingeSide === 'start' ? 1 : -1) * dir * (Math.PI * 0.32);
                const pivot = new THREE.Group();
                pivot.position.set(
                  mx + tx * hingeOffset + (nx * dir * thickM) / 2,
                  0,
                  mz + ty * hingeOffset + (ny * dir * thickM) / 2,
                );
                pivot.rotation.y = -angle + swingAngle;
                const leaf = new THREE.Mesh(
                  new THREE.BoxGeometry(doorW, head - 0.02, 0.04),
                  doorMat,
                );
                leaf.position.set(seg.opening.hingeSide === 'start' ? doorW / 2 : -doorW / 2, head / 2, 0);
                pivot.add(leaf);
                void og;
                wallsGroup.add(pivot);
              }
            }
          }
        }

        // Furniture massing volumes aligned to exact W × D × H
        const roomItems = curItems[room.id] ?? [];
        for (const item of roomItems) {
          const wM = Math.max(0.12, item.widthMm / 1000);
          const dM = Math.max(0.12, item.depthMm / 1000);
          const hM =
            item.zLayer === 'floor_rug'
              ? 0.015
              : Math.max(0.1, (item.heightMm ?? getDefaultHeightForType(item.type)) / 1000);
          const ix = (item.xMm + room.originXMm - centerXMm) / 1000;
          const iz = (item.yMm + room.originYMm - centerYMm) / 1000;

          const group = new THREE.Group();
          group.position.set(ix, item.zLayer === 'tabletop' ? 0.72 : 0, iz);
          group.rotation.y = -(item.rotationDeg * Math.PI) / 180;

          const baseColor = getFurnitureColorHex(item.type, item.zLayer);
          const bodyMat = new THREE.MeshStandardMaterial({
            color: baseColor,
            roughness: item.zLayer === 'floor_rug' ? 0.96 : 0.72,
            metalness: 0.02,
          });
          const accentMat = new THREE.MeshStandardMaterial({
            color: 0x6b5c4d,
            roughness: 0.48,
            metalness: 0.12,
          });

          const box = new THREE.Mesh(new THREE.BoxGeometry(wM, hM, dM), bodyMat);
          box.position.y = item.zLayer === 'floor_rug' ? 0.01 : hM / 2;
          box.castShadow = !isSoftwareGl && item.zLayer !== 'floor_rug';
          box.receiveShadow = true;
          group.add(box);

          // Composite silhouette read for primary seating/beds (backrest / headboard)
          if (item.type === 'sofa' || item.type === 'armchair') {
            const back = new THREE.Mesh(new THREE.BoxGeometry(wM, hM * 0.42, dM * 0.24), bodyMat);
            back.position.set(0, hM * 0.9, -dM * 0.38);
            group.add(back);
          } else if (item.type === 'bed') {
            const headBoard = new THREE.Mesh(new THREE.BoxGeometry(wM, hM * 1.15, 0.08), accentMat);
            headBoard.position.set(0, hM * 0.575, -dM / 2 + 0.04);
            group.add(headBoard);
          } else if (item.zLayer === 'base' && hM > 0.35) {
            const edge = new THREE.LineSegments(
              new THREE.EdgesGeometry(box.geometry, 25),
              new THREE.LineBasicMaterial({ color: 0x7c7063, transparent: true, opacity: 0.45 }),
            );
            edge.position.copy(box.position);
            group.add(edge);
          }

          furnitureGroup.add(group);
        }
      }

      // Raw LiDAR point cloud or triangle mesh overlay
      if (curScan && curScan.positions.length >= 9) {
        const geo = new THREE.BufferGeometry();
        // Shift scan coordinates by the exact same center offset as room[0]
        const shiftedPos = new Float32Array(curScan.positions.length);
        const originShiftX = (curFlat.rooms[0]?.originXMm ?? 0) - centerXMm;
        const originShiftY = (curFlat.rooms[0]?.originYMm ?? 0) - centerYMm;
        const dxM = (originShiftX + curScan.offsetXMm) / 1000;
        const dzM = (originShiftY + curScan.offsetYMm) / 1000;
        for (let i = 0; i < curScan.positions.length; i += 3) {
          shiftedPos[i] = curScan.positions[i] + dxM;
          shiftedPos[i + 1] = curScan.positions[i + 1];
          shiftedPos[i + 2] = curScan.positions[i + 2] + dzM;
        }
        geo.setAttribute('position', new THREE.BufferAttribute(shiftedPos, 3));

        if (curScan.colors && curScan.colors.length === curScan.positions.length) {
          geo.setAttribute('color', new THREE.BufferAttribute(curScan.colors, 3));
        }

        if (curScan.indices && curScan.indices.length >= 3) {
          geo.setIndex(new THREE.BufferAttribute(curScan.indices, 1));
          geo.computeVertexNormals();
          const meshMat = new THREE.MeshStandardMaterial({
            color: curScan.colors ? 0xffffff : 0xc25e2a,
            vertexColors: Boolean(curScan.colors),
            roughness: 0.85,
            metalness: 0.05,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: controlsStateRef.current.scanOpacity,
            depthWrite: false,
          });
          const scanMesh = new THREE.Mesh(geo, meshMat);
          scanGroup.add(scanMesh);
        } else {
          const ptsMat = new THREE.PointsMaterial({
            size: 0.045,
            sizeAttenuation: true,
            color: curScan.colors ? 0xffffff : 0xc25e2a,
            vertexColors: Boolean(curScan.colors),
            transparent: true,
            opacity: controlsStateRef.current.scanOpacity,
            depthWrite: false,
          });
          const points = new THREE.Points(geo, ptsMat);
          scanGroup.add(points);
        }
      }

      applyVisibility();
    }

    const onResize = () => {
      if (!mount) return;
      const w = Math.max(1, mount.clientWidth);
      const h = Math.max(1, mount.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(mount);

    sceneApiRef.current = { rebuild, applyVisibility, moveCameraTo };
    rebuild();
    moveCameraTo('iso');

    return () => {
      ro.disconnect();
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      disposeGroup(wallsGroup);
      disposeGroup(furnitureGroup);
      disposeGroup(scanGroup);
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
      sceneApiRef.current = null;
    };
  }, []);

  // Rebuild geometry when plan, items, or scan overlay change
  useEffect(() => {
    sceneApiRef.current?.rebuild();
  }, [flat, itemsByRoom, scanOverlay]);

  // Fast visibility / opacity updates without tearing down scene
  useEffect(() => {
    controlsStateRef.current = {
      showScan,
      showWalls,
      showFurniture,
      cutawayWalls,
      scanOpacity,
    };
    sceneApiRef.current?.applyVisibility();
  }, [showScan, showWalls, showFurniture, cutawayWalls, scanOpacity]);

  const handlePreset = (preset: CameraPreset) => {
    setActivePreset(preset);
    sceneApiRef.current?.moveCameraTo(preset);
  };

  return (
    <div className={`relative flex-1 overflow-hidden bg-[#FBF8F3] ${className}`}>
      {/* Isolated WebGL mount container */}
      <div ref={mountRef} className="h-full w-full" />

      {/* Minimal top-left metadata readout */}
      <div className="pointer-events-none absolute left-3 top-3 rounded-md border border-[#E6DDD0] bg-[#FAF6F0]/95 px-2.5 py-1.5 text-[11px] text-[#2B2623] shadow-xs">
        <span className="font-medium">{flat.title}</span>
        {scanOverlay ? (
          <span className="ml-2 font-mono tabular-nums text-[#6B6259]">
            {scanOverlay.sourceFormat.replace('_', ' ')} ·{' '}
            {scanOverlay.pointCount.toLocaleString('en-US')} pts
          </span>
        ) : (
          <span className="ml-2 text-[#6B6259]">3D extruded CAD view</span>
        )}
      </div>

      {/* Unified collapsible bottom dock (zero viewport occlusion) */}
      <div className="absolute bottom-4 left-1/2 z-10 flex w-[min(780px,94vw)] -translate-x-1/2 flex-col items-center">
        <button
          onClick={() => setDockOpen((o) => !o)}
          className="inline-flex items-center gap-1 rounded-t-md border border-b-0 border-[#E6DDD0] bg-[#FAF6F0] px-2.5 py-1 text-[10px] font-medium text-[#6B6259] hover:text-[#2B2623]"
        >
          {dockOpen ? (
            <>
              <ChevronDown className="h-3 w-3" />
              Hide Controls
            </>
          ) : (
            <>
              <ChevronUp className="h-3 w-3" />
              Show Controls
            </>
          )}
        </button>

        {dockOpen && (
          <div className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-[#E6DDD0] bg-[#FAF6F0] px-3.5 py-2 text-[11px] text-[#2B2623] shadow-sm">
            {/* Layer toggles */}
            <div className="flex flex-wrap items-center gap-3">
              {scanOverlay && (
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={showScan}
                    onChange={(e) => setShowScan(e.target.checked)}
                    className="accent-[#C25E2A]"
                  />
                  <span className="font-medium">Scan Cloud</span>
                </label>
              )}
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showWalls}
                  onChange={(e) => setShowWalls(e.target.checked)}
                  className="accent-[#C25E2A]"
                />
                <span>CAD Walls</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showFurniture}
                  onChange={(e) => setShowFurniture(e.target.checked)}
                  className="accent-[#C25E2A]"
                />
                <span>Furniture</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={cutawayWalls}
                  onChange={(e) => setCutawayWalls(e.target.checked)}
                  className="accent-[#C25E2A]"
                />
                <span>Cutaway</span>
              </label>
            </div>

            {/* Opacity slider when scan cloud is attached */}
            {scanOverlay && showScan && (
              <label className="flex items-center gap-2 text-[11px] text-[#6B6259]">
                <span>Opacity</span>
                <input
                  type="range"
                  min={0.15}
                  max={1}
                  step={0.05}
                  value={scanOpacity}
                  onChange={(e) => setScanOpacity(Number(e.target.value))}
                  className="h-1 w-20 accent-[#C25E2A]"
                />
                <span className="w-8 font-mono tabular-nums text-[#2B2623]">
                  {Math.round(scanOpacity * 100)}%
                </span>
              </label>
            )}

            {/* Camera view presets */}
            <div className="flex items-center gap-1">
              <div className="inline-flex rounded-md border border-[#E6DDD0] bg-white p-0.5">
                {(
                  [
                    ['iso', 'Isometric'],
                    ['top', 'Top'],
                    ['inside', 'Inside'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => handlePreset(id)}
                    className={`rounded px-2 py-0.5 font-medium transition-colors ${
                      activePreset === id
                        ? 'bg-[#EFE9DF] text-[#2B2623]'
                        : 'text-[#6B6259] hover:text-[#2B2623]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                onClick={() => handlePreset('iso')}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[#E6DDD0] bg-white text-[#6B6259] hover:bg-[#EFE9DF] hover:text-[#2B2623]"
                title="Reset 3D camera"
                aria-label="Reset 3D camera"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
