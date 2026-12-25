/**
 * Self-contained ISO/IEC 18004 QR Code Version 2-M (25x25) encoder.
 *
 * Security & privacy invariant:
 * - 100% local in-browser SVG generation — NEVER sends Patient IDs to third-party QR APIs.
 * - Encodes ONLY the opaque Namma Arogya Patient ID (`NA-XXXX-XXXX-C`, 14 ASCII chars);
 *   never embed names, phone numbers, addresses, or clinical PHI in QR payloads.
 */

const VERSION_2_SIZE = 25;
const VERSION_2_M_DATA_CODEWORDS = 28;
const VERSION_2_M_EC_CODEWORDS = 16;

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a]! + GF_LOG[b]!) % 255]!;
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = (next[j] ?? 0) ^ poly[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

function computeReedSolomon(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const remainder = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ remainder[0]!;
    for (let i = 0; i < ecCount - 1; i += 1) {
      remainder[i] = remainder[i + 1]! ^ gfMul(gen[i + 1]!, factor);
    }
    remainder[ecCount - 1] = gfMul(gen[ecCount]!, factor);
  }
  return remainder;
}

function encodeDataCodewords(text: string): Uint8Array {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > VERSION_2_M_DATA_CODEWORDS - 2) {
    throw new Error("QR payload exceeds Version 2-M capacity (max 26 bytes).");
  }

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + 8-bit length + payload bytes
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  // Terminator up to 4 zero bits
  const maxBits = VERSION_2_M_DATA_CODEWORDS * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < termLen; i += 1) bits.push(0);

  // Align to 8-bit boundary
  while (bits.length % 8 !== 0) bits.push(0);

  // Pack into codewords and pad with alternating 0xEC, 0x11
  const out = new Uint8Array(VERSION_2_M_DATA_CODEWORDS);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bits[i + j]!;
    }
    out[idx++] = b;
  }
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (idx < VERSION_2_M_DATA_CODEWORDS) {
    out[idx++] = pads[padIdx % 2]!;
    padIdx += 1;
  }
  return out;
}

function computeFormatBits(maskPattern: number): number {
  // Error correction level M = 00 (2 bits) + 3-bit mask pattern
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function createBaseMatrix(): { modules: boolean[][]; reserved: boolean[][] } {
  const n = VERSION_2_SIZE;
  const modules = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const reserved = Array.from({ length: n }, () => Array<boolean>(n).fill(false));

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    modules[r]![c] = dark;
    reserved[r]![c] = true;
  };

  // Finder patterns + 1-module white separator
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFixed(top + dr, left + dc, inOuter && (onBorder || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Version 2 alignment pattern centered at (18, 18)
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFixed(18 + dr, 18 + dc, dist === 0 || dist === 2);
    }
  }

  // Timing patterns on row 6 and col 6
  for (let i = 8; i < n - 8; i += 1) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  // Dark module at (4*version + 9, 8) = (17, 8)
  setFixed(17, 8, true);

  // Reserve format info strips
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      reserved[8]![i] = true;
      reserved[i]![8] = true;
    }
  }
  for (let i = n - 8; i < n; i += 1) {
    reserved[8]![i] = true;
  }
  for (let i = n - 7; i < n; i += 1) {
    reserved[i]![8] = true;
  }

  return { modules, reserved };
}

function applyMaskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function writeFormatInfo(modules: boolean[][], maskPattern: number): void {
  const n = VERSION_2_SIZE;
  const bits = computeFormatBits(maskPattern);
  const bitAt = (i: number) => ((bits >>> i) & 1) === 1;

  // Copy 1: around top-left finder
  const coords1: Array<[number, number]> = [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8],
  ];
  for (let i = 0; i < 15; i += 1) {
    const [r, c] = coords1[i]!;
    modules[r]![c] = bitAt(14 - i);
  }

  // Copy 2: bottom-left (bits 14..8) & top-right (bits 7..0)
  for (let i = 0; i < 7; i += 1) {
    modules[n - 1 - i]![8] = bitAt(14 - i);
  }
  for (let i = 0; i < 8; i += 1) {
    modules[8]![n - 8 + i] = bitAt(7 - i);
  }
}

function computePenalty(modules: boolean[][]): number {
  const n = VERSION_2_SIZE;
  let penalty = 0;

  // Rule 1: adjacent runs >= 5
  for (let r = 0; r < n; r += 1) {
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (modules[r]![c] === modules[r]![c - 1]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < n; c += 1) {
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (modules[r]![c] === modules[r - 1]![c]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }

  // Rule 2: 2x2 solid blocks
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = modules[r]![c];
      if (
        v === modules[r]![c + 1] &&
        v === modules[r + 1]![c] &&
        v === modules[r + 1]![c + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (modules[r]![c]) dark += 1;
    }
  }
  const pct = (dark * 100) / (n * n);
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return penalty;
}

export function generateQrMatrix(payload: string): boolean[][] {
  const data = encodeDataCodewords(payload);
  const ec = computeReedSolomon(data, VERSION_2_M_EC_CODEWORDS);
  const fullBytes = new Uint8Array(data.length + ec.length);
  fullBytes.set(data, 0);
  fullBytes.set(ec, data.length);

  const bitStream: boolean[] = [];
  for (const byte of fullBytes) {
    for (let i = 7; i >= 0; i -= 1) {
      bitStream.push(((byte >>> i) & 1) === 1);
    }
  }

  const { modules: base, reserved } = createBaseMatrix();
  const n = VERSION_2_SIZE;

  // Place bitstream in 2-column upward/downward zigzag
  let bitIdx = 0;
  let goingUp = true;
  for (let rightCol = n - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < n; step += 1) {
      const row = goingUp ? n - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const col = rightCol - offset;
        if (reserved[row]![col]) continue;
        base[row]![col] = bitIdx < bitStream.length ? bitStream[bitIdx]! : false;
        bitIdx += 1;
      }
    }
    goingUp = !goingUp;
  }

  let bestMatrix = base;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row) => [...row]);
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (!reserved[r]![c] && applyMaskCondition(mask, r, c)) {
          candidate[r]![c] = !candidate[r]![c];
        }
      }
    }
    writeFormatInfo(candidate, mask);
    const score = computePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMatrix = candidate;
    }
  }

  return bestMatrix;
}

export function qrMatrixToSvgPath(matrix: boolean[][], quietZone = 2): {
  viewBoxSize: number;
  pathData: string;
} {
  const n = matrix.length;
  const parts: string[] = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (matrix[r]![c]) {
        parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return {
    viewBoxSize: n + quietZone * 2,
    pathData: parts.join(""),
  };
}
