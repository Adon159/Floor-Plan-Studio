import type { Fixture, FurnitureItem, Opening, Point, RoomType } from '../types/plan.ts';

export type ScanUnit = 'm' | 'cm' | 'mm' | 'ft';
export type ScanUpAxis = 'y' | 'z';
export type ScanSourceFormat = 'roomplan_json' | 'obj' | 'ply' | 'photo_ai';

/**
 * Raw 3D scan overlay kept in memory + IndexedDB (never bloated into Cloud SQL JSON).
 * Coordinates are normalized into Three.js world space in metres (Y-up, centered on X/Z,
 * floor resting at y = 0).
 */
export interface ScanOverlayData {
  flatId: string;
  sourceFormat: ScanSourceFormat;
  fileName: string;
  upAxis: ScanUpAxis;
  unit: ScanUnit;
  /** Interleaved XYZ positions in metres (Y-up, centered on floor plane) */
  positions: Float32Array;
  /** Optional interleaved RGB colors (0..1) matching positions length */
  colors?: Float32Array;
  /** Optional triangle indices if the source file contains a mesh */
  indices?: Uint32Array;
  pointCount: number;
  originalVertexCount: number;
  triangleCount: number;
  boundingBoxMm: {
    widthMm: number;
    depthMm: number;
    heightMm: number;
  };
  /** Alignment offset (in mm) applied to shift raw scan origin to room polygon origin */
  offsetXMm: number;
  offsetYMm: number;
  capturedAt: string;
}

export interface ParsedScanSummary {
  format: ScanSourceFormat;
  title: string;
  roomType: RoomType;
  polygon: Point[];
  wallIsExterior: boolean[];
  openings: Opening[];
  fixtures: Fixture[];
  furniture: FurnitureItem[];
  ceilingHeightMm: number;
  widthMm: number;
  depthMm: number;
  areaSqm: number;
  warnings: string[];
  overlay: Omit<ScanOverlayData, 'flatId'>;
}

export interface RawMeshData {
  format: 'obj' | 'ply';
  fileName: string;
  vertices: Float32Array; // raw source coordinates
  colors?: Float32Array; // optional 0..1 RGB
  indices?: Uint32Array;
  vertexCount: number;
  triangleCount: number;
}

export interface ExtractedPhotoScanRoom {
  roomName: string;
  roomType: RoomType;
  widthMm: number;
  depthMm: number;
  ceilingHeightMm: number;
  polygon: Point[];
  openings: Opening[];
  fixtures: Fixture[];
  furniture: FurnitureItem[];
  confidenceNote: string;
  warnings: string[];
}
