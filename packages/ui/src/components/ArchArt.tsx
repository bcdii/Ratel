import type { Layer } from '@ratel-dev/core/layers';
import type { JSX } from 'react';

/**
 * One illustration per layer, drawn in the layer's own color (--layer, set in CSS).
 * Classes: .f-soft / .f-mid / .f-strong are fills at increasing strength, .st the outline,
 * .led the lights that blink when the module changed.
 */

function Browser() {
  return (
    <>
      <rect className="f-soft st" x="6" y="8" width="84" height="56" rx="7" />
      <path className="st" d="M6 21h84" />
      <circle className="f-strong" cx="14" cy="14.5" r="2.2" />
      <circle className="f-mid" cx="21" cy="14.5" r="2.2" />
      <circle className="f-mid" cx="28" cy="14.5" r="2.2" />
      <rect className="f-mid" x="36" y="11.5" width="46" height="6" rx="3" />
      <rect className="f-mid" x="12" y="27" width="17" height="31" rx="3" />
      <rect className="f-strong led" x="35" y="27" width="49" height="8" rx="3" />
      <rect className="f-mid" x="35" y="39" width="23" height="19" rx="3" />
      <rect className="f-mid" x="61" y="39" width="23" height="8" rx="3" />
      <rect className="f-mid" x="61" y="50" width="23" height="8" rx="3" />
    </>
  );
}

function ServerRack() {
  return (
    <>
      {[0, 1, 2].map((i) => {
        const y = 7 + i * 19;
        return (
          <g key={i}>
            <rect className="f-soft st" x="18" y={y} width="60" height="16" rx="4" />
            <circle className="f-strong led" style={{ animationDelay: `${i * 0.35}s` }} cx="27" cy={y + 8} r="2.6" />
            <circle className="f-mid" cx="34.5" cy={y + 8} r="2" />
            {[0, 1, 2, 3, 4].map((k) => (
              <rect key={k} className="f-mid" x={47 + k * 5.5} y={y + 4} width="2.4" height="8" rx="1.2" />
            ))}
          </g>
        );
      })}
      <rect className="f-mid" x="24" y="64" width="8" height="3.5" rx="1.5" />
      <rect className="f-mid" x="64" y="64" width="8" height="3.5" rx="1.5" />
    </>
  );
}

function Database() {
  return (
    <>
      <path className="f-soft st" d="M22 16v40a26 8 0 0 0 52 0V16" />
      <path className="st" d="M22 29.5a26 8 0 0 0 52 0M22 43a26 8 0 0 0 52 0" />
      <ellipse className="f-strong st" cx="48" cy="16" rx="26" ry="8" />
      <circle className="f-strong led" cx="31" cy="38" r="2" />
      <circle className="f-strong led" style={{ animationDelay: '0.4s' }} cx="31" cy="51.5" r="2" />
    </>
  );
}

function Chip() {
  const pins = [26, 34, 42];
  return (
    <>
      {pins.map((p) => (
        <g key={p} className="st">
          <path d={`M${p + 4} 10v8M${p + 4} 54v8M22 ${p - 2}h8M66 ${p - 2}h8`} />
        </g>
      ))}
      <rect className="f-soft st" x="30" y="18" width="36" height="36" rx="7" />
      <rect className="f-strong led" x="39" y="27" width="18" height="18" rx="4" />
      <path className="st" d="M44 36h8M48 32v8" style={{ stroke: 'var(--bg)' }} />
    </>
  );
}

function CodeFile() {
  return (
    <>
      <path className="f-soft st" d="M28 6h28l14 14v40a6 6 0 0 1-6 6H28a6 6 0 0 1-6-6V12a6 6 0 0 1 6-6z" />
      <path className="f-mid st" d="M56 6v10a4 4 0 0 0 4 4h10" />
      <rect className="f-strong" x="30" y="28" width="16" height="4" rx="2" />
      <rect className="f-mid" x="49" y="28" width="12" height="4" rx="2" />
      <rect className="f-mid" x="34" y="37" width="22" height="4" rx="2" />
      <rect className="f-strong led" x="34" y="46" width="10" height="4" rx="2" />
      <rect className="f-mid" x="47" y="46" width="14" height="4" rx="2" />
      <rect className="f-mid" x="30" y="55" width="20" height="4" rx="2" />
    </>
  );
}

function Sliders() {
  return (
    <>
      <rect className="f-soft st" x="16" y="10" width="64" height="52" rx="8" />
      {[
        [22, 58],
        [36, 34],
        [50, 66],
      ].map(([y, x], i) => (
        <g key={i}>
          <path className="st" d={`M26 ${y}h44`} />
          <rect className="f-mid" x="26" y={y! - 2} width={x! - 26} height="4" rx="2" />
          <circle className={`f-strong st${i === 1 ? ' led' : ''}`} cx={x} cy={y} r="4.5" />
        </g>
      ))}
    </>
  );
}

function Flask() {
  return (
    <>
      <path className="f-soft st" d="M41 8h14M44 8v18L27 57a6 6 0 0 0 5.3 9h31.4a6 6 0 0 0 5.3-9L52 26V8" />
      <path className="f-strong" d="M33.5 46h29l6 11a4 4 0 0 1-3.5 6H31a4 4 0 0 1-3.5-6z" />
      <circle className="f-soft led" cx="42" cy="54" r="2.6" />
      <circle className="f-soft" cx="53" cy="57" r="1.8" />
      <circle className="f-mid" cx="49" cy="38" r="1.6" />
    </>
  );
}

function Box() {
  return (
    <>
      <path className="f-mid st" d="M48 10l26 12-26 12-26-12z" />
      <path className="f-soft st" d="M22 22l26 12v30L22 52z" />
      <path className="f-strong st" d="M74 22L48 34v30l26-12z" />
      <path className="st" d="M35 16l26 12v8" />
    </>
  );
}

const ART: Record<Layer, () => JSX.Element> = {
  ui: Browser,
  server: ServerRack,
  data: Database,
  module: Chip,
  code: CodeFile,
  config: Sliders,
  test: Flask,
  package: Box,
};

export function LayerArt({ layer, size = 96 }: { layer: Layer; size?: number }) {
  const Art = ART[layer];
  return (
    <svg className="arch-art" viewBox="0 0 96 72" width={size} height={(size * 72) / 96} aria-hidden="true">
      <Art />
    </svg>
  );
}
