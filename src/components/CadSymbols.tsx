import type React from 'react';
import type { Fixture, FurnitureItem } from '../types/plan.ts';

interface SymbolProps {
  item: FurnitureItem;
  stroke: string;
  strokeWidth: number;
  selected?: boolean;
  hasConflict?: boolean;
  warmPalette?: boolean;
}

/**
 * Architectural top-down CAD SVG symbols drawn centered at (0, 0)
 * spanning [-width/2..width/2] x [-depth/2..depth/2].
 * Back/headboard faces -y (north) at rotationDeg = 0.
 */
export function FurnitureCadSymbol({
  item,
  stroke,
  strokeWidth,
  selected = false,
  hasConflict = false,
  warmPalette = false,
}: SymbolProps) {
  const hw = item.widthMm / 2;
  const hd = item.depthMm / 2;
  const w = item.widthMm;
  const d = item.depthMm;
  const ink = hasConflict ? '#9E3A30' : selected ? '#C25E2A' : stroke;
  const sw = selected ? strokeWidth * 1.35 : strokeWidth;
  const thin = sw * 0.6;
  const cushionFill = warmPalette ? '#E8DAC4' : '#FFFFFF';
  const pillowFill = warmPalette ? '#F8F2E8' : '#FFFFFF';
  const woodFill = warmPalette ? '#DFC7A9' : '#FFFFFF';
  const woodAltFill = warmPalette ? '#E6D2B8' : '#FFFFFF';
  const upholsteryFill = warmPalette ? '#EFE5D6' : '#FFFFFF';
  const storageFill = warmPalette ? '#E7DCCB' : '#FFFFFF';
  const rugFill = warmPalette ? 'rgba(235, 224, 206, 0.72)' : 'rgba(255,255,255,0.65)';
  const fill = item.zLayer === 'floor_rug' ? rugFill : warmPalette ? upholsteryFill : '#FFFFFF';

  switch (item.type) {
    case 'rug':
      return (
        <g>
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={d}
            fill={fill}
            stroke={ink}
            strokeWidth={thin}
            strokeOpacity={hasConflict ? 1 : 0.7}
          />
          <rect
            x={-hw + Math.min(80, w * 0.04)}
            y={-hd + Math.min(80, d * 0.04)}
            width={Math.max(10, w - Math.min(160, w * 0.08))}
            height={Math.max(10, d - Math.min(160, d * 0.08))}
            fill="none"
            stroke={ink}
            strokeWidth={thin * 0.6}
            strokeOpacity={0.28}
          />
        </g>
      );

    case 'sofa': {
      const armW = Math.min(180, w * 0.1);
      const backD = Math.min(220, d * 0.25);
      const innerW = w - armW * 2;
      const cushions = w >= 1800 ? 3 : 2;
      return (
        <g>
          {/* Outer frame */}
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={d}
            rx={28}
            fill={fill}
            stroke={ink}
            strokeWidth={sw}
          />
          {/* Backrest */}
          <rect
            x={-hw + armW * 0.45}
            y={-hd + 20}
            width={w - armW * 0.9}
            height={backD}
            rx={24}
            fill={cushionFill}
            stroke={ink}
            strokeWidth={thin}
          />
          {/* Left & right armrests */}
          <rect
            x={-hw + 14}
            y={-hd + 40}
            width={armW - 14}
            height={d - 75}
            rx={22}
            fill={cushionFill}
            stroke={ink}
            strokeWidth={thin}
          />
          <rect
            x={hw - armW}
            y={-hd + 40}
            width={armW - 14}
            height={d - 75}
            rx={22}
            fill={cushionFill}
            stroke={ink}
            strokeWidth={thin}
          />
          {/* Seat cushion divisions */}
          {Array.from({ length: cushions - 1 }).map((_, idx) => {
            const x = -hw + armW + (innerW / cushions) * (idx + 1);
            return (
              <line
                key={idx}
                x1={x}
                y1={-hd + backD + 22}
                x2={x}
                y2={hd - 18}
                stroke={ink}
                strokeWidth={thin}
              />
            );
          })}
          {/* Subtle back cushion crease */}
          {Array.from({ length: cushions }).map((_, idx) => {
            const cx = -hw + armW + (innerW / cushions) * (idx + 0.5);
            const cw = innerW / cushions - 46;
            return (
              <rect
                key={idx}
                x={cx - cw / 2}
                y={-hd + backD - 18}
                width={cw}
                height={52}
                rx={16}
                fill={pillowFill}
                stroke={ink}
                strokeWidth={thin * 0.85}
              />
            );
          })}
        </g>
      );
    }

    case 'armchair': {
      const armW = Math.min(130, w * 0.17);
      const backD = Math.min(180, d * 0.24);
      return (
        <g>
          {/* Rounded architectural shell */}
          <path
            d={`M ${-hw} ${hd - 30} L ${-hw} ${-hd + 140} Q ${-hw} ${-hd} 0 ${-hd} Q ${hw} ${-hd} ${hw} ${-hd + 140} L ${hw} ${hd - 30} Q ${hw} ${hd} ${hw - 30} ${hd} L ${-hw + 30} ${hd} Q ${-hw} ${hd} ${-hw} ${hd - 30} Z`}
            fill={fill}
            stroke={ink}
            strokeWidth={sw}
          />
          {/* Seat cushion */}
          <rect
            x={-hw + armW}
            y={-hd + backD}
            width={w - armW * 2}
            height={d - backD - 24}
            rx={30}
            fill={cushionFill}
            stroke={ink}
            strokeWidth={thin}
          />
          {/* Curved back inner arc */}
          <path
            d={`M ${-hw + armW + 10} ${-hd + backD + 20} Q 0 ${-hd + 40} ${hw - armW - 10} ${-hd + backD + 20}`}
            fill="none"
            stroke={ink}
            strokeWidth={thin}
          />
        </g>
      );
    }

    case 'coffee_table': {
      if (item.variant === 'nested') {
        const r1 = Math.min(hw, hd) * 0.62;
        const r2 = r1 * 0.72;
        return (
          <g>
            <circle
              cx={-hw * 0.24}
              cy={hd * 0.14}
              r={r1}
              fill={woodFill}
              stroke={ink}
              strokeWidth={sw}
            />
            <circle
              cx={hw * 0.28}
              cy={-hd * 0.22}
              r={r2}
              fill={woodAltFill}
              stroke={ink}
              strokeWidth={sw}
            />
          </g>
        );
      }
      if (item.variant === 'oval') {
        return (
          <g>
            <ellipse
              cx={0}
              cy={0}
              rx={hw}
              ry={hd}
              fill={woodFill}
              stroke={ink}
              strokeWidth={sw}
            />
            <ellipse
              cx={0}
              cy={0}
              rx={hw * 0.86}
              ry={hd * 0.8}
              fill="none"
              stroke={ink}
              strokeWidth={thin * 0.7}
              strokeOpacity={0.35}
            />
          </g>
        );
      }
      if (item.variant === 'round') {
        const r = Math.min(hw, hd);
        return (
          <g>
            <circle cx={0} cy={0} r={r} fill={woodFill} stroke={ink} strokeWidth={sw} />
            <circle
              cx={0}
              cy={0}
              r={r * 0.82}
              fill="none"
              stroke={ink}
              strokeWidth={thin * 0.7}
              strokeOpacity={0.35}
            />
          </g>
        );
      }
      return (
        <g>
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={d}
            rx={14}
            fill={woodFill}
            stroke={ink}
            strokeWidth={sw}
          />
          {/* Small book / tray linework matching architectural sheet */}
          <rect
            x={-w * 0.16}
            y={-d * 0.18}
            width={w * 0.32}
            height={d * 0.36}
            fill="none"
            stroke={ink}
            strokeWidth={thin * 0.8}
            strokeOpacity={0.45}
          />
        </g>
      );
    }

    case 'bed': {
      const headD = Math.min(120, d * 0.06);
      const pillowH = Math.min(340, d * 0.17);
      const pillowW = (w - 220) / 2;
      const duvetY = -hd + headD + pillowH + 140;
      return (
        <g>
          {/* Frame */}
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={d}
            rx={16}
            fill={fill}
            stroke={ink}
            strokeWidth={sw}
          />
          {/* Headboard */}
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={headD}
            fill={woodFill}
            stroke={ink}
            strokeWidth={sw}
          />
          {/* Two pillows */}
          <rect
            x={-hw + 80}
            y={-hd + headD + 55}
            width={pillowW}
            height={pillowH}
            rx={28}
            fill={pillowFill}
            stroke={ink}
            strokeWidth={thin}
          />
          <rect
            x={hw - 80 - pillowW}
            y={-hd + headD + 55}
            width={pillowW}
            height={pillowH}
            rx={28}
            fill={pillowFill}
            stroke={ink}
            strokeWidth={thin}
          />
          {/* Duvet fold line */}
          <line
            x1={-hw}
            y1={duvetY}
            x2={hw}
            y2={duvetY}
            stroke={ink}
            strokeWidth={thin}
          />
          <path
            d={`M ${-hw} ${duvetY + 130} Q ${-w * 0.22} ${duvetY + 150} 0 ${duvetY + 115} Q ${w * 0.24} ${duvetY + 85} ${hw} ${duvetY + 130}`}
            fill="none"
            stroke={ink}
            strokeWidth={thin * 0.85}
          />
        </g>
      );
    }

    case 'nightstand':
    case 'side_table':
    case 'ottoman': {
      if (item.variant === 'round' || item.type === 'ottoman') {
        const r = Math.min(hw, hd);
        return (
          <g>
            <circle cx={0} cy={0} r={r} fill={item.type === 'ottoman' ? cushionFill : woodFill} stroke={ink} strokeWidth={sw} />
            <circle
              cx={0}
              cy={0}
              r={r * 0.72}
              fill="none"
              stroke={ink}
              strokeWidth={thin * 0.7}
              strokeOpacity={0.4}
            />
          </g>
        );
      }
      return (
        <g>
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={d}
            rx={10}
            fill={woodFill}
            stroke={ink}
            strokeWidth={sw}
          />
          <rect
            x={-hw + 28}
            y={-hd + 28}
            width={w - 56}
            height={d - 56}
            fill="none"
            stroke={ink}
            strokeWidth={thin * 0.75}
            strokeOpacity={0.4}
          />
        </g>
      );
    }

    case 'lamp': {
      const r = Math.min(hw, hd);
      return (
        <g>
          <circle cx={0} cy={0} r={r} fill={warmPalette ? '#FAF6F0' : '#FFFFFF'} stroke={ink} strokeWidth={sw * 0.9} />
          <circle cx={0} cy={0} r={r * 0.34} fill="none" stroke={ink} strokeWidth={thin} />
          <line x1={-r * 0.7} y1={-r * 0.7} x2={-r * 0.25} y2={-r * 0.25} stroke={ink} strokeWidth={thin * 0.85} />
          <line x1={r * 0.7} y1={-r * 0.7} x2={r * 0.25} y2={-r * 0.25} stroke={ink} strokeWidth={thin * 0.85} />
          <line x1={-r * 0.7} y1={r * 0.7} x2={-r * 0.25} y2={r * 0.25} stroke={ink} strokeWidth={thin * 0.85} />
          <line x1={r * 0.7} y1={r * 0.7} x2={r * 0.25} y2={r * 0.25} stroke={ink} strokeWidth={thin * 0.85} />
        </g>
      );
    }

    case 'chair':
    case 'desk_chair':
      return (
        <g>
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={d}
            rx={item.type === 'desk_chair' ? Math.min(w, d) * 0.34 : 36}
            fill={fill}
            stroke={ink}
            strokeWidth={sw}
          />
          <path
            d={`M ${-hw + 40} ${hd - 60} Q 0 ${hd - 140} ${hw - 40} ${hd - 60}`}
            fill="none"
            stroke={ink}
            strokeWidth={thin}
          />
        </g>
      );

    case 'desk':
    case 'dining_table':
      return (
        <g>
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={d}
            rx={8}
            fill={woodFill}
            stroke={ink}
            strokeWidth={sw}
          />
          {item.type === 'desk' && (
            <line
              x1={-hw + 24}
              y1={-hd + d * 0.22}
              x2={hw - 24}
              y2={-hd + d * 0.22}
              stroke={ink}
              strokeWidth={thin * 0.8}
              strokeOpacity={0.45}
            />
          )}
        </g>
      );

    case 'wardrobe':
    case 'bookshelf':
    case 'tv_stand': {
      const doors = Math.max(2, Math.round(w / 600));
      return (
        <g>
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={d}
            fill={item.type === 'tv_stand' ? woodFill : storageFill}
            stroke={ink}
            strokeWidth={sw}
          />
          <line x1={-hw} y1={hd - 36} x2={hw} y2={hd - 36} stroke={ink} strokeWidth={thin} />
          {Array.from({ length: doors - 1 }).map((_, idx) => {
            const x = -hw + (w / doors) * (idx + 1);
            return (
              <line
                key={idx}
                x1={x}
                y1={-hd}
                x2={x}
                y2={hd}
                stroke={ink}
                strokeWidth={thin * 0.8}
                strokeOpacity={0.45}
              />
            );
          })}
          {item.type === 'wardrobe' && (
            <line
              x1={-hw + 30}
              y1={0}
              x2={hw - 30}
              y2={0}
              stroke={ink}
              strokeWidth={thin * 0.7}
              strokeDasharray="60 40"
              strokeOpacity={0.5}
            />
          )}
        </g>
      );
    }

    case 'floor_plant': {
      const r = Math.min(hw, hd);
      const petals = 9;
      return (
        <g>
          <circle
            cx={0}
            cy={0}
            r={r * 0.65}
            fill={warmPalette ? '#D9CEBC' : '#FFFFFF'}
            stroke={ink}
            strokeWidth={thin}
          />
          {Array.from({ length: petals }).map((_, idx) => {
            const angle = (idx / petals) * Math.PI * 2;
            const lx = Math.cos(angle) * r;
            const ly = Math.sin(angle) * r;
            const px = Math.cos(angle + 0.35) * r * 0.42;
            const py = Math.sin(angle + 0.35) * r * 0.42;
            const qx = Math.cos(angle - 0.35) * r * 0.42;
            const qy = Math.sin(angle - 0.35) * r * 0.42;
            return (
              <path
                key={idx}
                d={`M 0 0 Q ${px} ${py} ${lx} ${ly} Q ${qx} ${qy} 0 0`}
                fill={warmPalette ? (idx % 2 === 0 ? '#8BA47A' : '#A2B793') : '#FFFFFF'}
                stroke={ink}
                strokeWidth={thin * 0.9}
              />
            );
          })}
          <circle cx={0} cy={0} r={r * 0.14} fill={ink} />
        </g>
      );
    }

    default: {
      const tick = Math.min(w, d) * 0.14;
      const fontSize = Math.max(68, Math.min(130, Math.min(w / Math.max(4, item.label.length * 0.68), d * 0.34)));
      const shortLabel = item.label.length > 14 ? `${item.label.slice(0, 12)}…` : item.label;
      return (
        <g>
          <rect
            x={-hw}
            y={-hd}
            width={w}
            height={d}
            rx={10}
            fill={fill}
            stroke={ink}
            strokeWidth={sw}
          />
          <rect
            x={-hw + 22}
            y={-hd + 22}
            width={Math.max(10, w - 44)}
            height={Math.max(10, d - 44)}
            fill="none"
            stroke={ink}
            strokeWidth={thin * 0.7}
            strokeOpacity={0.35}
          />
          {/* Front-edge indicator line (+y = front) */}
          <line
            x1={-hw + tick}
            y1={hd - Math.min(48, d * 0.16)}
            x2={hw - tick}
            y2={hd - Math.min(48, d * 0.16)}
            stroke={ink}
            strokeWidth={thin * 0.85}
            strokeOpacity={0.55}
          />
          <text
            x={0}
            y={fontSize * 0.28}
            textAnchor="middle"
            fontFamily="DM Sans, sans-serif"
            fontWeight={600}
            fontSize={fontSize}
            fill={ink}
            pointerEvents="none"
          >
            {shortLabel}
          </text>
        </g>
      );
    }
  }
}

export function FixtureCadSymbol({
  fixture,
  stroke,
  strokeWidth,
  warmPalette = false,
}: {
  fixture: Fixture;
  stroke: string;
  strokeWidth: number;
  warmPalette?: boolean;
}) {
  const hw = fixture.widthMm / 2;
  const hd = fixture.depthMm / 2;
  const w = fixture.widthMm;
  const d = fixture.depthMm;
  const thin = strokeWidth * 0.65;
  const stoneFill = warmPalette ? '#EFE9DF' : '#FFFFFF';
  const stoneAlt = warmPalette ? '#E6DDD0' : '#F3F4F6';

  let body: React.ReactNode;
  switch (fixture.type) {
    case 'bathtub':
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d} fill={stoneFill} stroke={stroke} strokeWidth={strokeWidth} />
          <rect
            x={-hw + 75}
            y={-hd + 75}
            width={Math.max(80, w - 150)}
            height={Math.max(80, d - 150)}
            rx={Math.min(w, d) * 0.22}
            fill="none"
            stroke={stroke}
            strokeWidth={thin}
          />
          <circle cx={-hw + 180} cy={0} r={32} fill="none" stroke={stroke} strokeWidth={thin} />
        </g>
      );
      break;

    case 'toilet':
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d * 0.34} rx={24} fill={stoneFill} stroke={stroke} strokeWidth={strokeWidth} />
          <ellipse cx={0} cy={hd * 0.28} rx={hw * 0.78} ry={hd * 0.66} fill={stoneFill} stroke={stroke} strokeWidth={strokeWidth} />
          <ellipse cx={0} cy={hd * 0.3} rx={hw * 0.56} ry={hd * 0.44} fill="none" stroke={stroke} strokeWidth={thin} />
        </g>
      );
      break;

    case 'vanity':
    case 'sink':
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d} fill={stoneFill} stroke={stroke} strokeWidth={strokeWidth} />
          {w >= 950 ? (
            <>
              <rect x={-w * 0.36} y={-hd + 70} width={w * 0.32} height={d - 140} rx={36} fill="none" stroke={stroke} strokeWidth={thin} />
              <rect x={w * 0.04} y={-hd + 70} width={w * 0.32} height={d - 140} rx={36} fill="none" stroke={stroke} strokeWidth={thin} />
              <circle cx={-w * 0.2} cy={0} r={22} fill="none" stroke={stroke} strokeWidth={thin} />
              <circle cx={w * 0.2} cy={0} r={22} fill="none" stroke={stroke} strokeWidth={thin} />
            </>
          ) : (
            <>
              <ellipse cx={0} cy={0} rx={hw * 0.68} ry={hd * 0.62} fill="none" stroke={stroke} strokeWidth={thin} />
              <circle cx={0} cy={0} r={24} fill="none" stroke={stroke} strokeWidth={thin} />
            </>
          )}
        </g>
      );
      break;

    case 'shower':
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d} fill={stoneAlt} stroke={stroke} strokeWidth={strokeWidth} />
          <line x1={-hw} y1={-hd} x2={hw} y2={hd} stroke={stroke} strokeWidth={thin} strokeOpacity={0.55} />
          <line x1={hw} y1={-hd} x2={-hw} y2={hd} stroke={stroke} strokeWidth={thin} strokeOpacity={0.55} />
          <circle cx={0} cy={0} r={42} fill={stoneFill} stroke={stroke} strokeWidth={thin} />
        </g>
      );
      break;

    case 'stove':
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d} fill={stoneFill} stroke={stroke} strokeWidth={strokeWidth} />
          {[
            [-hw * 0.44, -hd * 0.4, 88],
            [hw * 0.44, -hd * 0.4, 72],
            [-hw * 0.44, hd * 0.4, 72],
            [hw * 0.44, hd * 0.4, 88],
          ].map(([bx, by, br], idx) => (
            <circle key={idx} cx={bx} cy={by} r={Math.min(br, Math.min(w, d) * 0.16)} fill="none" stroke={stroke} strokeWidth={thin} />
          ))}
        </g>
      );
      break;

    case 'fridge':
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d} fill={stoneAlt} stroke={stroke} strokeWidth={strokeWidth} />
          <line x1={-hw} y1={-hd} x2={hw} y2={hd} stroke={stroke} strokeWidth={thin} strokeOpacity={0.45} />
          <line x1={hw} y1={-hd} x2={-hw} y2={hd} stroke={stroke} strokeWidth={thin} strokeOpacity={0.45} />
          <line x1={-hw} y1={hd - 55} x2={hw} y2={hd - 55} stroke={stroke} strokeWidth={thin} />
        </g>
      );
      break;

    case 'kitchen_island': {
      const stools = Math.max(2, Math.min(4, Math.floor(w / 620)));
      return (
        <g transform={`translate(${fixture.xMm}, ${fixture.yMm}) rotate(${fixture.rotationDeg})`}>
          <rect x={-hw} y={-hd} width={w} height={d} fill={stoneFill} stroke={stroke} strokeWidth={strokeWidth} />
          {/* Embedded cooktop/sink zone */}
          <rect x={-w * 0.2} y={-hd + 90} width={w * 0.4} height={Math.min(420, d * 0.56)} rx={18} fill="none" stroke={stroke} strokeWidth={thin} />
          <line x1={0} y1={-hd + 90} x2={0} y2={-hd + 90 + Math.min(420, d * 0.56)} stroke={stroke} strokeWidth={thin * 0.8} />
          {/* Bar stools along front edge */}
          {Array.from({ length: stools }).map((_, i) => {
            const sx = -w * 0.36 + ((w * 0.72) / Math.max(1, stools - 1)) * i;
            return (
              <circle
                key={i}
                cx={stools === 1 ? 0 : sx}
                cy={hd + 185}
                r={130}
                fill={stoneFill}
                stroke={stroke}
                strokeWidth={thin}
              />
            );
          })}
        </g>
      );
    }

    case 'fireplace':
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d} fill={warmPalette ? '#DFC7A9' : '#FFFFFF'} stroke={stroke} strokeWidth={strokeWidth} />
          <path
            d={`M ${-hw + 120} ${-hd + 50} L ${hw - 120} ${-hd + 50} L ${hw - 200} ${hd - 60} L ${-hw + 200} ${hd - 60} Z`}
            fill={warmPalette ? '#5A5047' : '#F3F4F6'}
            stroke={stroke}
            strokeWidth={thin}
          />
          <line x1={-hw} y1={hd + 110} x2={hw} y2={hd + 110} stroke={stroke} strokeWidth={thin} strokeOpacity={0.6} />
        </g>
      );
      break;

    case 'stairs': {
      const steps = Math.max(5, Math.floor(d / 270));
      const stepH = d / steps;
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d} fill={stoneFill} stroke={stroke} strokeWidth={strokeWidth} />
          {Array.from({ length: steps - 1 }).map((_, i) => (
            <line
              key={i}
              x1={-hw}
              y1={-hd + stepH * (i + 1)}
              x2={hw}
              y2={-hd + stepH * (i + 1)}
              stroke={stroke}
              strokeWidth={thin}
            />
          ))}
          <line x1={0} y1={hd - 80} x2={0} y2={-hd + 80} stroke={stroke} strokeWidth={thin} />
          <path d={`M -110 ${-hd + 220} L 0 ${-hd + 80} L 110 ${-hd + 220}`} fill="none" stroke={stroke} strokeWidth={thin} />
        </g>
      );
      break;
    }

    case 'washer':
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d} fill={stoneFill} stroke={stroke} strokeWidth={strokeWidth} />
          <circle cx={0} cy={20} r={Math.min(hw, hd) * 0.56} fill="none" stroke={stroke} strokeWidth={thin} />
          <circle cx={0} cy={20} r={Math.min(hw, hd) * 0.34} fill="none" stroke={stroke} strokeWidth={thin * 0.8} />
        </g>
      );
      break;

    default:
      body = (
        <g>
          <rect x={-hw} y={-hd} width={w} height={d} fill={stoneAlt} stroke={stroke} strokeWidth={strokeWidth} />
          <line x1={-hw} y1={-hd} x2={hw} y2={hd} stroke={stroke} strokeWidth={thin * 0.8} strokeOpacity={0.35} />
          <line x1={hw} y1={-hd} x2={-hw} y2={hd} stroke={stroke} strokeWidth={thin * 0.8} strokeOpacity={0.35} />
        </g>
      );
  }

  return (
    <g transform={`translate(${fixture.xMm}, ${fixture.yMm}) rotate(${fixture.rotationDeg})`}>
      {body}
    </g>
  );
}
